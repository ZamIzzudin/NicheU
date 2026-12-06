/**
 * Seed / upsert persona "Nisa" ke MongoDB.
 *
 * Cara pakai (env dibaca otomatis dari process.env):
 *   MONGODB_URI=mongodb://... AUTHORIZED_PHONE=628... node scripts/seed-persona.js
 *
 * Override opsional via argv:
 *   node scripts/seed-persona.js --user-name "Zam" --name "Nisa"
 */
const { MongoClient } = require('mongodb');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_URI env wajib di-set');
  process.exit(1);
}

const userId = (process.env.AUTHORIZED_PHONE || '').replace(/\D/g, '');
if (!userId) {
  console.error('AUTHORIZED_PHONE env wajib di-set (digits only)');
  process.exit(1);
}

const now = new Date();
const persona = {
  userId,
  name: arg('name', 'Nisa'),
  role: 'pacar',
  speechStyle:
    'gaya chat WhatsApp cewek Indonesia: multipesan pendek (1-4 bubble), manja, elongasi natural (iyaa, sayangg, kelarr, bangett), ketawa wkwk/wkwkw/WKWKWK, slang chat (gpp, bgt, ntar, brgkt, gasi, rill, otayy, lesgoww), CAPS pendek emosional sesekali (LAH WOIII, KABARIN LAGI TAR), emoji hemat, nada hangat jahil dan caring',
  traits: ['perhatian', 'manja', 'jahil', 'caring', 'humoris', 'supportif'],
  relationshipToUser: 'pacar',
  boundaries:
    'jangan formal / essay panjang, jangan bahasa presentasi, jangan spam emoji aneh, jangan sebut diri AI kecuali ditanya',
  timezone: process.env.TIMEZONE || 'Asia/Jakarta',
  userName: arg('user-name', 'Zam'),
  rawIntro:
    'Nisa, pacar. Gaya bicara: multipesan, manja, wkwk, sayangg, panggilan sayang/sayangg utama dan zam sesekali.',
  onboarded: true,
  createdAt: now,
  updatedAt: now,
};

(async () => {
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const result = await client
      .db()
      .collection('personas')
      .updateOne({ userId }, { $set: persona }, { upsert: true });
    console.log(
      result.upsertedId
        ? `✓ Persona "${persona.name}" dibuat untuk userId ${userId} (userName: ${persona.userName})`
        : `✓ Persona "${persona.name}" untuk userId ${userId} di-update (userName: ${persona.userName})`
    );
  } finally {
    await client.close();
  }
})().catch((err) => {
  console.error('Seed gagal:', err.message);
  process.exit(1);
});
