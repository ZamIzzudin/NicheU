/* Test perbaikan 9 Des: (1) zona waktu pembacaan agenda (getHours() kontainer
   UTC salah membaca les 19:30 WIB → 12:30), (2) race dua generateForDate
   paralel, (3) supresi pesan proaktif dobel + pamit basi. */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { AgendaService } = require(path.join(ROOT, 'dist/server/domain/agenda/service.js'));
const { ScheduleService } = require(path.join(ROOT, 'dist/server/domain/schedule/service.js'));
const { ProactiveService } = require(path.join(ROOT, 'dist/server/domain/proactive/service.js'));
const { env } = require(path.join(ROOT, 'dist/server/config/env.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}
const pad2 = (n) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

function makeDb() {
  const store = { schedules: {}, proactive: [], meta: {} };
  return {
    store,
    schedules: {
      findOne: async (q) => store.schedules[`${q.userId}:${q.date}`] || null,
      updateOne: async (q, upd) => {
        store.schedules[`${q.userId}:${q.date}`] = Object.assign(store.schedules[`${q.userId}:${q.date}`] || {}, upd.$set || {});
        return { matchedCount: 1 };
      },
    },
    proactive: {
      findOne: async () => null,
      insertOne: async (doc) => { store.proactive.push(doc); return { insertedId: 'x' }; },
      insertMany: async (docs) => { store.proactive.push(...docs); return { insertedIds: docs.map(() => 'x') }; },
      updateMany: async () => ({ modifiedCount: 0 }),
      countDocuments: async (q) => {
        if (q && q.type && q.status === 'sent') return 0;
        return 0;
      },
      findOneAndUpdate: async (q, upd) => {
        const doc = store.proactive.find(
          (m) =>
            m.userId === q.userId &&
            m.status === 'pending' &&
            new Date(m.dueAt).getTime() <= Date.now()
        );
        if (!doc) return null;
        Object.assign(doc, upd.$set || {});
        return { value: doc };
      },
      updateOne: async (q, upd) => {
        const doc = store.proactive.find((m) => String(m._id) === String(q._id));
        if (doc) Object.assign(doc, upd.$set || {});
        return { matchedCount: doc ? 1 : 0 };
      },
    },
    meta: {
      findOne: async (q) => store.meta[String(q._id)] || null,
      updateOne: async (q, upd) => {
        store.meta[String(q._id)] = Object.assign(store.meta[String(q._id)] || {}, upd.$set || {});
        return { matchedCount: 1 };
      },
    },
    memories: { find: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [] }) }) }) },
  };
}

(async () => {
  const savedQuiet = env.enableQuietHours;
  env.enableQuietHours = false;

  console.log('== 1. Zona waktu agenda (les 19:30 WIB = 12:30Z) ==');
  {
    const db = {
      agendas: {
        find: () => ({
          sort: () => ({
            toArray: async () => [
              {
                _id: 'ev1',
                userId: 'u',
                title: 'Les bahasa Inggris',
                category: 'les',
                description: 'Kelas speaking',
                startAt: new Date('2026-12-09T12:30:00Z'), // 19:30 WIB
                endAt: new Date('2026-12-09T14:00:00Z'),   // 21:00 WIB
                fixed: true,
                status: 'planned',
                recurrence: { frequency: 'weekly', byDay: [3, 6], until: '2027-03-08' }, // Rabu & Sabtu
              },
            ],
          }),
        }),
      },
      self_states: { findOne: async () => null },
      selfStates: { findOne: async () => null },
    };
    const svc = new AgendaService(db);
    const occ = await svc.forDate('u', '2026-12-09');
    t('kejadian terbaca', occ.length, 1);
    t('jam mulai tetap 19:30 WIB (12:30Z) — bukan jam kontainer', occ[0].startAt.toISOString(), '2026-12-09T12:30:00.000Z');
    t('jam selesai 21:00 WIB (14:00Z)', occ[0].endAt.toISOString(), '2026-12-09T14:00:00.000Z');

    // formatUpcomingContext tak lagi menampilkan jam kontainer (pakai Rabu/Sabtu
    // berikutnya supaya masuk daftar "mendatang")
    let futureDate = null;
    for (let i = 1; i <= 7; i++) {
      const d = new Date(Date.now() + i * 86400_000);
      if (d.getDay() === 3 || d.getDay() === 6) {
        futureDate = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        break;
      }
    }
    const occ2 = await svc.forDate('u', futureDate);
    t('occurrence Rabu/Sabtu depan terbaca', occ2.length, 1);
    const ctx = await svc.formatUpcomingContext('u', 14);
    t('konteks agenda menampilkan 19:30', /19:30/.test(ctx), true);
  }

  console.log('== 2. Race dua generateForDate paralel ==');
  {
    const db = makeDb();
    let calls = 0;
    const acts = [];
    for (let i = 0; i < 13; i++) {
      acts.push({
        title: `Aktivitas ${i}`, description: 'x',
        start: `${pad2(6 + i)}:00`, end: `${pad2(6 + i)}:40`,
        flexible: true, attention: 'soft', note: '',
      });
    }
    const client = {
      chat: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 60));
        return { content: JSON.stringify({ summary: 'hari biasa', activities: acts }), toolCalls: [] };
      },
    };
    const svc = new ScheduleService(db, client);
    const [a, b] = await Promise.all([
      svc.generateForDate('u', today(), null),
      svc.generateForDate('u', today(), null),
    ]);
    t('LLM cuma dipanggil sekali', calls, 1);
    t('kedua pemanggil dapat hasil sama', a, b);
    t('satu dokumen jadwal tersimpan', Object.keys(db.store.schedules).length, 1);
  }

  console.log('== 3. Supresi checkpoint setelah obrolan organik ==');
  {
    const mk = () => {
      const db = makeDb();
      const sent = [];
      const client = { chat: async () => ({ content: 'pagi sayangg\n\nsemangat hari ini yaa', toolCalls: [] }) };
      const sched = { getToday: async () => null, formatTodayContext: () => '' };
      const mood = { getToday: async () => null, formatContext: () => '', driftFromActivity: async () => null };
      const svc = new ProactiveService(db, client, sched, mood);
      const send = async (uid, text) => { sent.push(text); };
      return { db, svc, send, sent };
    };

    // A. morning_greeting 5 mnt setelah obrolan organik → batal
    {
      const { db, svc, send, sent } = mk();
      db.store.proactive.push({ _id: 'm1', userId: 'u', type: 'morning_greeting', dueAt: new Date(Date.now() - 60_000), status: 'pending', payload: {} });
      db.store.meta['lastoutbound:u'] = { value: Date.now() - 5 * 60_000 };
      const n = await svc.processDue('u', null, send);
      t('morning 5 mnt setelah chat → tidak terkirim', n, 0);
      t('dibatalkan: kabar-organik-baru-terjadi', db.store.proactive[0].status, 'cancelled');
      t('tidak ada pesan terkirim', sent.length, 0);
    }

    // B. midday 10 mnt setelah obrolan → batal
    {
      const { db, svc, send, sent } = mk();
      db.store.proactive.push({ _id: 'm2', userId: 'u', type: 'midday_checkin', dueAt: new Date(Date.now() - 60_000), status: 'pending', payload: {} });
      db.store.meta['lastoutbound:u'] = { value: Date.now() - 10 * 60_000 };
      const n = await svc.processDue('u', null, send);
      t('midday 10 mnt setelah chat → tidak terkirim', n, 0);
      t('dibatalkan', db.store.proactive[0].status, 'cancelled');
    }

    // C. pagi 2 jam setelah obrolan → tetap terkirim
    {
      const { db, svc, send, sent } = mk();
      db.store.proactive.push({ _id: 'm3', userId: 'u', type: 'morning_greeting', dueAt: new Date(Date.now() - 60_000), status: 'pending', payload: {} });
      db.store.meta['lastoutbound:u'] = { value: Date.now() - 120 * 60_000 };
      const n = await svc.processDue('u', null, send);
      t('morning 2 jam setelah chat → terkirim', n, 1);
      t('terkirim beneran', sent.length, 1);
      t('tanda lastoutbound diperbarui', db.store.meta['lastoutbound:u'].value >= Date.now() - 5000, true);
    }

    // D. pamit basi — aktivitas sudah mulai 30 mnt lalu
    {
      const { db, svc, send, sent } = mk();
      db.store.proactive.push({
        _id: 'm4', userId: 'u', type: 'activity_start', dueAt: new Date(Date.now() - 60_000), status: 'pending',
        payload: { activityTitle: 'Les bahasa Inggris', activityStart: new Date(Date.now() - 30 * 60_000).toISOString() },
      });
      const n = await svc.processDue('u', null, send);
      t('pamit 30 mnt terlambat → tidak terkirim', n, 0);
      t('dibatalkan: pamit-terlambat', db.store.proactive[0].status, 'cancelled');
    }

    // E. pamit tepat waktu — aktivitas mulai 2 mnt lagi → terkirim
    {
      const { db, svc, send, sent } = mk();
      db.store.proactive.push({
        _id: 'm5', userId: 'u', type: 'activity_start', dueAt: new Date(Date.now() - 60_000), status: 'pending',
        payload: { activityTitle: 'Les bahasa Inggris', activityStart: new Date(Date.now() + 3 * 60_000).toISOString() },
      });
      const n = await svc.processDue('u', null, send);
      t('pamit tepat waktu → terkirim', n, 1);
    }

    // F. kabar "selesai" basi — jatuh tempo 1 jam lalu
    {
      const { db, svc, send, sent } = mk();
      db.store.proactive.push({
        _id: 'm6', userId: 'u', type: 'activity_end', dueAt: new Date(Date.now() - 61 * 60_000), status: 'pending',
        payload: { activityTitle: 'Kerja' },
      });
      const n = await svc.processDue('u', null, send);
      t('activity_end 1 jam terlambat → tidak terkirim', n, 0);
      t('dibatalkan: kabar-selesai-terlambat', db.store.proactive[0].status, 'cancelled');
    }
  }

  env.enableQuietHours = savedQuiet;
  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
