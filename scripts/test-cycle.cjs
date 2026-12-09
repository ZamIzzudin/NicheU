/* Test SIKLUS BULANAN (datang bulan) — fase, roll, craving, bias mood/jadwal,
   kabar hari pertama + dedup, template samar. */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { CycleService } = require(path.join(ROOT, 'dist/server/domain/cycle/service.js'));
const { MoodService } = require(path.join(ROOT, 'dist/server/domain/mood/service.js'));
const { ScheduleService } = require(path.join(ROOT, 'dist/server/domain/schedule/service.js'));
const { ProactiveService } = require(path.join(ROOT, 'dist/server/domain/proactive/service.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

const pad2 = (n) => String(n).padStart(2, '0');
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  dt.setUTCDate(dt.getUTCDate() + n);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}
const today = () => {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
};

// ---- db mock dengan koleksi cycle_states in-memory ----
function makeDb() {
  const store = { cycle: {}, moods: {}, schedules: {}, proactive: [], meta: {}, memories: [] };
  return {
    store,
    cycleStates: {
      findOne: async (q) => store.cycle[q.userId] || null,
      updateOne: async (q, upd) => {
        store.cycle[q.userId] = Object.assign(store.cycle[q.userId] || {}, upd.$set || {});
        return { matchedCount: 1 };
      },
    },
    moods: {
      findOne: async (q) => store.moods[`${q.userId}:${q.date}`] || null,
      updateOne: async (q, upd) => {
        store.moods[`${q.userId}:${q.date}`] = Object.assign({}, upd.$set);
        return { matchedCount: 1 };
      },
    },
    schedules: {
      findOne: async (q) => store.schedules[`${q.userId}:${q.date}`] || null,
      updateOne: async (q, upd) => {
        store.schedules[`${q.userId}:${q.date}`] = Object.assign({}, upd.$set);
        return { matchedCount: 1 };
      },
    },
    memories: {
      find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => store.memories }) }) }),
    },
    proactive: {
      findOne: async (q) =>
        store.proactive.find((m) => m.userId === q.userId && m.type === q.type && m.payload.topicKey === q['payload.topicKey']) || null,
      insertOne: async (doc) => { store.proactive.push(doc); return { insertedId: 'x' }; },
      insertMany: async (docs) => { store.proactive.push(...docs); return { insertedIds: docs.map(() => 'x') }; },
      updateMany: async () => ({ modifiedCount: 0 }),
      countDocuments: async () => 0,
      findOneAndUpdate: async () => null,
    },
    meta: { findOne: async () => null, updateOne: async () => ({ matchedCount: 0 }) },
  };
}

function setState(db, userId, { ago, cycleLength, periodLength }) {
  db.store.cycle[userId] = {
    userId,
    lastPeriodStart: addDays(today(), -ago),
    cycleLength,
    periodLength,
    updatedAt: new Date(),
  };
}

(async () => {
  console.log('== 1. Fase dari hari siklus ==');
  {
    const db = makeDb();
    const svc = new CycleService(db);
    const cases = [
      [1, 'mens'], [3, 'mens'], [5, 'mens'], [6, 'folikular'], [10, 'folikular'],
      [13, 'ovulasi'], [14, 'ovulasi'], [15, 'ovulasi'], [16, 'luteal'],
      [20, 'luteal'], [24, 'pms'], [27, 'pms'], [28, 'pms'],
    ];
    for (const [day, want] of cases) {
      setState(db, `p${day}`, { ago: day - 1, cycleLength: 28, periodLength: 5 });
      const ctx = await svc.getContext(`p${day}`);
      t(`hari ke-${day} siklus 28 → ${want}`, ctx.phase, want);
    }
  }

  console.log('== 2. Roll siklus jatuh tempo ==');
  {
    const db = makeDb();
    const svc = new CycleService(db);
    setState(db, 'a', { ago: 28, cycleLength: 28, periodLength: 5 }); // day 29 → overdue
    const ctx = await svc.getContext('a');
    t('roll → hari ke-1 mens baru', ctx.dayOfCycle === 1 && ctx.phase, 'mens');
    t('lastPeriodStart bergeser ke hari ini', db.store.cycle.a.lastPeriodStart, today());
    t('panjang siklus baru di-roll 26–32', db.store.cycle.a.cycleLength >= 26 && db.store.cycle.a.cycleLength <= 32, true);
    // Idempoten: getContext kedua tidak roll dobel
    const ctx2 = await svc.getContext('a');
    t('idempoten (tidak roll dobel)', ctx2.dayOfCycle, 1);
    t('hari pertama terdeteksi (phase mens day 1)', ctx2.phase === 'mens' && ctx2.dayOfCycle === 1, true);
  }

  console.log('== 3. Overdue berhari-hari (skip maju) ==');
  {
    const db = makeDb();
    const svc = new CycleService(db);
    setState(db, 'b', { ago: 35, cycleLength: 28, periodLength: 5 }); // day 36
    const ctx = await svc.getContext('b');
    t('35 hari lalu → hari ke-8 siklus baru', ctx.dayOfCycle, 8);
    t('fase folikular', ctx.phase, 'folikular');
  }

  console.log('== 4. Ngidam seeded — stabil seharian ==');
  {
    const db = makeDb();
    const svc = new CycleService(db);
    setState(db, 'c', { ago: 0, cycleLength: 28, periodLength: 5 }); // mens day 1
    const c1 = await svc.getContext('c');
    const c2 = await svc.getContext('c');
    t('craving mens ada', typeof c1.craving, 'string');
    t('stabil dipanggil ulang', c2.craving, c1.craving);
    setState(db, 'd', { ago: 7, cycleLength: 28, periodLength: 5 });
    const fol = await svc.getContext('d');
    t('folikular → tidak ngidam', fol.craving, null);
    setState(db, 'e', { ago: 26, cycleLength: 28, periodLength: 5 });
    const pms = await svc.getContext('e');
    t('PMS → ngidam ada', typeof pms.craving, 'string');
  }

  console.log('== 5. Blok konteks agent ==');
  {
    const db = makeDb();
    const svc = new CycleService(db);
    setState(db, 'f', { ago: 0, cycleLength: 28, periodLength: 5 });
    const ctx = await svc.getContext('f');
    const block = svc.formatContext(ctx);
    t('judul KONDISI TUBUH', block.includes('KONDISI TUBUH'), true);
    t('aturan samar (biar ditebak)', block.includes('SAMAR'), true);
    t('jujur saat dikonfirmasi', block.includes('JUJUR') && block.includes('menyangkal'), true);
    t('bukan pengumuman', block.includes('BUKAN pengumuman'), true);
    t('ngidam masuk blok', block.includes(`pengen ${ctx.craving}`), true);
    const doi = svc.dayOneInstruction();
    t('instruksi hari-1: dua gaya (samar/langsung)', doi.includes('SAMAR') && doi.includes('LANGSUNG'), true);
  }

  console.log('== 6. shouldAnnounce stabil per siklus ==');
  {
    const db = makeDb();
    const svc = new CycleService(db);
    const d1 = await svc.getContext('g').catch(() => null); // seed acak tak dipakai
    const a1 = svc.shouldAnnounce('g', { lastPeriodStart: '2026-12-01' });
    const a2 = svc.shouldAnnounce('g', { lastPeriodStart: '2026-12-01' });
    t('deterministik per siklus', a1, a2);
    let trues = 0;
    for (let i = 0; i < 20; i++) trues += svc.shouldAnnounce('g', { lastPeriodStart: addDays('2026-01-01', i * 28) }) ? 1 : 0;
    t('bervariasi antar siklus (6–16 dari 20)', trues, (n) => n >= 6 && n <= 16);
  }

  console.log('== 7. Bias mood ==');
  {
    const db = makeDb();
    const calls = [];
    const client = { chat: async (msgs) => { calls.push(msgs); return { content: '{"label":"lelah","note":"badan kurang enak","valence":-0.3,"energy":-0.4}', toolCalls: [] }; } };
    const cycleMock = { getContext: async () => ({ phase: 'mens', dayOfCycle: 1, hint: 'mens (datang bulan) hari ke-1 dari siklus 28 hari. Energi rendah, lebih sensitif.' }) };
    const svc = new MoodService(db, client, cycleMock);
    await svc.generateForDate('m', today(), null);
    t('prompt mood memuat KONDISI SIKLUS', calls[0][1].content.includes('KONDISI SIKLUS'), true);
    t('bias fase mens tercantum', calls[0][1].content.includes('lelah/sensitif'), true);
    t('mood tersimpan', db.store.moods[`m:${today()}`].current.label, 'lelah');
  }

  console.log('== 8. Bias jadwal ==');
  {
    const db = makeDb();
    const calls = [];
    const acts = [];
    for (let i = 0; i < 13; i++) {
      acts.push({ title: `Aktivitas ${i}`, description: 'x', start: `0${6 + i}:${pad2((i * 7) % 60)}`, end: `0${6 + i}:${pad2((i * 7 + 20) % 60)}`, flexible: true, attention: i % 3 === 0 ? 'free' : 'soft', note: '' });
    }
    const client = { chat: async (msgs) => { calls.push(msgs); return { content: JSON.stringify({ summary: 'hari ringan', activities: acts }), toolCalls: [] }; } };
    const cycleMock = { getContext: async () => ({ phase: 'mens', dayOfCycle: 1, hint: 'mens', craving: 'bakso kuah panas' }) };
    const svc = new ScheduleService(db, client, undefined, undefined, cycleMock);
    await svc.generateForDate('s', today(), null, 'lelah');
    t('prompt jadwal memuat KONDISI SIKLUS BULANAN', calls.some((c) => c[1].content.includes('KONDISI SIKLUS BULANAN')), true);
    t('mens hari 1 → aturan hari ringan', calls.some((c) => c[1].content.includes('LEBIH RINGAN')), true);
  }

  console.log('== 9. Kabar hari pertama — enqueue & dedup ==');
  {
    const db = makeDb();
    const client = { chat: async () => { throw new Error('gateway lokal blok'); } };
    const svc = new ProactiveService(db, client, {
      getToday: async () => null,
      formatTodayContext: () => '',
    });
    const first = await svc.enqueueCycleNotice('u', { lastPeriodStart: today() });
    t('enqueue pertama sukses', first, true);
    const second = await svc.enqueueCycleNotice('u', { lastPeriodStart: today() });
    t('dedup per siklus → skip', second, false);
    t('tepat 1 dokumen', db.store.proactive.length, 1);
    const doc = db.store.proactive[0];
    t('type cycle_notice', doc.type, 'cycle_notice');
    t('topicKey per siklus', doc.payload.topicKey, `cycle_day_one:${today()}`);
    t('due beberapa menit ke depan', doc.dueAt.getTime() > Date.now(), true);
  }

  console.log('== 10. Template cycle_notice — gaya samar ==');
  {
    const db = makeDb();
    const client = { chat: async () => { throw new Error('gateway lokal blok'); } };
    const moodMock = { getToday: async () => null, formatContext: () => '', driftFromActivity: async () => null };
    const svc = new ProactiveService(db, client, {
      getToday: async () => null,
      formatTodayContext: () => '',
    }, moodMock);
    const text = await svc.compose('u', null, {
      userId: 'u', type: 'cycle_notice', dueAt: new Date(), status: 'pending',
      payload: { topicKey: `cycle_day_one:${today()}` },
    });
    t('fallback samar: keluhan perut, tanpa kata datang bulan', text.includes('perutku') && !/datang bulan/i.test(text), true);
    t('manja minta dibelingin', text.includes('dibelingin'), true);
  }

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
