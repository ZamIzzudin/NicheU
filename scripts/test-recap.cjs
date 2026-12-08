/* Test REKAP BERJALAN (rolling recap dua arah). */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { ConversationService } = require(path.join(ROOT, 'dist/server/domain/conversation/service.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

// ---- mock db ----
function makeDb() {
  const store = { conversations: {}, meta: {} };
  const conv = {
    findOne: async (q) => store.conversations[q.userId] || null,
    updateOne: async (q, upd, opts) => {
      const doc = store.conversations[q.userId] || (opts?.upsert ? { userId: q.userId, messages: [] } : null);
      if (!doc) return { matchedCount: 0 };
      store.conversations[q.userId] = Object.assign(doc, upd.$set || {});
      return { matchedCount: 1 };
    },
  };
  const meta = {
    findOne: async (q) => store.meta[q._id] || null,
    updateOne: async (q, upd) => { store.meta[q._id] = Object.assign({ _id: q._id }, upd.$set || {}); return { matchedCount: 1 }; },
  };
  return { store, db: { conversations: conv, meta } };
}

// ---- mock client: merekam panggilan, bisa diatur output/delay/error ----
function makeClient() {
  const calls = [];
  const state = { content: 'rekap hasil', delay: 0, fail: false };
  const client = {
    chat: async (messages, opts) => {
      calls.push({ messages, opts });
      if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
      if (state.fail) throw new Error('gateway mati');
      return { content: state.content, toolCalls: [] };
    },
  };
  return { client, calls, state };
}

(async () => {
  // == 1. giliran pertama → rekap tercipta ==
  {
    const { db, store } = makeDb();
    const { client, calls } = makeClient();
    const svc = new ConversationService(db, client);
    await svc.updateRecap('u1', {
      userText: 'pagi aku bangun terus sarapan bubur kacang hijau',
      assistantReply: 'wah sarapan enak, aku barusan latihan drum',
      clockLabel: '07:12',
    });
    const doc = store.conversations.u1;
    t('rekap tersimpan di dokumen percakapan', typeof doc.recap, 'string');
    t('isi rekap = hasil LLM', doc.recap, 'rekap hasil');
    t('getDayContext mengekspos rekap', (await svc.getDayContext('u1')).recap, 'rekap hasil');
    t('prompt memuat teks user & balasan', calls[0].messages[1].content.includes('bubur kacang hijau') && calls[0].messages[1].content.includes('latihan drum'), true);
    t('giliran pertama ditandai belum ada rekap', calls[0].messages[1].content.includes('belum ada rekap'), true);
    t('recapUpdatedAt tercatat', doc.recapUpdatedAt instanceof Date, true);
  }

  // == 2. giliran berikutnya → rekap lama dibawa, fakta baru digabung ==
  {
    const { db, store } = makeDb();
    const { client, calls } = makeClient();
    store.conversations.u2 = {
      userId: 'u2',
      conversationDate: new Date().toISOString().slice(0, 10),
      messages: [],
      recap: 'pagi Dia sarapan bubur; Nisa latihan drum',
    };
    const svc = new ConversationService(db, client);
    await svc.updateRecap('u2', {
      userText: 'aku berangkat dulu ya',
      assistantReply: 'hati hati yaa',
      clockLabel: '07:40',
    });
    const prompt = calls[0].messages[1].content;
    t('rekap lama dibawa ke prompt', prompt.includes('REKAP SEKARANG') && prompt.includes('bubur'), true);
    t('fakta baru (kedua sisi) masuk prompt', prompt.includes('berangkat dulu ya') && prompt.includes('hati hati yaa'), true);
    t('rekap terbarui di dokumen', store.conversations.u2.recap, 'rekap hasil');
  }

  // == 3. LLM gagal → rekap lama dipertahankan ==
  {
    const { db, store } = makeDb();
    const { client, state } = makeClient();
    store.conversations.u3 = { userId: 'u3', conversationDate: new Date().toISOString().slice(0, 10), messages: [], recap: 'rekap lama utuh' };
    const svc = new ConversationService(db, client);
    state.fail = true;
    await svc.updateRecap('u3', { userText: 'x', assistantReply: 'y', clockLabel: '08:00' });
    t('gagal LLM → rekap lama tidak tertimpa', store.conversations.u3.recap, 'rekap lama utuh');
  }

  // == 4. output kosong → tidak menimpa rekap sehat ==
  {
    const { db, store } = makeDb();
    const { client, state } = makeClient();
    store.conversations.u4 = { userId: 'u4', conversationDate: new Date().toISOString().slice(0, 10), messages: [], recap: 'rekap sehat' };
    const svc = new ConversationService(db, client);
    state.content = '   ';
    await svc.updateRecap('u4', { userText: 'x', assistantReply: 'y', clockLabel: '09:00' });
    t('output kosong → rekap sehat dipertahankan', store.conversations.u4.recap, 'rekap sehat');
  }

  // == 5. serialisasi: dua update beruntun tidak saling menimpa ==
  {
    const { db, store } = makeDb();
    const { client, calls, state } = makeClient();
    const svc = new ConversationService(db, client);
    state.delay = 60;
    // dua giliran hampir bersamaan (race klasik)
    const p1 = svc.updateRecap('u5', { userText: 'giliran-1', assistantReply: 'balasan-1', clockLabel: '10:00' });
    const p2 = svc.updateRecap('u5', { userText: 'giliran-2', assistantReply: 'balasan-2', clockLabel: '10:05' });
    await Promise.all([p1, p2]);
    t('kedua giliran diproses (2 panggilan LLM)', calls.length, 2);
    t('update ke-2 melihat hasil ke-1 (serial)', calls[1].messages[1].content.includes('rekap hasil'), true);
    t('update ke-2 membawa teks gilirannya sendiri', calls[1].messages[1].content.includes('giliran-2'), true);
  }

  // == 6. pesan proaktif / outbound (Nisa yang mengawali) ==
  {
    const { db, store } = makeDb();
    const { client, calls } = makeClient();
    const svc = new ConversationService(db, client);
    await svc.updateRecap('u6', { userText: '', assistantReply: 'sayangg, aku udah sampai kantor nih. trans jakarta padet banget', clockLabel: '09:02' });
    const prompt = calls[0].messages[1].content;
    t('inisiatif Nisa masuk rekap (tandai belum dibales)', prompt.includes('sampai kantor') && prompt.includes('mengawali giliran ini'), true);
    t('kurator diminta merekap percakapan dua arah', calls[0].messages[0].content.includes('PERCAKAPAN KALIAN DUA ARAH'), true);
    t('tanya-jawab ditulis satu benang', calls[0].messages[0].content.includes('Dia nanya X — aku jawab Y'), true);
    t('balasan Nisa tercatat', store.conversations.u6.recap, 'rekap hasil');
  }

  // == 7. sleep: rekap jadi bahan konsolidasi memori + dibersihkan ==
  {
    const { db, store } = makeDb();
    const { client } = makeClient();
    const consolidateArgs = [];
    const memoryService = {
      consolidateDayTranscript: async (userId, date, messages, summary, recap) => {
        consolidateArgs.push({ userId, date, messages, summary, recap });
        return { stored: [], daySummary: 'ringkasan malam' };
      },
      hygienizeMemories: async () => ({ scanned: 0, clusters: 0, removed: 0, merged: 0 }),
    };
    const today = new Date().toISOString().slice(0, 10);
    store.conversations.u7 = {
      userId: 'u7',
      conversationDate: today,
      messages: [{ role: 'user', content: 'halo' }, { role: 'assistant', content: 'hai sayang' }],
      recap: 'siang Dia menyapa; Nisa membalas hangat',
    };
    const svc = new ConversationService(db, client, memoryService);
    const res = await svc.sleepAndReset('u7', today);
    t('konsolidasi menerima rekap sebagai bahan', consolidateArgs[0].recap, 'siang Dia menyapa; Nisa membalas hangat');
    t('transcript mentah tetap dikirim (retrospektif)', consolidateArgs[0].messages.length, 2);
    t('rekap dibersihkan di hari baru', store.conversations.u7.recap, undefined);
    t('previousDaySummary terisi dari hasil malam', store.conversations.u7.previousDaySummary, 'ringkasan malam');
    t('mengembalikan ringkasan', res.previousDaySummary, 'ringkasan malam');
  }

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
