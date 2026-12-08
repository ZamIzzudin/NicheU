/**
 * Test MESIN EVOLUSI DIRI:
 * 1. Interest Drift — minat bergeser mengikuti bukti memori (≥3 bukti),
 *    minat lama meredup → pastInterests (tidak dihapus), cooldown 30 hari.
 * 2. Goal Revision di finale bab — target tercapai keluar dari daftar aktif
 *    → achievedGoals + memori pencapaian.
 * 3. Bio Rewrite di ending besar — baris identitas TETAP (jangkar validasi),
 *    memori transisi "dulu X sekarang Y" selalu lahir.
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

// ---- mock db (pola test-friends: dotted $set/$push) ----
const lifeEvents = [];
const memories = [];
const metaDocs = [];
let idCounter = 0;
function oid() { return String(++idCounter).padStart(24, '0'); }

function matches(q) {
  return (d) => {
    for (const [k, v] of Object.entries(q || {})) {
      if (k === '_id') { if (String(d._id) !== String(v)) return false; continue; }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const val = d[k];
        if (v.$in && !v.$in.includes(val)) return false;
        if (v.$gte && !(new Date(val) >= new Date(v.$gte) || val >= v.$gte)) return false;
        if (v.$lt && !(new Date(val) < new Date(v.$lt) || val < v.$lt)) return false;
        if (v.$lte && !(new Date(val) <= new Date(v.$lte) || val <= v.$lte)) return false;
        if (v.$ne && val === v.$ne) return false;
      } else if (d[k] !== v) return false;
    }
    return true;
  };
}
function chainable(docs) {
  const api = { sort: () => api, limit: () => api, toArray: async () => docs };
  return api;
}
function applySet(doc, set) {
  for (const [p, v] of Object.entries(set || {})) {
    const parts = p.split('.');
    let o = doc;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = v;
  }
}

const personaDoc = {
  userId: 'u1',
  selfProfile: {
    bio: 'Namaku Nisa, 26 tahun, asal Pasuruan. Aku mobile developer di Jakarta. Aku main drum, dengerin musik indie, dan suka jalan-jalan. Aku anak rumah tangga sederhana, punya kakak perempuan bernama Nelly.',
    interests: ['drum', 'musik indie', 'jalan-jalan', 'nonton drama korea'],
    longTermGoals: ['Ikut open mic drum tahun ini', 'Naik jabatan jadi senior mobile dev'],
    pastInterests: [],
    achievedGoals: [],
    milestones: [],
    friends: [],
  },
};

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
    updateMany: async (q, upd) => {
      lifeEvents.filter(matches(q)).forEach((d) => Object.assign(d, upd.$set || {}));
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
    findOne: async () => personaDoc,
    updateOne: async (q, upd) => {
      applySet(personaDoc, upd.$set);
      if (upd.$push) {
        for (const [p, v] of Object.entries(upd.$push)) {
          const arr = p.split('.').reduce((o, k) => (o ? o[k] : undefined), personaDoc);
          if (Array.isArray(arr)) arr.push(...(v.$each || [v]));
        }
      }
      return { modifiedCount: 1 };
    },
  },
  schedules: { find: (q) => chainable([]) },
  moods: { find: (q) => chainable([]) },
};

const DRIFT_JSON = JSON.stringify({
  add: [
    { interest: 'latihan baking', evidence: [1, 2, 3] },
    { interest: 'drum', evidence: [1, 2, 3] },           // duplikat → ditolak
    { interest: 'fotografi analog', evidence: [4] },     // bukti <3 → ditolak
  ],
  dim: ['nonton drama korea'],
  event: { title: 'Aku bikin brownies gagal tapi seneng', description: 'Malam ini nyoba resep TikTok lagi. Meletus di oven, tapi wanginya juara.', category: 'sosial' },
  memory: 'Aku sadar belakangan aku lebih sering baking daripada nonton drama korea.',
});

const GOALS_JSON = JSON.stringify({
  achieved: [
    { goal: 'Ikut open mic drum tahun ini', note: 'sudah tampil bulan lalu', evidence: [1] },
    { goal: 'Target palsu', note: 'bukan anggota daftar', evidence: [1] },   // ditolak
  ],
  added: ['Bikin band sendiri tahun depan'],
});

const BIO_JSON = JSON.stringify({
  bio: 'Namaku Nisa, 26 tahun, asal Pasuruan. Aku mobile developer — baru saja pindah ke Bandung untuk posisi baru. Aku main drum, dengerin musik indie, dan suka jalan-jalan. Aku anak rumah tangga sederhana, punya kakak perempuan bernama Nelly.',
  transitionMemory: 'dulu aku kerja di Jakarta, sekarang hidupku di Bandung — masih aneh nulisnya.',
});

const BAD_BIO_JSON = JSON.stringify({
  bio: 'Halo! Aku orang baru di kota ini dan siap memulai petualangan baru!',  // jangkar identitas hilang
  transitionMemory: 'transition dari JSON buruk',
});

const fakeClient = {
  chat: async (msgs) => {
    const sys = msgs[0].content;
    if (sys.includes('MESIN EVOLUSI MINAT')) return { content: DRIFT_JSON };
    if (sys.includes('MESIN REVISI TARGET HIDUP')) return { content: GOALS_JSON };
    if (sys.includes('MESIN PENULIS ULANG BIO')) return { content: BIO_JSON };
    return { content: '{}' };
  },
};

const drama = new DramaService(db, null, fakeClient);
const persona = { selfProfile: personaDoc.selfProfile };
const proto = Object.getPrototypeOf(drama);

(async () => {
  // bukti memori 90 hari terakhir: baking berulang (1,2,3), bukti lain (4..6)
  const mem = (content, daysAgo = 5) => ({
    userId: 'u1', content, category: 'preference', importance: 0.6,
    createdAt: new Date(Date.now() - daysAgo * 86400_000), updatedAt: new Date(),
  });
  memories.push(
    mem('Nisa beli mixer baru untuk latihan baking'),
    mem('Nisa bikin brownies buat bawa ke kantor'),
    mem('Nisa nonton tutorial pastry hampir tiap malam'),
    mem('Nisa nonton film dokumenter'),
    mem('Nisa les bahasa Inggris intens'),
    mem('Nisa telpon mama lama')
  );

  console.log('== MESIN 1: Interest Drift ==');
  const ev = await drama.checkInterestDrift('u1', persona);
  t('event drift lahir', !!ev, true);
  t('judul dari LLM', ev.title, 'Aku bikin brownies gagal tapi seneng');
  t('source drift', ev.source, 'drift');
  t('kategori sosial', ev.category, 'sosial');
  t('intensity mild', ev.intensity, 'mild');
  t('minat baru masuk (baking)', personaDoc.selfProfile.interests.includes('latihan baking'), true);
  t('duplikat drum ditolak (tidak dobel)', personaDoc.selfProfile.interests.filter((x) => x === 'drum').length, 1);
  t('bukti <3 ditolak (fotografi tidak masuk)', personaDoc.selfProfile.interests.includes('fotografi analog'), false);
  t('minat meredup pindah ke pastInterests', personaDoc.selfProfile.pastInterests.includes('nonton drama korea'), true);
  t('meredup ≠ dihapus dari dunia', !personaDoc.selfProfile.interests.includes('nonton drama korea'), true);
  t('memori drift lahir (kategori self)', memories.some((m) => m.category === 'self' && /baking/.test(m.content)), true);
  t('memori drift punya sumber drift', memories.some((m) => m.metadata?.source === 'drift'), true);
  const driftMeta = metaDocs.find((d) => String(d._id).includes('interestdrift'));
  t('cooldown meta tercatat', !!driftMeta && !!driftMeta.value.at, true);

  // cooldown 30 hari → diam
  const ev2 = await drama.checkInterestDrift('u1', persona);
  t('cooldown: drift kedua ditahan 30 hari', ev2, null);

  // memori terlalu sedikit → diam (user tanpa bukti cukup)
  const ev3 = await drama.checkInterestDrift('u9', { selfProfile: { interests: ['musik'] } });
  t('bukti <6 memori → tidak drift', ev3, null);

  // tanpa LLM → tidak drift
  const dramaNoLLM = new DramaService(db, null, undefined);
  const ev4 = await dramaNoLLM.checkInterestDrift('u1', persona);
  t('tanpa client → tidak drift', ev4, null);

  console.log('\n== MESIN 2: Goal Revision di finale bab ==');
  // reset meta cooldown tidak perlu — reviseGoals tidak pakai meta
  const milestone = {
    id: 'ch-bab-1',
    title: 'Bab baru: panggung drum kehidupan',
    date: '2026-12-08',
    kind: 'chapter',
    description: 'Open mic sukses — sekarang waktunya level berikutnya.',
  };
  await proto.reviseGoals.call(drama, 'u1', personaDoc, milestone);
  t('target tercapai keluar dari daftar aktif', !personaDoc.selfProfile.longTermGoals.includes('Ikut open mic drum tahun ini'), true);
  t('target belum tercapai tetap aktif', personaDoc.selfProfile.longTermGoals.includes('Naik jabatan jadi senior mobile dev'), true);
  t('target baru masuk', personaDoc.selfProfile.longTermGoals.includes('Bikin band sendiri tahun depan'), true);
  const achieved = personaDoc.selfProfile.achievedGoals[0];
  t('riwayat pencapaian tercatat (goal+at+note)', !!achieved && achieved.goal === 'Ikut open mic drum tahun ini' && !!achieved.at && /tampil/.test(achieved.note), true);
  t('target palsu ditolak', personaDoc.selfProfile.achievedGoals.length, 1);
  t('memori pencapaian lahir', memories.some((m) => m.category === 'goal' && /capai target/.test(m.content)), true);
  t('memori pencapaian tautan milestone', memories.some((m) => m.metadata?.milestone === 'ch-bab-1'), true);

  console.log('\n== MESIN 3: Bio Rewrite di ending besar ==');
  const originalBio = personaDoc.selfProfile.bio;
  await proto.rewriteBioForEnding.call(drama, 'u1', 'pindah-bandung', 'Aku lolos posisi mobile dev di Bandung — mulai bulan depan pindah.', persona);
  t('bio ditulis ulang', personaDoc.selfProfile.bio !== originalBio, true);
  t('jangkar identitas tetap (Namaku Nisa)', /^Namaku Nisa/.test(personaDoc.selfProfile.bio), true);
  t('baris situasi berubah (Bandung)', /Bandung/.test(personaDoc.selfProfile.bio), true);
  t('baris identitas tetap (kakak Nelly)', /Nelly/.test(personaDoc.selfProfile.bio), true);
  t('memori transisi lahir (LLM version)', memories.some((m) => m.metadata?.ending === 'pindah-bandung' && /Bandung/.test(m.content)), true);
  t('memori transisi importance tinggi', memories.some((m) => m.metadata?.ending === 'pindah-bandung' && m.importance === 0.9), true);

  // bio LLM rusak (identitas hilang) → bio TIDAK ditimpa, memori fallback tetap lahir
  const bioBefore = personaDoc.selfProfile.bio;
  const dramaBadBio = new DramaService(db, null, {
    chat: async (msgs) =>
      msgs[0].content.includes('PENULIS ULANG BIO') ? { content: BAD_BIO_JSON } : { content: '{}' },
  });
  await proto.rewriteBioForEnding.call(
    dramaBadBio, 'u1', 'resign-freelance', 'Kontrak gak diperpanjang — aku jadi freelance.', persona
  );
  t('bio rusak ditolak (tidak ditimpa)', personaDoc.selfProfile.bio, bioBefore);
  t('memori transisi fallback tetap lahir', memories.some((m) => m.metadata?.ending === 'resign-freelance' && /freelance/.test(m.content)), true);

  // tanpa LLM → fallback murni: bio aman, memori tetap
  await proto.rewriteBioForEnding.call(
    dramaNoLLM, 'u1', 'diperpanjang', 'Kontrak diperpanjang 1 tahun.', persona
  );
  t('tanpa client: bio tidak disentuh', personaDoc.selfProfile.bio, bioBefore);
  t('tanpa client: memori transisi tetap lahir', memories.some((m) => m.metadata?.ending === 'diperpanjang'), true);

  // ending non-struktural → tidak ada apa-apa
  const memCount = memories.length;
  await proto.rewriteBioForEnding.call(drama, 'u1', 'ending-lain', 'Bukan ending struktural.', persona);
  t('ending non-struktural diabaikan', memories.length, memCount);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
