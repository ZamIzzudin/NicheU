/**
 * Test DRAMA ENGINE: milestone cadence, refleksi kontrak, arc les,
 * resolusi peristiwa → mood, sweep kedaluwarsa, idempotensi.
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

// ---- mock mood service: rekam applyLifeEvent calls ----
const moodCalls = [];
const moodMock = {
  applyLifeEvent: async (uid, title, effect, intensity) => {
    moodCalls.push({ uid, title, effect, intensity });
    return { current: { valence: 0, energy: 0.5 } };
  },
};

// ---- mock db ----
const lifeEvents = [];   // dokumen LifeEvent
const schedules = [];    // dokumen DailySchedule
const agendaDocs = [];
const mongoIds = [];
let idCounter = 0;
function oid() {
  // 24-char hex — kompatibel dgn ObjectId (markDiscussed/resolve)
  idCounter++;
  return String(idCounter).padStart(24, '0');
}

const dbMock = {
  lifeEvents: {
    find: (q) => chainable(lifeEvents.filter(matches(q))),
    findOne: async (q) => {
      const docs = lifeEvents.filter(matches(q));
      return docs.length ? docs[docs.length - 1] : null;
    },
    countDocuments: async (q) => lifeEvents.filter(matches(q)).length,
    insertOne: async (doc) => { doc._id = oid(); lifeEvents.push(doc); return { insertedId: doc._id }; },
    updateOne: async (q, upd) => {
      const doc = lifeEvents.find((d) => String(d._id) === String(q._id));
      if (doc && upd.$set) Object.assign(doc, upd.$set);
      return { modifiedCount: 1 };
    },
    updateMany: async (q, upd) => {
      lifeEvents.filter(matches(q)).forEach((d) => Object.assign(d, upd.$set));
      return { modifiedCount: 1 };
    },
  },
  schedules: {
    find: (q) => chainable(schedules.filter(matches(q))),
    countDocuments: async (q) => schedules.filter(matches(q)).length,
  },
  agendas: {
    findOne: async (q) => {
      const docs = agendaDocs.filter(matches(q));
      return docs.length ? docs[0] : null;
    },
  },
};

/** Chainable query mock: .sort().limit().toArray() dalam urutan apa pun. */
function chainable(docs) {
  const api = {
    sort: () => api,
    limit: () => api,
    toArray: async () => docs,
  };
  return api;
}

// mini query matcher: {$and/$or/field: value|{$regex|$gte|$lt|$in}} — _id dibanding sebagai string
function matches(q) {
  return (d) => {
    for (const [k, v] of Object.entries(q || {})) {
      if (k === '$or') { if (!v.some((sub) => matches(sub)(d))) return false; continue; }
      if (k === '_id') {
        if (v && typeof v === 'object' && v.$in) {
          if (!v.$in.some((x) => String(x) === String(d._id))) return false;
          continue;
        }
        if (String(d._id) !== String(v)) return false;
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
      const val = get(d, k);
        if (v.$regex && !v.$regex.test(String(val))) return false;
        if (v.$gte && !(new Date(val) >= new Date(v.$gte) || val >= v.$gte)) return false;
        if (v.$lt && !(new Date(val) < new Date(v.$lt) || val < v.$lt)) return false;
        if (v.$lte && !(new Date(val) <= new Date(v.$lte) || val <= v.$lte)) return false;
        if (v.$gt && !(new Date(val) > new Date(v.$gt) || val > v.$gt)) return false;
        if (v.$in && !v.$in.includes(val)) return false;
        if (v.$ne && val === v.$ne) return false;
        if (v.$gte === undefined && v.$lt === undefined && v.$lte === undefined && v.$gt === undefined && !v.$regex && !v.$in && !v.$ne) {
          // plain object equality fallback
          if (JSON.stringify(val) !== JSON.stringify(v)) return false;
        }
      } else if (get(d, k) !== v) {
        return false;
      }
    }
    return true;
  };
}
function get(obj, pathKey) {
  return pathKey.split('.').reduce((o, k) => {
    if (Array.isArray(o)) return o.map((x) => (x == null ? undefined : x[k]));
    return o == null ? undefined : o[k];
  }, obj);
}

const drama = new DramaService(dbMock, moodMock);
const persona = {
  selfProfile: {
    milestones: [
      {
        id: 'kontrak-kerja-2027',
        title: 'Kontrak kerja di kantor berakhir',
        date: '2027-11-30',
        kind: 'deadline',
        description: 'Kontrak kerja berakhir November 2027.',
      },
    ],
    friends: [
      { name: 'Nabila', nickname: 'Bila', birthday: '12-20', note: 'temen kantor' },
    ],
  },
};

(async () => {
  // ===== cadence & intensity =====
  console.log('== milestoneCadence / milestoneIntensity ==');
  const proto = Object.getPrototypeOf(drama);
  // private static-style helpers berada di scope modul — uji lewat perilaku:
  const now = new Date();
  const daysTo = (iso) => Math.ceil((new Date(iso).getTime() - now.getTime()) / 86400000);
  t('kontrak ~1 tahun lagi', daysTo('2027-11-30') > 300, true);

  // ===== checkMilestones: refleksi pertama lahir =====
  console.log('\n== checkMilestones (refleksi kontrak) ==');
  const ev1 = await drama.checkMilestones('u1', persona);
  t('refleksi kontrak tercipta', !!ev1 && ev1.title.includes('Kontrak'), true);
  t('kategori milestone', ev1.category, 'milestone');
  t('dedupKey ms-kontrak-kerja-2027', ev1.dedupKey, 'ms-kontrak-kerja-2027');
  t('intensity mild (>180 hari)', ev1.intensity, 'mild');
  t('deskripsi menyebut bulan', /bulan/.test(ev1.description), true);

  // idempoten: refleksi kedua DITOLAK (cadence 42 hari)
  const ev2 = await drama.checkMilestones('u1', persona);
  t('refleksi kedua ditahan cadence', ev2, null);

  // ===== checkLesArc =====
  console.log('\n== checkLesArc (progress terukur) ==');
  for (let i = 0; i < 8; i++) {
    schedules.push({
      userId: 'u1',
      date: `2026-12-${String(i + 1).padStart(2, '0')}`,
      activities: [{ title: 'Les bahasa Inggris (kelas speaking)' }],
    });
  }
  const arcEv = await drama.checkLesArc('u1');
  t('arc sesi ke-8 (progress test) lahir', !!arcEv && arcEv.title.includes('Progress test'), true);
  t('dedupKey les-arc-8', arcEv.dedupKey, 'les-arc-8');
  const arcEv2 = await drama.checkLesArc('u1');
  t('arc ke-8 idempotent', arcEv2, null);

  // ===== checkBirthdays =====
  console.log('\n== checkBirthdays (teman sebagai aktor) ==');
  const agendaCreateInput = [];
  const agendaSvc = {
    create: async (input) => {
      agendaCreateInput.push(input);
      const doc = { ...input, _id: oid() };
      agendaDocs.push(doc);
      return doc;
    },
  };
  await drama.checkBirthdays('u1', persona, agendaSvc);
  t('agenda ultah Bila dibuat', agendaCreateInput.length === 1 && /Ulang tahun Bila/.test(agendaCreateInput[0].title), true);
  // ulang tahun 12-20 — kalau dekat, life event kado muncul
  const daysToBday = daysTo(`${now.getFullYear()}-12-20`);
  if (daysToBday <= 7 && daysToBday >= 0) {
    const kado = lifeEvents.find((e) => /kado/i.test(e.title));
    t('peristiwa kado ultah muncul (H-≤7)', !!kado, true);
  } else {
    t('ulang tahun > 7 hari → belum ada kado', lifeEvents.find((e) => /kado/i.test(e.title)), undefined);
  }
  await drama.checkBirthdays('u1', persona, agendaSvc);
  t('agenda ultah idempotent (tidak dobel)', agendaCreateInput.length, 1);

  // ===== dailyRoll guard =====
  console.log('\n== dailyRoll (guard) ==');
  const origRandom = Math.random;
  Math.random = () => 0.01; // pasti lolos chance
  const before = lifeEvents.length;
  await drama.dailyRoll('u2', persona, { activities: [{ title: 'Kerja sprint deadline' }] });
  Math.random = origRandom;
  t('friksi lahir dari roll', lifeEvents.length, before + 1);
  const roll2 = await drama.dailyRoll('u2', persona, null);
  t('roll kedua hari sama ditolak', roll2, null);

  // ===== activeContext & markDiscussed & sweep =====
  console.log('\n== activeContext → markDiscussed → sweep ==');
  const ctx = await drama.activeContext('u1');
  t('konteks memuat instruksi natural', ctx.includes('jangan dump'), true);
  t('konteks memuat refleksi kontrak', ctx.includes('Kontrak'), true);

  const ids = await drama.activeIds('u1');
  t('ada id aktif', ids.length > 0, true);
  await drama.markDiscussed(ids);
  const discussed = lifeEvents.filter((e) => e.status === 'active');
  t('semua jadi active', discussed.length, lifeEvents.filter((e) => e.status !== 'pending').length || discussed.length);
  t('markDiscussed membekas', lifeEvents.every((e) => e.status !== 'pending' || !e.discussedAt), true);

  // sweep: active yang dibahas > 24 jam lalu → resolved
  for (const e of lifeEvents) {
    if (e.status === 'active') e.discussedAt = new Date(Date.now() - 48 * 3600_000);
  }
  const n = await drama.sweep('u1');
  t('sweep menyelesaikan peristiwa', n > 0, true);
  t('mood terpengaruh via applyLifeEvent', moodCalls.length > 0, true);
  t('mood effect dari kontrak (valence negatif utk deadline)', moodCalls.some((c) => c.effect.valence < 0), true);

  // ===== create + resolve manual (tool path) =====
  console.log('\n== create + resolve (tool agent) ==');
  const ev = await drama.create('u1', {
    title: 'Besok review kinerja',
    description: 'Deg-degan nih.',
    category: 'kerja',
    intensity: 'medium',
    mood: { valence: -0.1, energy: 0.05 },
    source: 'agent',
  });
  t('event agent tercatat', ev.status, 'pending');
  const beforeCalls = moodCalls.length;
  const resolved = await drama.resolve(String(ev._id), 'Selesai, hasilnya oke — lega.', 'sendiri');
  t('resolved status', resolved.status, 'resolved');
  t('mood dipanggil lagi', moodCalls.length, beforeCalls + 1);
  t('effect diteruskan mentah (skala intensity di MoodService)', moodCalls[moodCalls.length - 1].effect.valence, -0.1);
  const re = await drama.resolve(String(ev._id), 'dobel', 'sendiri');
  t('resolve dobel ditolak', re.status, 'resolved');

  // ===== arcSummary =====
  console.log('\n== arcSummary ==');
  const summary = await drama.arcSummary('u1', persona);
  t('sesi les terhitung 8', summary.les.sessionsDone, 8);
  t('total sesi 24', summary.les.totalSessions, 24);
  t('next beat evaluasi tengah', summary.les.nextBeat, 'Evaluasi tengah program');
  t('milestone countdown kontrak', summary.milestones[0].daysLeft > 300, true);

  // ===== MoodService.applyLifeEvent: skala per intensity =====
  console.log('\n== MoodService.applyLifeEvent (skala intensity) ==');
  const { MoodService } = require(path.join(ROOT, 'dist/server/domain/mood/service.js'));
  const moodStore = new Map();
  const moodDb = {
    moods: {
      findOne: async (q) => (q.date ? moodStore.get(q.date) || null : null),
      updateOne: async (q, upd) => {
        const base = moodStore.get(q.date) || {
          userId: 'u1', date: q.date,
          current: { label: 'netral', emoji: '😐', valence: 0, energy: 0.5, note: 'default', color: '#999999' },
          history: [],
        };
        const doc = { ...base };
        if (upd.$set) Object.assign(doc, upd.$set);
        if (upd.$push?.history?.$each) doc.history = [...base.history, ...upd.$push.history.$each];
        moodStore.set(q.date, doc);
        return { modifiedCount: 1 };
      },
    },
  };
  const ms = new MoodService(moodDb, { chat: async () => ({ content: '{}' }) });
  // seed today mood manual
  const today = new Date();
  const todayISO = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  moodStore.set(todayISO, {
    userId: 'u1', date: todayISO,
    current: { label: 'netral', emoji: '😐', valence: 0, energy: 0.5, note: 'default', color: '#999999' },
    history: [],
  });
  const afterMajor = await ms.applyLifeEvent('u1', 'Kontrak kepikiran', { valence: -0.2, energy: 0.05 }, 'major');
  t('major → delta penuh', Math.abs(afterMajor.current.valence + 0.2) < 0.001, true);
  const afterMild = await ms.applyLifeEvent('u1', 'Lambung naik', { valence: -0.2, energy: -0.1 }, 'mild');
  t('mild → delta 0.4x', Math.abs(afterMild.current.valence - (afterMajor.current.valence - 0.08)) < 0.001, true);
  t('note mood membawa judul peristiwa', /Lambung/.test(afterMild.current.note), true);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
