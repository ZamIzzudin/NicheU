/**
 * Generate ULANG jadwal hari ini langsung ke DB prod — dari lokal.
 * (Gateway LLM kini menerima koneksi lokal, jadi tidak perlu tunggu redeploy.)
 *
 * Yang dilakukan:
 *  1. Ambil persona + mood hari ini dari prod (mood di-generate bila belum ada)
 *  2. Buang jadwal hari ini yang rusak + batalkan pesan terjadwal hari ini
 *     (sapaan/checkpoint/pamit — yang dibuat ulang otomatis; permintaan user
 *     & kabar siklus dibiarkan)
 *  3. generateForDate dengan kode BARU: agenda dibaca zona waktu aplikasi
 *     (les 19:30 WIB), guard race, model jadwal SCHEDULE_MODEL
 *
 * Pesan terjadwal baru HANYA untuk waktu depan (tidak ada spam kejar masa
 * lalu). Jadwal malam ini tetap di-generate server Dokploy (kode lama) —
 * deploy commit terbaru sebelum 22:00 WIB supaya besok tidak kena bug lagi.
 *
 *   node -r dotenv/config scripts/regen-today-schedule.js [--model=mimo-v2.6-flash]
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
require('dotenv').config();

const { MongoClient } = require('mongodb');
const { Database } = require(path.join(ROOT, 'dist/server/db/mongo.js'));
const { Client } = require(path.join(ROOT, 'dist/server/core/client.js'));
const { PersonaService } = require(path.join(ROOT, 'dist/server/domain/persona/service.js'));
const { MoodService } = require(path.join(ROOT, 'dist/server/domain/mood/service.js'));
const { CycleService } = require(path.join(ROOT, 'dist/server/domain/cycle/service.js'));
const { AgendaService } = require(path.join(ROOT, 'dist/server/domain/agenda/service.js'));
const { ScheduleService } = require(path.join(ROOT, 'dist/server/domain/schedule/service.js'));
const { env } = require(path.join(ROOT, 'dist/server/config/env.js'));
const { formatTimeInTz, formatDateInTz } = require(path.join(ROOT, 'dist/server/utils/time.js'));

const USER_ID = process.env.SEED_USER_ID || '6289613894710';
const modelArg = process.argv.find((a) => a.startsWith('--model='));
const scheduleModel = (modelArg && modelArg.slice(8)) || process.env.SCHEDULE_MODEL || 'mimo-v2.6-flash';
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

(async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI belum diset');
    process.exit(1);
  }
  const date = formatDateInTz();
  console.log(`Tanggal (WIB): ${date} · user ${USER_ID}`);
  console.log(`Model jadwal: ${scheduleModel}\n`);

  const mongo = new Database(process.env.MONGODB_URI);
  await mongo.connect();
  const db = mongo;
  const raw = { close: () => mongo['close'] && null };

  // 1. Persona + mood hari ini
  const llm = new Client({ name: scheduleModel, base_url: env.apiBaseUrl, api_key: env.apiKey });
  const personaService = new PersonaService(db, llm);
  const persona = await personaService.get(USER_ID);
  if (!persona) {
    console.error('Persona tidak ditemukan untuk', USER_ID);
    await mongo.close();
    process.exit(1);
  }
  const cycleService = new CycleService(db);
  const moodService = new MoodService(db, llm, cycleService);
  const mood = await moodService.ensureToday(USER_ID, persona);
  console.log(`Mood hari ini: ${mood.current.label} — ${mood.current.note}\n`);

  // 2. Buang jadwal rusak + pesan terjadwal hari ini
  const dayStart = new Date(`${date}T00:00:00+07:00`);
  const dayEnd = new Date(`${date}T23:59:59+07:00`);
  const pendings = await db.proactive
    .find({
      userId: USER_ID,
      status: { $in: ['pending', 'sending'] },
      dueAt: { $gte: dayStart, $lte: dayEnd },
      type: { $in: LIFECYCLE },
    })
    .toArray();
  const del = await db.schedules.deleteOne({ userId: USER_ID, date });
  const canc = await db.proactive.updateMany(
    { _id: { $in: pendings.map((p) => p._id) } },
    { $set: { status: 'cancelled', error: 'reset-jadwal-rusak' } }
  );
  console.log(`Dibuang: ${del.deletedCount} jadwal, ${canc.modifiedCount} pesan terjadwal.\n`);

  // 3. Generate ulang (kode baru — TZ agenda benar, les 19:30 WIB masuk)
  const scheduleService = new ScheduleService(
    db,
    llm,
    new AgendaService(db),
    undefined,
    cycleService
  );
  const sched = await scheduleService.generateForDate(USER_ID, date, persona, mood.current.label);

  console.log(`\n=== Jadwal baru ${date} (${sched.activities.length} aktivitas) ===`);
  for (const a of sched.activities) {
    const status = a.status === 'done' ? '·selesai' : a.status;
    console.log(`  ${formatTimeInTz(new Date(a.startAt))}–${formatTimeInTz(new Date(a.endAt))} [${a.attention}] ${a.title} ${status}`);
  }
  const queued = await db.proactive
    .find({ userId: USER_ID, status: 'pending', dueAt: { $gte: new Date() } })
    .sort({ dueAt: 1 })
    .toArray();
  console.log(`\n=== Pesan terjadwal berikutnya (${queued.length}) ===`);
  for (const p of queued.slice(0, 12)) {
    console.log(`  ${formatTimeInTz(new Date(p.dueAt))} ${p.type} ${p.payload?.activityTitle || ''}`);
  }
  await mongo.close();
  console.log('\n✓ Selesai. Jadwal + pesan tertulis ke DB prod.');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
