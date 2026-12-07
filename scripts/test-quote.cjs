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
const makeRef = (m) => {
  const r = Bot.prototype.messageRefOf.call(fakeThis, m);
  // Default: chat aktif (gap 30 detik) — meniru perilaku messageRefOf asli
  // yang selalu mengisi quietGapMs numerik. Test spesifik menimpa nilainya.
  r.quietGapMs = 30 * 1000;
  return r;
};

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
// 9b. Multi-text tanpa anchor (media/chain) → TIDAK di-quote otomatis;
// pemilihan semantik kini tugas agent via tag [quote:M2]
check('multi-text tanpa anchor → tidak di-quote (agent yang memilih)', pickQuote([ta, tb]), null);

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

// 12b. Multi-quote (user meng-quote >1 pesan) → fallback TIDAK menebak;
// pilihan diserahkan ke agent via tag [quote:M2]
const chainB = makeRef({ key: { id: 'CB' }, message: { conversation: 'pesan ketiga' } });
chainB.quotedContext = extractQuoted(msg2);
check('multi-quote → tidak di-quote (agent yang memilih)', pickQuote([chain2, chainB]), null);
check('multi-quote + pertanyaan hening → question', pickQuote([chain2, chainB, qc]).key.id, 'QC');

console.log('\n== applyAgentQuotePick (tag [quote:M2]) ==');
const applyPick = (reply, refs, shown, fallback) =>
  Bot.prototype.applyAgentQuotePick.call(fakeThis, reply, refs, shown, fallback);

// 13. Agent memilih M2 → quote mengarah pesan ke-2, tag dihapus dari teks
const r1 = applyPick(
  'aduh meeting dadakan emang ngeselin 😭 [quote:M2]',
  [ta, tb],
  true,
  null
);
check('agent pick M2 → ref ke-2', r1.quote === tb, true);
check('tag dihapus dari reply', r1.reply, 'aduh meeting dadakan emang ngeselin 😭');

// 14. Tanpa tag → fallback heuristik tetap dipakai
const r2 = applyPick('siap, aku doain ya', [ta, tb], true, ta);
check('tanpa tag → fallback', r2.quote === ta, true);

// 15. Tag di luar menu (M9) → fallback + tag tetap dihapus
const r3 = applyPick('oke [quote:M9]', [ta, tb], true, null);
check('tag invalid → fallback', r3.quote, null);
check('tag invalid tetap dihapus', r3.reply, 'oke');

// 16. Tag tanpa menu ditampilkan → fallback (hindari pick ngawur)
const r4 = applyPick('oke [quote:M1]', [ta], false, tb);
check('tag tanpa menu → fallback', r4.quote === tb, true);

// 17. Varian format [quote: M3] & [quote:3] juga dikenali
const tc = makeRef({ key: { id: 'TC' }, message: { conversation: 'ketiga' } });
const r5 = applyPick('oke deh\n\n[quote: 3]', [ta, tb, tc], true, null);
check('varian [quote: 3] dikenali', r5.quote === tc, true);
check('varian [quote: 3] dihapus bersih', r5.reply, 'oke deh');

console.log('\n== mergeBubblePayload (kronologis) ==');
const merge = (parts) => Bot.prototype.mergeBubblePayload.call(fakeThis, parts);

// 18. Skenario user 10:30 — quote, text, quote (kronologis)
const parts = [
  { kind: 'quote', content: '', text: 'hooh kopi susu', quoteContext: '[User me-reply dengan quote ke pesan Nisa (bot) sendiri yang lalu — pesan: "eh kopinya kayaknya enak sih, kopi susu ya? 😍"]' },
  { kind: 'text', content: 'kalo americano bener bener naik aslam nya wkwkkw', text: '', quoteContext: '' },
  { kind: 'quote', content: '', text: 'nanggung sayangg,', quoteContext: '[User me-reply dengan quote ke pesan Nisa (bot) sendiri yang lalu — pesan: "mending isi perut dikit dulu sebelumnya ya 🙏"]' },
];
const merged = merge(parts);
const i1 = merged.indexOf('hooh kopi susu');
const i2 = merged.indexOf('kalo americano');
const i3 = merged.indexOf('nanggung sayangg');
check('urutan kronologis terjaga (quote→text→quote)', i1 > -1 && i2 > i1 && i3 > i2, true);
check(
  'pairing quote↔teks balasan menyatu',
  merged.includes('kopi susu ya? 😍"]\nhooh kopi susu'),
  true
);

// 19. Foto dulu baru teks (urutan asli terjaga, caption foto menyatu)
const parts2 = [
  { kind: 'image', content: 'Tangan memegang cup kopi susu.', text: 'ngopi dulu hehehe', quoteContext: '' },
  { kind: 'text', content: 'moga asam lambungnya aman wkwkwk', text: '', quoteContext: '' },
];
const m2 = merge(parts2);
check(
  'foto tetap urutan pertama (kronologis)',
  m2.indexOf('[Foto yang user kirim]') < m2.indexOf('moga asam lambungnya'),
  true
);
check('caption foto menyatu di blok foto', m2.includes('(caption: ngopi dulu hehehe)'), true);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
