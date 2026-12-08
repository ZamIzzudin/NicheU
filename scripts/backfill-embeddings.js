/**
 * Backfill embedding untuk memori tanpa vektor (agar graf 3D punya edge cosine).
 * Aman diulang: hanya memproses dokumen yang embedding-nya kosong.
 *   node -r dotenv/config scripts/backfill-embeddings.js
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { MongoClient } = require('mongodb');
const { Client } = require(path.join(ROOT, 'dist/server/core/client.js'));

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI env wajib di-set');
    process.exit(1);
  }
  const userId = (process.env.AUTHORIZED_PHONE || '').replace(/\D/g, '');
  if (!userId) {
    console.error('AUTHORIZED_PHONE env wajib di-set');
    process.exit(1);
  }

  const client = new Client();
  const mongo = new MongoClient(uri);
  await mongo.connect();
  const db = mongo.db();

  const missing = await db
    .collection('memories')
    .find({ userId, embedding: { $exists: false } })
    .toArray();

  console.log(`Memori tanpa embedding: ${missing.length}`);
  let ok = 0;
  for (const m of missing) {
    try {
      const embedding = await client.embed(m.content);
      await db
        .collection('memories')
        .updateOne({ _id: m._id }, { $set: { embedding, updatedAt: new Date() } });
      ok++;
    } catch (e) {
      console.warn(`  skip: ${m.content.slice(0, 50)} — ${e.message}`);
    }
  }
  console.log(`✓ ${ok}/${missing.length} embedding di-backfill`);
  await mongo.close();
  process.exit(0);
})().catch((e) => {
  console.error('Backfill gagal:', e.message);
  process.exit(1);
});
