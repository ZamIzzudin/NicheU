/**
 * Buang jadwal hari ini yang rusak (korban bug zona waktu agenda — les muncul
 * pagi buta/siang padahal seharusnya 19:30, kerja 3.5 jam, "pulang" tanpa
 * kerja) supaya server me-generate ulang dengan perbaikan:
 *   - agenda dibaca di zona waktu aplikasi (les 19:30 WIB)
 *   - SCHEDULE_MODEL terpisah
 *   - anti-race generate
 *
 * JALANKAN SETELAH redeploy (kalau sebelum redeploy, kode lama akan
 * meng-generate ulang dengan bug yang sama). Batalkan juga pesan proaktif
 * terjadwal hari ini (sapaan/checkpoint/pamit dari jadwal rusak) — yang
 * dibuat ulang otomatis oleh jadwal baru; permintaan user & kabar siklus
 * dibiarkan.
 *
 *   node -r dotenv/config scripts/reset-today-schedule.js [--apply]
 */
const { MongoClient } = require('mongodb');
require('dotenv').config();

const USER_ID = process.env.SEED_USER_ID || '6289613894710';
const apply = process.argv.includes('--apply');
const LIFECYCLE = [
  'morning_greeting',
  'midday_checkin',
  'evening_wrap',
  'commute_leave',
  'commute_home',
  'activity_start',
  'activity_end',
  'idle_nudge',
];

const pad2 = (n) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

(async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI belum diset');
    process.exit(1);
  }
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db();
  const date = today();

  const sched = await db.collection('daily_schedules').findOne({ userId: USER_ID, date });
  if (!sched) {
    console.log(`Tidak ada jadwal ${date} — tidak ada yang perlu direset.`);
    await client.close();
    return;
  }
  console.log(`Jadwal ${date} akan dihapus (${sched.activities.length} aktivitas):`);
  for (const a of sched.activities) {
    console.log(`  • ${new Date(a.startAt).toISOString().slice(11, 16)}Z ${a.title}`);
  }

  const dayStart = new Date(`${date}T00:00:00+07:00`);
  const dayEnd = new Date(`${date}T23:59:59+07:00`);
  const pendings = await db
    .collection('proactive_messages')
    .find({
      userId: USER_ID,
      status: { $in: ['pending', 'sending'] },
      dueAt: { $gte: dayStart, $lte: dayEnd },
      type: { $in: LIFECYCLE },
    })
    .toArray();
  console.log(`\nPesan terjadwal hari ini yang ikut dibatalkan: ${pendings.length}`);
  for (const p of pendings) {
    console.log(`  • ${p.type} @ ${p.dueAt.toISOString().slice(11, 16)}Z ${(p.payload?.activityTitle || '').slice(0, 40)}`);
  }

  if (!apply) {
    console.log('\nDRY-RUN — tidak ada perubahan ditulis. Tambahkan --apply untuk menjalankan.');
    await client.close();
    return;
  }

  await db.collection('daily_schedules').deleteOne({ userId: USER_ID, date });
  const res = await db.collection('proactive_messages').updateMany(
    { _id: { $in: pendings.map((p) => p._id) } },
    { $set: { status: 'cancelled', error: 'reset-jadwal-rusak' } }
  );
  console.log(`\n✓ Jadwal ${date} dihapus; ${res.modifiedCount} pesan dibatalkan.`);
  console.log('Tick scheduler berikutnya akan me-generate ulang jadwal hari ini (dengan perbaikan).');
  await client.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
