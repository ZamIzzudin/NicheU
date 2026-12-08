/**
 * ANALISA JADWAL TER-GENERATE (read-only) — dasar desain metrik quality time.
 *
 * Menjawab: dengan jadwal yang sekarang, berapa lama Nisa "ada untuk user"?
 * Karena data lama belum punya field `attention`, aproksimasi:
 *   - HARD  ≈ flexible === false (les, meeting, agenda fixed)
 *   - SOFT  ≈ flexible !== false (semua aktivitas lain — inilah keluhan:
 *             hampir semua jam terjaga jadi "sibuk ringan")
 *   - FREE  ≈ celah antar aktivitas + sebelum/ sesudah (jam 06:00-23:00)
 *             — saat schedule granular, celah ini ≈ 0 → hampir tak ada
 *             waktu yang benar-benar senggang.
 *
 * Jalankan: node -r dotenv/config scripts/analyze-attention.cjs
 */
const { MongoClient } = require('mongodb');
require('dotenv').config();

const USER_ID = process.env.SEED_USER_ID || process.env.AUTHORIZED_PHONE || '6289613894710';
const TZ = 'Asia/Jakarta';

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI belum di-set');
    process.exit(1);
  }
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();

  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
  const schedules = await db
    .collection('daily_schedules')
    .find({ userId: USER_ID, date: { $gte: since.toISOString().slice(0, 10) } })
    .sort({ date: -1 })
    .limit(14)
    .toArray();
  const agendas = await db
    .collection('agenda_events')
    .find({ userId: USER_ID, status: { $in: ['confirmed', 'pending'] } })
    .toArray();

  const agendaByDate = new Map();
  for (const a of agendas) {
    const d = new Date(a.startAt).toISOString().slice(0, 10);
    if (!agendaByDate.has(d)) agendaByDate.set(d, []);
    agendaByDate.get(d).push(a);
  }

  if (!schedules.length) {
    console.log('Tidak ada schedule 14 hari terakhir.');
    await client.close();
    return;
  }

  console.log(
    'tanggal     hari      act  jadwal(m)  HARD(m)  SOFT(m)  FREE(m)  terpanjang-soft  agenda'
  );
  console.log('-'.repeat(100));

  const rows = [];
  for (const s of [...schedules].sort((a, b) => a.date.localeCompare(b.date))) {
    const acts = (s.activities || []).slice().sort(
      (a, b) => new Date(a.startAt) - new Date(b.startAt)
    );
    const dayStart = new Date(`${s.date}T06:00:00+07:00`).getTime();
    const dayEnd = new Date(`${s.date}T23:00:00+07:00`).getTime();

    let hard = 0;
    let soft = 0;
    let covered = [];
    for (const a of acts) {
      const st = Math.max(new Date(a.startAt).getTime(), dayStart);
      const en = Math.min(new Date(a.endAt).getTime(), dayEnd);
      if (en <= st) continue;
      const mins = Math.round((en - st) / 60000);
      if (a.flexible === false) hard += mins;
      else soft += mins;
      covered.push([st, en]);
    }
    covered.sort((a, b) => a[0] - b[0]);

    // celah bebas (merge dulu interval yang tumpang tindih)
    const merged = [];
    for (const [st, en] of covered) {
      if (merged.length && st <= merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], en);
      } else merged.push([st, en]);
    }
    let free = 0;
    let cursor = dayStart;
    for (const [st, en] of merged) {
      if (st > cursor) free += Math.round((st - cursor) / 60000);
      cursor = Math.max(cursor, en);
    }
    if (cursor < dayEnd) free += Math.round((dayEnd - cursor) / 60000);

    // stretch SOFT beruntun terpanjang (tanpa celah ≥ 15 menit di antaranya)
    let longestSoft = 0;
    {
      const softOnly = covered.filter(([st], i) => acts.find(
        (a) => Math.max(new Date(a.startAt).getTime(), dayStart) === st && a.flexible !== false
      ));
      // hitung dari aktivitas flexible berurutan dengan jeda antar < 15 mnt
      const flex = acts.filter((a) => a.flexible !== false);
      let run = 0;
      let prevEnd = null;
      for (const a of flex) {
        const st = Math.max(new Date(a.startAt).getTime(), dayStart);
        const en = Math.min(new Date(a.endAt).getTime(), dayEnd);
        const mins = Math.round((en - st) / 60000);
        if (prevEnd === null || st - prevEnd <= 15 * 60000) run += mins;
        else run = mins;
        prevEnd = en;
        longestSoft = Math.max(longestSoft, run);
      }
      void softOnly;
    }

    const dow = new Date(`${s.date}T12:00:00+07:00`).toLocaleDateString('id-ID', {
      weekday: 'short',
      timeZone: TZ,
    });
    const ag = (agendaByDate.get(s.date) || []).map((x) => `${x.title}`).join(', ');
    const total = hard + soft;
    console.log(
      `${s.date}  ${dow.padEnd(9)} ${String(acts.length).padStart(3)}  ${String(total).padStart(9)}  ${String(hard).padStart(7)}  ${String(soft).padStart(7)}  ${String(free).padStart(7)}  ${String(longestSoft).padStart(15)}m  ${ag || '-'}`
    );
    rows.push({ date: s.date, dow, acts: acts.length, hard, soft, free, longestSoft, ag });
  }

  console.log('-'.repeat(100));
  const avg = (k) => Math.round(rows.reduce((s, r) => s + r[k], 0) / rows.length);
  console.log(
    `rata-rata: ${avg('acts')} aktivitas | jadwal ${avg('hard') + avg('soft')}m | HARD ${avg('hard')}m | SOFT ${avg('soft')}m | FREE ${avg('free')}m | soft-beruntun ${avg('longestSoft')}m`
  );
  const weekend = rows.filter((r) => ['Sab', 'Ming', 'Sabtu', 'Ahad'].includes(r.dow));
  if (weekend.length) {
    console.log(
      `weekend (${weekend.length} hari): SOFT rata ${Math.round(weekend.reduce((s, r) => s + r.soft, 0) / weekend.length)}m — libur pun masih "sibuk ringan" hampir sepanjang hari?`
    );
  }

  await client.close();
})().catch((e) => {
  console.error('GAGAL:', e.message);
  process.exit(1);
});
