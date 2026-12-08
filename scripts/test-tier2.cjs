/**
 * Test MESIN BAB — cerita tanpa ujung: finale melahirkan bab berikutnya,
 * orang baru masuk hidupnya, friksi generatif, guard & idempotensi.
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
env.dramaWeeklyBudget = 6;

// ---- mock db ----
const lifeEvents = [];
const memories = [];
const metaDocs = [];
const personaDocs = [{ _id: 'p1', userId: 'u1', selfProfile: {
  friends: [{ name: 'Nabila', nickname: 'Bila', relationship: 'dekat' }],
  milestones: [{ id: 'kontrak-kerja-2027', title: 'Kontrak kerja', date: '2027-11-30', kind: 'deadline' }],
  anniversaries: [],
} }];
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
  memories: { find: (q) => chainable(memories.filter(matches(q))) },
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
    findOne: async (q) => personaDocs.find((d) => matches(q)(d)) || null,
    updateOne: async (q, upd) => {
      const doc = personaDocs.find((d) => matches(q)(d));
      if (doc && upd.$push) {
        for (const [path, val] of Object.entries(upd.$push)) {
          const arr = path.split('.').reduce((o, k) => (o ? o[k] : undefined), doc);
          if (Array.isArray(arr)) arr.push(val);
        }
      }
      return { modifiedCount: 1 };
    },
  },
  schedules: { find: (q) => chainable([]) },
  moods: { find: (q) => chainable([]) },
};

const CHAPTER_JSON = JSON.stringify({
  milestone: { id: 'Konser Drum Festival', title: 'Audisi drummer band lokal', date: '2027-03-15', kind: 'goal', description: 'Ada audisi drummer untuk band indie lokal — pengen banget coba.' },
  friend: { name: 'Rani', nickname: 'Ran', birthday: '09-12', relationship: 'dekat', origin: 'kenalan dari kelas les yang sebidang musik' },
  introEvent: { title: 'Rani ajak main musik bareng', description: 'Teman baru dari les ngajak jam session — deg-degan tapi excited.', category: 'sosial', intensity: 'medium' },
});
const CHAPTER_JSON2 = JSON.stringify({
  milestone: { id: 'Studio Drum Sendiri', title: 'Nabung beli drum elektronik', date: '2027-05-20', kind: 'goal', description: 'Mau beli drum elektronik biar bisa latihan di kos tanpa ganggu tetangga.' },
  friend: null,
  introEvent: { title: 'Ngecek harga drum elektronik', description: 'Scroll marketplace sampai larut — lihat harga e-drum mulai mikir nabung serius.', category: 'les', intensity: 'mild' },
});

// LLM client palsu — return JSON bab atau friksi sesuai konteks
let babCall = 0;
const fakeClient = {
  chat: async (msgs) => {
    const sys = msgs[0].content;
    const usr = msgs[1]?.content || '';
    if (sys.includes('MESIN BAB')) {
      babCall++;
      return { content: babCall === 1 ? CHAPTER_JSON : CHAPTER_JSON2 };
    }
    if (sys.includes('generator friksi')) {
      if (usr.includes('FAIL')) throw new Error('LLM down');
      return { content: JSON.stringify({ title: 'Laptop kantor mulai lemot parah', description: 'Build Android jadi 20 menit — sebel minta ampun, mikirin ganti SSD sendiri.', intensity: 'mild', mood: { valence: -0.08, energy: -0.03 } }) };
    }
    return { content: '{}' };
  },
};

const drama = new DramaService(db, null, fakeClient);
const dramaNoClient = new DramaService(db, null);
const persona = { selfProfile: personaDocs[0].selfProfile };

(async () => {
  console.log('== mesin bab: finale melahirkan bab berikutnya ==');
  // finale yang sudah dibahas → bab baru lahir
  const finale = await drama.create('u1', {
    title: 'Harinya: kontrak berakhir', category: 'milestone', intensity: 'major',
    source: 'milestone', dedupKey: 'ms-finale-kontrak-kerja-2027', expiresInDays: 5,
    metadata: { milestoneId: 'kontrak-kerja-2027', finale: true, ending: 'pindah-bandung' },
  });
  await drama.resolve(String(finale._id), 'dia bilang pindah ke Bandung, kita bahas lama', 'cerita_sama_user');
  const chapter = lifeEvents.find((e) => e.source === 'chapter');
  t('finale dibahas → bab baru lahir', !!chapter && chapter.title === 'Rani ajak main musik bareng', true);
  t('bab punya dedupKey dari milestone', chapter.dedupKey.startsWith('chapter-'), true);
  t('bab mencatat asal finale', chapter.metadata.fromFinale.includes('kontrak berakhir'), true);
  t('bab intensitas medium terjaga', chapter.intensity, 'medium');

  const personaDoc = personaDocs[0];
  t('milestone baru tersimpan permanen', personaDoc.selfProfile.milestones.some((m) => m.id === 'konser-drum-festival'), true);
  t('milestone kind goal → target', personaDoc.selfProfile.milestones.find((m) => m.id === 'konser-drum-festival').kind, 'target');
  const rani = personaDoc.selfProfile.friends.find((f) => f.name === 'Rani');
  t('teman baru Rani masuk dunia (permanent)', !!rani && rani.relationship === 'dekat', true);
  t('Rani lahir dari mesin bab (generated)', rani.generated, true);
  t('Rani punya origin cerita', rani.origin.includes('kelas les'), true);
  t('Rani punya birthday utk agenda tahunan', rani.birthday, '09-12');

  const metaCh = metaDocs.find((m) => String(m._id).includes('drama:chapter:last:u1'));
  t('meta bab tercatat (cooldown)', !!metaCh && metaCh.value.milestoneId === 'konser-drum-festival', true);

  console.log('\n== guard mesin bab ==');
  // finale berlalu (tidak dibahas) → tidak melahirkan bab
  const finale2 = await dramaNoClient.create('u1', {
    title: 'Harinya: les selesai', category: 'milestone', intensity: 'major',
    source: 'milestone', dedupKey: 'ms-finale-les-2027', expiresInDays: 5,
    metadata: { milestoneId: 'les-2027', finale: true },
  });
  const lifeEventsSnapshot = lifeEvents.length;
  await dramaNoClient.resolve(String(finale2._id), 'berlalu', 'berlalu');
  t('berlalu diam-diam → tidak lahir bab', lifeEvents.length, lifeEventsSnapshot);

  // cooldown 30 hari → checkNextChapter ditahan
  const cooled = await drama.checkNextChapter('u1', persona);
  t('cooldown 30 hari menahan bab rutin', cooled, null);

  // tanpa client → null
  t('tanpa LLM client → bab tak lahir', await dramaNoClient.checkNextChapter('u1', persona), null);

  console.log('\n== checkNextChapter rutin (cooldown habis, ruang terbuka) ==');
  metaCh.value.at = new Date(Date.now() - 31 * 86400_000).toISOString();
  // dua benang besar belum tamat → ditunda
  personaDoc.selfProfile.milestones.push({ id: 'les-advance-2027', title: 'Kelas advance les', date: '2027-06-01', kind: 'target' });
  const blocked = await drama.checkNextChapter('u1', persona);
  t('dua benang besar berjalan → bab ditunda', blocked, null);
  // satu tamat → ruang terbuka → lahir
  personaDoc.selfProfile.milestones = personaDoc.selfProfile.milestones.filter((m) => m.id !== 'les-advance-2027');
  const routine = await drama.checkNextChapter('u1', persona);
  t('ruang terbuka (1 benang) → bab rutin lahir', routine && routine.source === 'chapter', true);
  t('bab rutin punya dedupKey beda', routine && routine.dedupKey === 'chapter-studio-drum-sendiri', true);

  console.log('\n== friksi generatif ==');
  const lifeU2 = [];
  const db2 = {
    ...db,
    lifeEvents: {
      find: (q) => chainable(lifeU2.filter(matches(q))),
      findOne: async (q) => { const d = lifeU2.filter(matches(q)); return d.length ? d[d.length - 1] : null; },
      countDocuments: async () => 0,
      insertOne: async (doc) => { doc._id = oid(); lifeU2.push(doc); return { insertedId: doc._id }; },
      updateOne: async () => ({ modifiedCount: 1 }),
    },
  };
  const dramaGen = new DramaService(db2, null, fakeClient);
  const dramaPool = new DramaService(db2, null, fakeClient); // client FAIL via memories? pakai persona tanpa teman + keyword FAIL
  Math.random = () => 0.01; // chance lolos + cabang generatif aktif
  const evGen = await dramaGen.dailyRoll('u2', { selfProfile: { friends: [] } }, { activities: [] });
  Math.random = () => Math.random;
  t('friksi generatif lahir (judul LLM, bukan pool)', !!evGen && evGen.title === 'Laptop kantor mulai lemot parah', true);
  t('mood friksi generatif terjaga ±0.2', evGen.metadata.mood.valence >= -0.2 && evGen.metadata.mood.valence <= 0.2, true);

  // LLM gagal → fallback ke pool
  const lifeU3 = [];
  const db3 = {
    ...db2,
    lifeEvents: {
      find: (q) => chainable(lifeU3.filter(matches(q))),
      findOne: async (q) => { const d = lifeU3.filter(matches(q)); return d.length ? d[d.length - 1] : null; },
      countDocuments: async () => 0,
      insertOne: async (doc) => { doc._id = oid(); lifeU3.push(doc); return { insertedId: doc._id }; },
      updateOne: async () => ({ modifiedCount: 1 }),
    },
    memories: { find: (q) => chainable([{ content: 'FAIL LLM', userId: 'u3', createdAt: new Date() }]) },
  };
  const dramaFail = new DramaService(db3, null, fakeClient);
  Math.random = () => 0.01;
  const evPool = await dramaFail.dailyRoll('u3', { selfProfile: { friends: [] } }, { activities: [] });
  Math.random = () => Math.random;
  t('LLM gagal → friksi pool fallback tetap lahir', !!evPool && evPool.title !== 'Laptop kantor mulai lemot parah', true);

  console.log('\n== friendContext mengenal pendatang baru ==');
  const fctx = await drama.friendContext('u1', personaDoc);
  t('Rani muncul di konteks prompt', fctx.includes('Ran (dekat)'), true);
  t('origin Rani ikut terbawa', fctx.includes('kelas les'), true);

  console.log('\n== jejak di activeContext ==');
  const actx = await drama.activeContext('u1');
  t('bab baru masuk konteks chat hidupnya', actx.includes('Rani ajak main musik bareng') || actx.includes('jam session'), true);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
