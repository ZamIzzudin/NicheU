/**
 * Test KEHIDUPAN NYATA (availability): klasifikasi sibuk/tidur, antrean
 * balasan, penggeseran saat masih sibuk, konteks keterlambatan,
 * pre-announce agenda penting di jadwal.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { AvailabilityService } = require(path.join(ROOT, 'dist/server/domain/availability/service.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

// ---- env module: pin waktu tidur 23:30–06:30 (default) ----
const env = require(path.join(ROOT, 'dist/server/config/env.js')).env;
env.timezone = 'Asia/Jakarta';
env.enableQuietHours = true;
env.quietHoursStart = '23:30';
env.quietHoursEnd = '06:30';

// ---- mock db ----
const pending = [];
let idCounter = 0;
function oid() { return String(++idCounter).padStart(24, '0'); }
const db = {
  pendingReplies: {
    findOne: async (q) => {
      const docs = pending.filter(matches(q));
      return docs.length ? docs[docs.length - 1] : null;
    },
    findOneAndUpdate: async (q, upd) => {
      const doc = pending.find((d) => matches(q)(d));
      if (!doc) return null;
      Object.assign(doc, upd.$set);
      return doc;
    },
    insertOne: async (doc) => { doc._id = oid(); pending.push(doc); return { insertedId: doc._id }; },
    updateOne: async (q, upd) => {
      const doc = pending.find((d) => matches(q)(d));
      if (doc) {
        Object.assign(doc, upd.$set);
        if (upd.$push?.texts) doc.texts.push(upd.$push.texts);
      }
      return { modifiedCount: 1 };
    },
  },
  schedules: {
    findOne: async (q) => null,
  },
};

function matches(q) {
  return (d) => {
    for (const [k, v] of Object.entries(q || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        if (v.$in && !v.$in.some((x) => d[k] === x || String(d[k]) === String(x))) return false;
        if (v.$lte && !(new Date(d[k]) <= new Date(v.$lte))) return false;
      } else if (d[k] !== v) return false;
    }
    return true;
  };
}

const svc = new AvailabilityService(db);

// aktivitas helper: relative ke sekarang
function act(title, startOffsetMin, durMin, flexible) {
  const now = Date.now();
  return {
    id: title,
    title,
    startAt: new Date(now + startOffsetMin * 60_000),
    endAt: new Date(now + (startOffsetMin + durMin) * 60_000),
    status: 'planned',
    flexible,
  };
}

(async () => {
  console.log('== checkNow: klasifikasi ketersediaan ==');
  const free = await svc.checkNow('u1', { activities: [act('Les privat', 60, 90, false)], date: 'x' });
  t('belum mulai → free', free.status, 'free');

  const hard = await svc.checkNow('u1', {
    activities: [act('Les bahasa Inggris', -30, 90, false)],
    date: 'x',
  });
  t('sedang les (fixed) → busy_hard', hard.status, 'busy_hard');
  t('freeAt = selesai les', Math.round((new Date(hard.freeAt).getTime() - Date.now()) / 60000) > 50, true);
  t('reason menyebut judul', hard.reason.includes('Les bahasa Inggris'), true);

  const soft = await svc.checkNow('u1', {
    activities: [act('Nongkrong sama Bila', -10, 120, true)],
    date: 'x',
  });
  t('nongkrong (fleksibel) → busy_soft', soft.status, 'busy_soft');

  const mix = await svc.checkNow('u1', {
    activities: [act('Nongkrong', -30, 120, true), act('Rapat klien', -15, 45, false)],
    date: 'x',
  });
  t('tumpang tindih → yang penting menang', mix.status, 'busy_hard');
  t('yang dipilih rapat', mix.activity.title, 'Rapat klien');

  // jam tidur: pakai Date jam malam WIB
  const realNow = Date;
  const night = new Date('2026-12-08T17:00:00Z'); // 00:00 WIB (UTC+7)
  const savedNow = Date.now;
  global.Date = class extends realNow {
    constructor(...args) { if (args.length === 0) return night; return new realNow(...args); }
    static now() { return night.getTime(); }
  };
  const asleep = await svc.checkNow('u1', { activities: [], date: 'x' });
  t('tengah malam → asleep', asleep.status, 'asleep');
  t('bangun 06:30 WIB (= 23:30 UTC)', new Date(asleep.freeAt).getUTCHours(), 23);
  global.Date = realNow;
  t('waktu asli pulih', Date.now() > 1.7e12, true);

  console.log('\n== queueReply: pesan menumpuk ==');
  const hardInfo = await svc.checkNow('u1', {
    activities: [act('Les bahasa Inggris', -30, 60, false)],
    date: 'x',
  });
  await svc.queueReply('u2', hardInfo, 'sayang les jam berapa kelar?');
  const doc1 = pending.find((d) => d.userId === 'u2');
  t('antrean tercipta (busy_hard)', doc1.reason, 'busy_hard');
  t('dueAt ≈ selesai les + 2-7 mnt', doc1.dueAt > hardInfo.activity.endsAt, true);
  t('teks tersimpan', doc1.texts.join('|'), 'sayang les jam berapa kelar?');

  await svc.queueReply('u2', hardInfo, 'aku tunggu ya');
  t('pesan kedua menumpuk', doc1.texts.length, 2);
  t('tetap satu antrean', pending.filter((d) => d.userId === 'u2').length, 1);

  console.log('\n== processDue: masih sibuk → digeser, bukan dipaksa ==');
  let fired = [];
  const fire = async (uid, texts, late) => { fired.push({ uid, texts, late }); return true; };
  // antrean u2 jatuh tempo, tapi les masih berlanjut 60 menit lagi
  let n = await svc.processDue('u2', fire);
  t('tidak dipaksa saat masih les', n, 0);
  t('antrean digeser (bukan done)', doc1.status, 'queued');
  t('dueAt baru setelah les', doc1.dueAt > hardInfo.activity.endsAt, true);
  t('belum ada yang terkirim', fired.length, 0);

  console.log('\n== processDue: senggang → balas sekaligus ==');
  // ubah jadwal: les sudah selesai
  const freeInfo2 = { activities: [act('Les bahasa Inggris', -120, 60, false)], date: 'x' };
  const checkNow = svc.checkNow.bind(svc);
  svc.checkNow = async (uid, sched) => freeInfo2.activities[0].status === 'ongoing' && false || checkNow(uid, sched ?? { activities: [], date: 'x' });
  // jatuh tempo
  doc1.dueAt = new Date(Date.now() - 60_000);
  n = await svc.processDue('u2', fire);
  t('balasan dipicu', n, 1);
  t('semua pesan digabung', fired[0].texts.length, 2);
  t('konteks keterlambatan menyebut les', /Les bahasa Inggris/.test(fired[0].late), true);
  t('konteks menyuruh bales natural', /WAJIB balas seperti orang/.test(fired[0].late), true);
  t('antrean selesai', doc1.status, 'done');
  svc.checkNow = checkNow;

  console.log('\n== processDue: fire gagal → coba lagi ==');
  await svc.queueReply('u3', hardInfo, 'halo');
  const doc3 = pending.find((d) => d.userId === 'u3');
  doc3.dueAt = new Date(Date.now() - 60_000);
  const failFire = async () => { throw new Error('bot mati'); };
  n = await svc.processDue('u3', failFire);
  t('kegagalan tidak membuang antrean', doc3.status, 'queued');
  t('retry 5 menit lagi', Math.round((doc3.dueAt.getTime() - Date.now()) / 60000) <= 5, true);

  console.log('\n== lateContextFor: rasa tiap alasan ==');
  const cAsleep = svc.lateContextFor({ reason: 'asleep', queuedAt: new Date(), texts: ['x'] }, null);
  t('tidur → baru bangun', /baru bangun/.test(cAsleep), true);
  const cSoft = svc.lateContextFor(
    { reason: 'busy_soft', activityTitle: 'Jalan sore', queuedAt: new Date(), texts: ['x'] },
    null
  );
  t('santai → beberapa menit kemudian', /beberapa menit kemudian/.test(cSoft), true);
  const cSoft2 = svc.lateContextFor(
    { reason: 'agenda_soft', activityTitle: 'Jalan sore', queuedAt: new Date(), texts: ['a', 'b'] },
    null
  );
  t('alias agenda_soft juga dikenali', /beberapa menit kemudian/.test(cSoft2), true);
  t('plural pesan', /2 pesan/.test(cSoft2), true);

  console.log('\n== statusFor (UI) ==');
  const st = await svc.statusFor('u3');
  t('status membawa antrean', st.queued && st.queued.count === 1, true);

  console.log('\n== pre-announce di jadwal (pamit sebelum mulai) ==');
  const { ScheduleService } = require(path.join(ROOT, 'dist/server/domain/schedule/service.js'));
  const inserted = [];
  const schedDb = {
    proactive: {
      updateMany: async () => ({ modifiedCount: 0 }),
      insertMany: async (docs) => { inserted.push(...docs); return {}; },
    },
    schedules: {
      findOne: async () => null,
      updateOne: async () => ({ modifiedCount: 0 }),
    },
  };
  const schedSvc = new ScheduleService(schedDb, { chat: async () => ({ content: '[]' }) }, undefined, undefined);
  const today = new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate() + 1).padStart(2, '0')}`;
  const schedule = {
    userId: 'u1',
    date: iso,
    generatedAt: new Date(),
    activities: [
      act('Les bahasa Inggris', 600, 90, false),   // pamit harus muncul
      act('Main drum sendiri', 300, 45, true),     // fleksibel → tidak pamit
      act('Cek email', 400, 15, false),            // pendek → tidak pamit
    ],
  };
  await Object.getPrototypeOf(schedSvc).queueLifecycleMessages.call(schedSvc, 'u1', schedule);
  const announces = inserted.filter((d) => d.type === 'activity_start');
  t('pamit hanya untuk agenda penting & panjang', announces.length, 1);
  t('pamit menyasar les', announces[0]?.payload.activityTitle, 'Les bahasa Inggris');
  const startAt = new Date(schedule.activities[0].startAt).getTime();
  const diff = startAt - new Date(announces[0].dueAt).getTime();
  t('dikirim 3-8 menit sebelum mulai', diff >= 3 * 60_000 && diff <= 8 * 60_000, true);
  t('hint menyebut pamit + jam selesai', /pamit/.test(announces[0].payload.textHint), true);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
