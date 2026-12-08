/**
 * Reset peristiwa "Lagi ia alami" yang salah ditandai "diceritakan" oleh bug
 * blanket markDiscussed (proaktif menandai SEMUA event saat konteks di-inject,
 * padahal belum tentu diceritakan). Dikembalikan ke "pending" supaya jadi
 * bahan cerita segar esok hari — setelah konsolidasi malam & generate jadwal
 * baru.
 *
 * Grup yang dikembalikan:
 *  1) status 'active' (pill "diceritakan" di dashboard) → 'pending',
 *     discussedAt dihapus, expiresAt diperpanjang (agar tak kedaluwarsa).
 *  2) --deep: event 'resolved'/'expired' dari era bug (< 7 hari, tanpa
 *     dedupKey — arc/les/milestone dibiarkan agar alurnya tak rusak) →
 *     'pending' dengan resolusi dihapus & expiry baru.
 *
 * DRY-RUN default. Jalankan sungguhan:
 *   node -r dotenv/config scripts/reset-drama-events.js --apply
 *   node -r dotenv/config scripts/reset-drama-events.js --apply --deep
 */
const { MongoClient } = require('mongodb');
require('dotenv').config();

const USER_ID = process.env.SEED_USER_ID || '6289613894710';
const apply = process.argv.includes('--apply');
const deep = process.argv.includes('--deep');
const EXPIRY_DAYS = 3; // jendela hidup baru peristiwa yang dikembalikan

(async () => {
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI belum diset');
    process.exit(1);
  }
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const events = client.db().collection('life_events');

  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86400_000);
  const freshExpiry = new Date(now.getTime() + EXPIRY_DAYS * 86400_000);

  const all = await events.find({ userId: USER_ID }).toArray();
  console.log(`Total life_events user ${USER_ID}: ${all.length}`);

  const groupActive = all.filter((e) => e.status === 'active');
  const groupDeep = deep
    ? all.filter(
        (e) =>
          (e.status === 'resolved' || e.status === 'expired') &&
          new Date(e.resolution?.resolvedAt || e.updatedAt || 0) >= weekAgo &&
          !e.dedupKey
      )
    : [];

  const plan = (title, list) => {
    console.log(`\n== ${title}: ${list.length} event ==`);
    for (const e of list) {
      const kind = e.resolution?.kind ? ` [${e.resolution.kind}]` : '';
      console.log(`  • ${e.title}${kind} — status ${e.status} → pending`);
    }
  };
  plan('A. "Diceritakan" palsu (active)', groupActive);
  if (deep) plan('B. Era bug (< 7 hari, tanpa arc)', groupDeep);

  const restore = (e) => ({ plan: e.title }); // (dipakai di log dry-run)

  if (!apply) {
    console.log('\nDRY-RUN — tidak ada perubahan ditulis. Tambahkan --apply untuk menjalankan.');
    await client.close();
    return;
  }

  let n = 0;
  for (const e of [...groupActive, ...groupDeep]) {
    // Umur peristiwa dipertahankan kalau masih panjang (milestone 5–14 hari),
    // minimal jendela segar +3 hari agar tak kedaluwarsa begitu direset.
    const original = e.expiresAt ? new Date(e.expiresAt).getTime() : 0;
    const expiry = new Date(Math.max(original, freshExpiry.getTime()));
    await events.updateOne(
      { _id: e._id },
      {
        $set: { status: 'pending', triggerAt: now, expiresAt: expiry, updatedAt: now },
        $unset: { discussedAt: '', resolution: '' },
      }
    );
    n++;
  }
  console.log(`\n✓ ${n} peristiwa dikembalikan ke pending (expiry +${EXPIRY_DAYS} hari).`);
  console.log('Arc/milestone (ber-dedupKey) sengaja tidak disentuh.');

  const after = await events.countDocuments({ userId: USER_ID, status: { $in: ['pending', 'active'] } });
  console.log(`Sekarang hidup (pending+active): ${after}`);
  await client.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
