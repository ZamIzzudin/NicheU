/**
 * Test KARAKTER TEMAN — background yang berevolusi, rotasi beat,
 * relasi bergeser, fakta jadi tabungan, dan orang lama tak pernah mati.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { DramaService } = require(path.join(ROOT, 'dist/server/domain/drama/service.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

const env = require(path.join(ROOT, 'dist/server/config/env.js')).env;
env.timezone = 'Asia/Jakarta';

const lifeEvents = [];
const memories = [
  { _id: 'm1', userId: 'u1', content: 'Bila teman sharing pertamaku di kantor Jakarta', importance: 0.65, category: 'friend', metadata: { friend: 'Nabila' }, createdAt: new Date(Date.now() - 5 * 86400_000), updatedAt: new Date(), accessCount: 0 },
];
const metaDocs = [];
let personaDoc = { _id: 'p1', userId: 'u1', selfProfile: {
  friends: [
    { name: 'Nabila', nickname: 'Bila', birthday: '03-18', note: 'temen sharing pertama di kantor', relationship: 'dekat', background: 'teman sharing pertama di kantor — sering makan siang bareng' },
    { name: 'Tika', birthday: '07-02', note: 'sahabat kuliah Polije', relationship: 'baik' },
    { name: 'Fia', nickname: 'Mba Fia', birthday: '01-26', note: 'temen drakor', relationship: 'cekcok' },
  ],
  milestones: [{ id: 'kontrak-kerja-2027', title: 'Kontrak kerja', date: '2027-11-30', kind: 'deadline' }],
} };
let idCounter = 0;
const oid = () => String(++idCounter).padStart(24, '0');

function matches(q) {
  return (d) => {
    for (const [k, v] of Object.entries(q || {})) {
      if (k === '_id') { if (String(d._id) !== String(v)) return false; continue; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const val = d[k];
        if (v.$regex && !v.$regex.test(String(val))) return false;
        if (v.$gte && !(new Date(val) >= new Date(v.$gte) || val >= v.$gte)) return false;
        if (v.$in && !v.$in.includes(val)) return false;
      } else if (d[k] !== v) return false;
    }
    return true;
  };
}
function chainable(docs) {
  const api = { sort: () => api, limit: () => api, toArray: async () => docs };
  return api;
}

// updateOne dengan $set path bertitik + positional $ (array filter)
function applySet(doc, $set) {
  for (const [p, v] of Object.entries($set || {})) {
    const parts = p.split('.');
    if (parts.includes('$')) {
      const arrKey = parts.slice(0, parts.indexOf('$')).join('.');
      const rest = parts.slice(parts.indexOf('$') + 1).join('.');
      // filter array: nama elemen (selfProfile.friends.name: X) di caller —
      // di mock, resolve filter 'selfProfile.friends.name' dari matches
      const arr = arrKey.split('.').reduce((o, k) => (o ? o[k] : undefined), doc);
      if (!Array.isArray(arr)) continue;
      const wantedName = doc.__filterName;
      const el = arr.find((x) => !wantedName || x.name === wantedName);
      if (!el) continue;
      if (rest) el[rest] = v; else Object.assign(el, v);
    } else {
      let o = doc;
      for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
      o[parts[parts.length - 1]] = v;
    }
  }
}

const db = {
  lifeEvents: {
    find: (q) => chainable(lifeEvents.filter(matches(q))),
    findOne: async (q) => {
      const docs = lifeEvents.filter(matches(q));
      return docs.length ? docs[docs.length - 1] : null;
    },
    countDocuments: async (q) => lifeEvents.filter(matches(q)).length,
    insertOne: async (doc) => { doc._id = oid(); lifeEvents.push(doc); return { insertedId: doc._id }; },
    updateOne: async (q, upd) => {
      const doc = lifeEvents.find((d) => matches(q)(d));
      if (doc) Object.assign(doc, upd.$set || {});
      return { modifiedCount: 1 };
    },
  },
  memories: {
    find: (q) => chainable(memories.filter(matches(q))),
    insertOne: async (doc) => { doc._id = oid(); memories.push(doc); return { insertedId: doc._id }; },
  },
  meta: {
    findOne: async (q) => metaDocs.find((d) => matches(q)(d)) || null,
    updateOne: async (q, upd) => {
      let doc = metaDocs.find((d) => matches(q)(d));
      if (!doc) { doc = { _id: q._id }; metaDocs.push(doc); }
      Object.assign(doc, upd.$set || {});
      return { modifiedCount: 1 };
    },
  },
  personas: {
    findOne: async (q) => (matches(q)(personaDoc) ? personaDoc : null),
    updateOne: async (q, upd) => {
      // ekstrak filter nama teman dari query dotted
      const name = q['selfProfile.friends.name'];
      personaDoc.__filterName = name;
      applySet(personaDoc, upd.$set);
      delete personaDoc.__filterName;
      if (upd.$push) {
        for (const [p, v] of Object.entries(upd.$push)) {
          const arr = p.split('.').reduce((o, k) => (o ? o[k] : undefined), personaDoc);
          if (Array.isArray(arr)) arr.push(v);
        }
      }
      return { modifiedCount: 1 };
    },
  },
  schedules: { find: (q) => chainable([]) },
  moods: { find: (q) => chainable([]) },
};

const BEAT_JSON = JSON.stringify({
  title: 'Bila ngajakin ikut gathering alumni kampus',
  description: 'Bila tag aku di grup alumni — ada gathering kecil bulan depan. Aku ragu: pengen ketemu teman lama, tapi jauh & malesan.',
  category: 'sosial',
  intensity: 'mild',
  mood: { valence: 0.05, energy: 0.03 },
  relationshipAfter: null,
  backgroundUpdate: 'Bila lagi aktif di grup alumni kampus — sering jadi pengurus acara gathering',
  fact: 'Bila pengurus gathering alumni kampus — aktif nyusun acara bulanan',
});

const fakeClient = {
  chat: async (msgs) => {
    const sys = msgs[0].content;
    if (sys.includes('BEAT HIDUP TEMAN')) return { content: BEAT_JSON };
    return { content: '{}' };
  },
};

const drama = new DramaService(db, null, fakeClient);
const persona = { selfProfile: personaDoc.selfProfile };

(async () => {
  console.log('== rotasi: teman lama naik panggung ==');
  // Fia beat-1 akan lahir duluan (arc Fia) — rotasi menunggu
  const fiaBeat = await drama.checkFriendArcs('u1', persona);
  t('arc Fia tetap jalan duluan', !!fiaBeat && fiaBeat.title.includes('Fia curhat'), true);
  t('beat Fia bawa metadata friend', fiaBeat.metadata.friend, 'Fia');

  // pending friend event → rotasi tertahan
  const none = await drama.checkFriendArcs('u1', persona);
  t('satu beat teman hidup pada satu waktu', none, null);

  // Fia beat-1 selesai & tua → beat-2 Fia? (since<7 → null) → rotasi jalan setelah Fia selesai
  await drama.resolve(String(fiaBeat._id), 'ia cerita panjang, aku dengerin', 'cerita_sama_user');
  const fiaDoc = lifeEvents.find((e) => e._id === fiaBeat._id);
  fiaDoc.updatedAt = new Date(Date.now() - 8 * 86400_000);
  // beat-2 Fia lahir — masih arc Fia yang menang (belum selesai)
  const fiaBeat2 = await drama.checkFriendArcs('u1', persona);
  t('arc Fia lanjut beat-2 sebelum rotasi', !!fiaBeat2 && fiaBeat2.title.includes('pendapat'), true);
  await drama.resolve(String(fiaBeat2._id), 'aku kasih pendapat', 'cerita_sama_user');
  lifeEvents.find((e) => e._id === fiaBeat2._id).updatedAt = new Date(Date.now() - 8 * 86400_000);
  const fiaBeat3 = await drama.checkFriendArcs('u1', persona);
  t('arc Fia tamat di beat-3', !!fiaBeat3 && fiaBeat3.title.includes('keputusan'), true);

  // Fia selesai → relasi & background bergeser saat dibahas user
  await drama.resolve(String(fiaBeat3._id), 'fia jeda sama pacarnya, aku lega', 'cerita_sama_user');
  const fia = personaDoc.selfProfile.friends.find((f) => f.name === 'Fia');
  t('relasi Fia → dekat-kembali (permanen)', fia.relationship, 'dekat-kembali');
  t('background Fia ter-update', /jeda dari pacarnya/.test(fia.background), true);
  t('fakta Fia masuk memori jangka panjang', memories.some((m) => m.category === 'friend' && /Fia/i.test(m.metadata?.friend || '')), true);

  console.log('\n== rotasi: teman yang paling lama tak terlihat ==');
  // semua beat tua (createdAt & updatedAt) → jeda 7 hari lolos
  lifeEvents.forEach((e) => {
    e.updatedAt = new Date(Date.now() - 9 * 86400_000);
    e.createdAt = new Date(Date.now() - 9 * 86400_000);
  });
  const beat = await drama.checkFriendArcs('u1', persona);
  t('beat rotasi lahir dari LLM', !!beat && beat.title === 'Bila ngajakin ikut gathering alumni kampus', true);
  t('beat menyasar teman tertua (Nabila)', beat.metadata.friend, 'Nabila');
  t('dedupKey friendbeat-nabila-1', beat.dedupKey, 'friendbeat-nabila-1');
  t('backgroundUpdate tersimpan di metadata', /alumni/.test(beat.metadata.backgroundUpdate), true);

  // resolve dibahas → background Nabila menimpa + fakta masuk memori
  await drama.resolve(String(beat._id), 'aku bilang mau pikir dulu', 'cerita_sama_user');
  const bila = personaDoc.selfProfile.friends.find((f) => f.name === 'Nabila');
  t('background Bila berevolusi', /pengurus acara gathering/.test(bila.background), true);
  t('relasi Bila tak berubah (null)', bila.relationship, 'dekat');
  t('fakta Bila jadi tabungan memori', memories.some((m) => m.metadata?.friend === 'Nabila' && /alumni/.test(m.content)), true);

  console.log('\n== friendContext: relasi + background + fakta ==');
  const fctx = await drama.friendContext('u1', persona);
  t('background teman masuk konteks prompt', /teman sharing pertama|pengurus gathering/.test(fctx), true);
  t('fakta teman terbawa ke prompt', /alumni|sharing pertamaku/.test(fctx), true);
  t('relasi teman terlihat', fctx.includes('(dekat') || fctx.includes('(baik'), true);

  console.log('\n== beat kedua: rotasi bergeser ke teman berikutnya ==');
  lifeEvents.forEach((e) => {
    e.updatedAt = new Date(Date.now() - 9 * 86400_000);
    e.createdAt = new Date(Date.now() - 9 * 86400_000);
    if (e.status === 'pending') e.status = 'resolved';
  });
  // Fia arc selesai semua → rotasi: Nabila pernah muncul (1x) vs Tika belum → Tika menang
  const beat2 = await drama.checkFriendArcs('u1', persona);
  t('rotasi bergeser ke teman berikutnya (Tika)', beat2 && beat2.metadata.friend === 'Tika', true);
  t('dedupKey Tika beat-1', beat2.dedupKey, 'friendbeat-tika-1');

  console.log('\n== tanpa LLM: rotasi aman ==');
  const dramaNoLLM = new DramaService(db, null);
  const safe = await dramaNoLLM.checkFriendArcs('u1', persona);
  t('tanpa client → null (rotasi off)', safe, null);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
