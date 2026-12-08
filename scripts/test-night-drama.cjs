/* Test perbaikan bug: (1) celah ujung malam availability, (2) penandaan
   drama "diceritakan" hanya jika benar-benar disebut di teks terkirim. */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { AvailabilityService } = require(path.join(ROOT, 'dist/server/domain/availability/service.js'));
const { DramaService } = require(path.join(ROOT, 'dist/server/domain/drama/service.js'));
const { env } = require(path.join(ROOT, 'dist/server/config/env.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

const pad2 = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** Jam terbaru `hh:mm` yang sudah LALU (juga boleh kemarin). */
function lastOccurrence(hh, mm) {
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  if (d.getTime() > Date.now()) d.setDate(d.getDate() - 1);
  return d;
}

function schedWith(activities) {
  return {
    userId: 'u',
    date: fmt(new Date()),
    activities: activities.map((a) => ({ id: a.title, title: a.title, description: '', startAt: a.start, endAt: a.end, flexible: true })),
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

(async () => {
  const savedQuiet = env.enableQuietHours;
  env.enableQuietHours = false;

  console.log('== A. Celah ujung malam (jadwal tamat sebelum quiet hours) ==');
  {
    const svc = new AvailabilityService({});

    // 1) Aktivitas terakhir tamat 23:00 beberapa menit lalu → asleep
    const end = lastOccurrence(23, 0);
    const sched = schedWith([
      { title: 'Nonton di kamar', start: new Date(end.getTime() - 40 * 60000), end },
      { title: 'Persiapan tidur', start: new Date(end.getTime() - 30 * 60000), end: new Date(end.getTime() - 1) },
    ]);
    const a1 = await svc.checkNow('u', sched);
    t('setelah aktivitas terakhir (malam) → asleep', a1.status, 'asleep');
    t('alasan: sudah istirahat', /istirahat/.test(a1.reason), true);
    t('janji bangun diisi', a1.freeAt && a1.freeAt.getTime() > Date.now(), true);

    // 2) Aktivitas sedang berjalan → perilaku lama tetap (soft)
    const now = new Date();
    const sched2 = schedWith([
      { title: 'Persiapan tidur', start: new Date(now.getTime() - 120000), end: new Date(now.getTime() + 30 * 60000) },
    ]);
    const a2 = await svc.checkNow('u', sched2);
    t('sedang persiapan tidur → busy_soft (tetap)', a2.status, 'busy_soft');

    // 3) Jadwal degenerate berakhir siang → TIDAK dianggap tidur seharian
    const siang = lastOccurrence(15, 0);
    const sched3 = schedWith([
      { title: 'Kerja', start: new Date(siang.getTime() - 3 * 3600000), end: siang },
    ]);
    const a3 = await svc.checkNow('u', sched3);
    t('jadwal tamat siang → free (bukan asleep)', a3.status, 'free');

    // 4) Jadwal malam masih berjalan → tidak asleep oleh aturan baru
    const now2 = new Date();
    const sched4 = schedWith([
      { title: 'Nobar drama', start: new Date(now2.getTime() - 600000), end: new Date(now2.getTime() + 45 * 60000) },
    ]);
    const a4 = await svc.checkNow('u', sched4);
    t('malam masih ada aktivitas → bukan asleep', a4.status !== 'asleep', true);
  }

  console.log('== B. Drama "diceritakan" — hanya yang benar-benar disebut ==');
  {
    const ids = {
      sarapan: '507f1f77bcf86cd799439011',
      konser: '507f1f77bcf86cd799439012',
      bosan: '507f1f77bcf86cd799439013',
    };
    const store = [
      { _id: ids.sarapan, userId: 'u', subject: 'nisa', status: 'pending', title: 'Lupa sarapan sebelum meeting pagi', description: '', intensity: 'minor' },
      { _id: ids.konser, userId: 'u', subject: 'nisa', status: 'pending', title: 'Tiket konser ONE OK ROCK bermasalah', description: '', intensity: 'medium' },
      { _id: ids.bosan, userId: 'u', subject: 'nisa', status: 'pending', title: 'Bosan makan mie instan tiap hari', description: '', intensity: 'minor' },
    ];
    const updates = [];
    const db = {
      lifeEvents: {
        find: (q) => ({
          toArray: async () =>
            store.filter(
              (e) =>
                e.userId === q.userId &&
                (q.status && q.status.$in ? q.status.$in.includes(e.status) : true)
            ),
        }),
        updateMany: async (q, upd) => {
          const want = q._id.$in.map(String);
          updates.push({ want, set: upd.$set });
          for (const e of store) if (want.includes(String(e._id))) Object.assign(e, upd.$set, { _id: e._id });
          return { modifiedCount: want.length };
        },
      },
    };
    const svc = new DramaService(db, undefined, undefined);

    // 1) Teks menyebut 3 token dari 1 judul → hanya itu yang ditandai
    const n1 = await svc.markDiscussedIfReferenced('u', 'aduhh tadi aku lupa sarapan sebelum meeting gara2 deadline 😭');
    t('1 peristiwa cocok', n1, 1);
    t('hanya event sarapan yang active', store.find((e) => String(e._id) === ids.sarapan).status, 'active');
    t('event lain tetap pending', store.filter((e) => e.status === 'pending').length, 2);

    // 2) Teks tidak menyebut apa pun → 0
    const n2 = await svc.markDiscussedIfReferenced('u', 'kamu udah makan belum? aku baru kelar ngoding');
    t('tidak ada yang cocok → 0', n2, 0);
    t('status tidak berubah', store.filter((e) => e.status === 'pending').length, 2);

    // 3) Teks lain menyebut judul konser
    const n3 = await svc.markDiscussedIfReferenced('u', 'tiket konsernya bermasalah nih, provider ngakak');
    t('event konser ikut tertandai', n3, 1);
    t('konser active', store.find((e) => String(e._id) === ids.konser).status, 'active');

    // 4) 1 token pendek → tidak cukup bukti
    const n4 = await svc.markDiscussedIfReferenced('u', 'aku bosan banget hari ini');
    t('1 token pendek → tidak ditandai', n4, 0);

    // 5) 1 token panjang (≥7) → cukup
    const n5 = await svc.markDiscussedIfReferenced('u', 'aku paling males pas meeting');
    t('1 token panjang (meeting) → ditandai', n5, 1);
    t('bosan masih pending', store.find((e) => String(e._id) === ids.bosan).status, 'pending');

    // 6) Teks kosong → aman
    const n6 = await svc.markDiscussedIfReferenced('u', '   ');
    t('teks kosong → 0', n6, 0);
  }

  env.enableQuietHours = savedQuiet;
  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
