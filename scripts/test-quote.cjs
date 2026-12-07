#!/usr/bin/env node
/**
 * Unit test logika quote-reply (extractQuotedContext + pickQuoteTarget)
 * tanpa perlu socket/Mongo — pakai proto WA tersimulasi.
 */
const Bot = require('../dist/server/integrations/whatsapp/bot.js').WhatsAppBot;

const fakeThis = {
  socket: { user: { id: '6285121339045:13@s.whatsapp.net' } },
  // Map LID→PN: lid bot → PN bot (untuk klasifikasi via LID)
  lidToPhone: new Map([
    ['68591382741179', '6285121339045'],
    ['777788889999', '6289613894710'],
  ]),
};
// Pasang method pendukung yang dipakai internal (hasImageMessage, extractText, dsb.)
for (const name of [
  'extractText',
  'hasImageMessage',
  'hasDocumentMessage',
  'getDocumentMeta',
  'extractLid',
  'extractPhoneDigits',
]) {
  fakeThis[name] = Bot.prototype[name].bind(fakeThis);
}
const extractQuoted = (m) => Bot.prototype.extractQuotedContext.call(fakeThis, m);
const pickQuote = (refs) => Bot.prototype.pickQuoteTarget.call(fakeThis, refs);
const makeRef = (m) => Bot.prototype.messageRefOf.call(fakeThis, m);

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = expected instanceof RegExp ? expected.test(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}\n     hasil: ${JSON.stringify(actual)}`); }
}

console.log('== extractQuotedContext (inbound) ==');

// 1. User me-reply quote pesan TEXT dari bot
const msg1 = {
  message: {
    extendedTextMessage: {
      text: 'itu maksudnya gimana?',
      contextInfo: {
        stanzaId: 'ABC123',
        participant: '6285121339045:13@s.whatsapp.net',
        quotedMessage: { conversation: 'besok aku cerita panjang ya' },
      },
    },
  },
};
check(
  'quote pesan bot (text)',
  extractQuoted(msg1),
  /^\[User me-reply dengan quote ke pesan Nisa \(bot\) sendiri yang lalu — pesan: "besok aku cerita panjang ya"\]$/
);

// 2. Quote pesan user sendiri
const msg2 = {
  message: {
    extendedTextMessage: {
      text: 'iya yang ini',
      contextInfo: {
        stanzaId: 'DEF456',
        participant: '6289613894710:5@s.whatsapp.net',
        quotedMessage: { conversation: 'kayaknya aku besok libur' },
      },
    },
  },
};
check(
  'quote pesan user sendiri',
  extractQuoted(msg2),
  /quote ke pesan user sendiri yang lalu — pesan: "kayaknya aku besok libur"/
);

// 3. Quote FOTO (dengan caption)
const msg3 = {
  message: {
    extendedTextMessage: {
      text: 'haha ini pas kemarin kan?',
      contextInfo: {
        stanzaId: 'GHI789',
        participant: '6285121339045:13@s.whatsapp.net',
        quotedMessage: { imageMessage: { caption: 'makan siang', mimetype: 'image/jpeg' } },
      },
    },
  },
};
check('quote foto ber-caption', extractQuoted(msg3), /— foto: "makan siang"/);

// 4. Quote stiker (tanpa teks)
const msg4 = {
  message: {
    extendedTextMessage: {
      text: 'wkwk stiker keren',
      contextInfo: {
        stanzaId: 'JKL012',
        participant: '6289613894710:5@s.whatsapp.net',
        quotedMessage: { stickerMessage: {} },
      },
    },
  },
};
check('quote stiker', extractQuoted(msg4), /— stiker: \(tanpa teks\)/);

// 5. Pesan polos tanpa quote
check('pesan polos tanpa quote', extractQuoted({ message: { conversation: 'halo' } }), null);

// 5b. Quote pesan BOT via LID (participant = lid bot, resolve via lidToPhone)
const msgLid = {
  message: {
    extendedTextMessage: {
      text: 'hmm oke deh',
      contextInfo: {
        stanzaId: 'LID1',
        participant: '68591382741179@lid',
        quotedMessage: { conversation: 'nanti aku kabarin ya' },
      },
    },
  },
};
check(
  'quote pesan bot via LID (resolve lidToPhone)',
  extractQuoted(msgLid),
  /quote ke pesan Nisa \(bot\) sendiri yang lalu — pesan: "nanti aku kabarin ya"/
);

// 5c. Quote pesan USER via LID (lid tak dikenal sbg bot)
const msgUserLid = {
  message: {
    extendedTextMessage: {
      text: 'oke',
      contextInfo: {
        stanzaId: 'LID2',
        participant: '111222333444@lid',
        quotedMessage: { conversation: 'besok aku off' },
      },
    },
  },
};
check(
  'quote pesan user via LID',
  extractQuoted(msgUserLid),
  /quote ke pesan user sendiri yang lalu — pesan: "besok aku off"/
);

// 6. Quote dokumen
const msg6 = {
  message: {
    extendedTextMessage: {
      text: 'ini file apa?',
      contextInfo: {
        stanzaId: 'MNO345',
        participant: '6289613894710:5@s.whatsapp.net',
        quotedMessage: { documentMessage: { fileName: 'rapor.pdf' } },
      },
    },
  },
};
check('quote dokumen', extractQuoted(msg6), /— dokumen: "rapor\.pdf"/);

console.log('\n== pickQuoteTarget (outbound) ==');

// 7. Media diprioritaskan
const mediaRef = makeRef({ key: { id: 'M1' }, message: { imageMessage: { caption: 'liburan' } } });
const textRef1 = makeRef({ key: { id: 'T1' }, message: { conversation: 'lihat ini' } });
check('media diprioritaskan', pickQuote([textRef1, mediaRef]).key.id, 'M1');

// 8. Chain quote (user me-reply) — handler upsert set quotedContext setelah makeRef
const chainRef = makeRef(msg1);
chainRef.quotedContext = extractQuoted(msg1);
check('chain (user me-quote pesan bot)', pickQuote([chainRef]) === chainRef, true);

// 9. Multi-text → quote pertama
const ta = makeRef({ key: { id: 'TA' }, message: { conversation: 'besok jadi kan?' } });
const tb = makeRef({ key: { id: 'TB' }, message: { conversation: 'jam 9' } });
check('multi-text → bubble pertama', pickQuote([ta, tb]).key.id, 'TA');

// 10. Pertanyaan segar di obrolan aktif → TIDAK di-quote (anchor tak dibutuhkan)
const q = makeRef({ key: { id: 'Q1' }, message: { conversation: 'kamu udah makan belum?' } });
q.quietGapMs = 30 * 1000; // baru 30 detik sejak chat terakhir
check('pertanyaan segar tidak di-quote', pickQuote([q]), null);

// 10b. Pertanyaan setelah keheningan 30 menit → di-quote (lanjut topik lama)
const qc = makeRef({ key: { id: 'QC' }, message: { conversation: 'besok jadi ke mall?' } });
qc.quietGapMs = 30 * 60 * 1000;
check('pertanyaan setelah hening di-quote', pickQuote([qc]) === qc, true);

// 11. Teks polos tunggal → tidak di-quote (biar natural)
const plain = makeRef({ key: { id: 'P1' }, message: { conversation: 'haha iya sih' } });
check('teks polos tidak di-quote', pickQuote([plain]), null);

// 12. Kombinasi: quote-chain + question → chain menang (diprioritaskan)
const q2 = makeRef({ key: { id: 'Q2' }, message: { conversation: 'kok bisa?' } });
const chain2 = makeRef(msg2);
chain2.quotedContext = extractQuoted(msg2);
check('chain > question', pickQuote([q2, chain2]) === chain2, true);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
