/**
 * Seed background & fakta awal teman-teman Nisa (grounded dari note persona).
 * Idempotent: background hanya diisi kalau kosong; fakta memory dicek duplikat.
 * Jalankan: node -r dotenv/config scripts/seed-friend-facts.js
 */
const { MongoClient } = require('mongodb');
require('dotenv').config();

const USER_ID = process.env.SEED_USER_ID || '6289613894710';

const FRIENDS = [
  {
    name: 'Nabila',
    background: 'teman sharing pertama di kantor Jakarta — orang pertama yang bikin aku nyaman di kota ini; sering makan siang bareng',
    facts: [
      'Bila teman sharing pertamaku di kantor Jakarta — aku sering cerita soal homesick sama dia',
    ],
  },
  {
    name: 'Tika',
    background: 'sahabat kuliah Polije yang hobi cafe hunting — masih rutin teleponan & saling rekomendasi kafe',
    facts: [
      'Tika sahabat kuliahku di Polije, hobinya cafe hunting — suka ngirimin rekomendasi kafe baru',
    ],
  },
  {
    name: 'Wilya',
    background: 'mentor mobile dev di kantor — panutanku soal teknis & career path',
    facts: [
      'Mba Wil mentorku mobile dev di kantor — banyak ngajarin aku soal clean code & career',
    ],
  },
  {
    name: 'Fia',
    background: 'teman nonton drakor satu kantor — lagi drama sama pacarnya yang makin dingin & sering nyepelain',
    facts: [
      'Mba Fia teman nonton drakorku — belakangan drama sama pacarnya yang dingin',
    ],
  },
  {
    name: 'Nelly',
    background: 'kakak satu-satunya, tinggal di Pasuruan sama orang tua — nomor pertama yang aku telepon kalau apa-apa',
    facts: [
      'Mba Nelly kakak satu-satunya, tinggal di Pasuruan bareng orang tua — paling rotan kalau aku telat kabar',
    ],
  },
];

(async () => {
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db();
  const personas = db.collection('personas');
  const memories = db.collection('memories');

  const persona = await personas.findOne({ userId: USER_ID });
  if (!persona) {
    console.log('Persona tidak ditemukan — jalankan seed-persona dulu');
    process.exit(1);
  }
  const friends = persona.selfProfile?.friends || [];

  let bgUpdated = 0;
  for (const f of FRIENDS) {
    const existing = friends.find((x) => x.name === f.name);
    if (!existing) {
      console.log(`  ? ${f.name} tidak ada di persona — dilewati`);
      continue;
    }
    if (!existing.background) {
      await personas.updateOne(
        { userId: USER_ID, 'selfProfile.friends.name': f.name },
        { $set: { 'selfProfile.friends.$.background': f.background } }
      );
      bgUpdated++;
      console.log(`  ✓ ${f.name}: background diisi`);
    } else {
      console.log(`  = ${f.name}: background sudah ada — tidak ditimpa`);
    }
    for (const fact of f.facts) {
      const dupe = await memories.findOne({ userId: USER_ID, content: fact });
      if (dupe) continue;
      await memories.insertOne({
        userId: USER_ID,
        content: fact,
        importance: 0.65,
        category: 'friend',
        metadata: { friend: f.name, source: 'seed' },
        createdAt: new Date(),
        updatedAt: new Date(),
        accessCount: 0,
      });
      console.log(`  ✓ memori teman: "${fact.slice(0, 60)}…"`);
    }
  }

  console.log(`\nSelesai: ${bgUpdated} background diisi.`);
  await client.close();
})().catch((e) => {
  console.error('Seed gagal:', e.message);
  process.exit(1);
});
