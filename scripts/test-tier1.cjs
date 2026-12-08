/**
 * Test TIER 1: follow-up lintas-hari, peristiwa hidup user (dua arah),
 * branching arc les, ending kontrak rahasia, musiman (Ramadan/Lebaran/
 * anniversary), arc teman (Fia), drama budget, benang merah pagi.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const { DramaService } = require(path.join(ROOT, 'dist/server/domain/drama/service.js'));
const { ProactiveService } = require(path.join(ROOT, 'dist/server/domain/proactive/service.js'));

let pass = 0, fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`); }
}

const env = require(path.join(ROOT, 'dist/server/config/env.js')).env;
env.timezone = 'Asia/Jakarta';
env.dramaWeeklyBudget = 6;
env.dramaCategoryCooldownDays = 10;

// ---- mock db ----
const lifeEvents = [];
const proactiveDocs = [];
const memories = [];
const metaDocs = [];
const agendas = [];
const moods = [];
let idCounter = 0;
function oid() { return String(++idCounter).padStart(24, '0'); }

function matches(q) {
  return (d) => {
    for (const [k, v] of Object.entries(q || {})) {
      const cur = k.includes('.')
        ? k.split('.').reduce((o, part) => (o == null ? undefined : o[part]), d)
        : d[k];
      if (k === '_id') {
        if (v && typeof v === 'object' && v.$in) {
          if (!v.$in.some((x) => String(x) === String(d._id))) return false;
          continue;
        }
        if (String(d._id) !== String(v)) return false;
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const val = cur;
        if (v.$regex && !v.$regex.test(String(val))) return false;
        if (v.$gte && !(new Date(val) >= new Date(v.$gte) || val >= v.$gte)) return false;
        if (v.$lt && !(new Date(val) < new Date(v.$lt) || val < v.$lt)) return false;
        if (v.$lte && !(new Date(val) <= new Date(v.$lte) || val <= v.$lte)) return false;
        if (v.$in && !v.$in.includes(val)) return false;
      } else if (cur !== v) return false;
    }
    return true;
  };
}
function chainable(docs) {
  const api = { sort: () => api, limit: () => api, toArray: async () => docs };
  return api;
}

const moodCalls = [];
const moodMock = {
  applyLifeEvent: async (uid, title, effect, intensity) => {
    moodCalls.push({ uid, title, effect, intensity });
    return { current: { valence: 0, energy: 0.5 } };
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
      if (doc) { Object.assign(doc, upd.$set || {}); if (upd.$push?.texts) doc.texts.push(upd.$push.texts); }
      return { modifiedCount: 1 };
    },
    updateMany: async (q, upd) => {
      const docs = lifeEvents.filter((d) => matches(q)(d));
      for (const doc of docs) Object.assign(doc, upd.$set || {});
      return { modifiedCount: docs.length };
    },
  },
  proactive: {
    find: (q) => chainable(proactiveDocs.filter(matches(q))),
    findOne: async (q) => {
      const docs = proactiveDocs.filter(matches(q));
      return docs.length ? docs[0] : null;
    },
    countDocuments: async (q) => proactiveDocs.filter(matches(q)).length,
    insertOne: async (doc) => { doc._id = oid(); proactiveDocs.push(doc); return { insertedId: doc._id }; },
    updateMany: async () => ({ modifiedCount: 0 }),
    updateOne: async (q, upd) => {
      const doc = proactiveDocs.find((d) => matches(q)(d));
      if (doc) Object.assign(doc, upd.$set || {});
      return { modifiedCount: 1 };
    },
  },
  memories: {
    find: (q) => chainable(memories.filter(matches(q))),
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
  agendas: { findOne: async (q) => agendas.filter(matches(q))[0] || null },
  moods: { find: (q) => chainable(moods.filter(matches(q))) },
  schedules: { countDocuments: async () => 0, find: (q) => chainable([]) },
};

const drama = new DramaService(db, moodMock);
const persona = {
  selfProfile: {
    friends: [
      { name: 'Nabila', nickname: 'Bila', birthday: '03-18', relationship: 'dekat' },
      { name: 'Fia', nickname: 'Mba Fia', birthday: '01-26', relationship: 'cekcok' },
    ],
    milestones: [
      { id: 'kontrak-kerja-2027', title: 'Kontrak kerja di kantor berakhir', date: '2027-11-30', kind: 'deadline', description: 'Kontrak berakhir Nov 2027.' },
    ],
    anniversaries: [
      { id: 'konser-oor', date: '07-19', title: 'Konser ONE OK ROCK bareng kamu', withUser: true },
    ],
  },
};

(async () => {
  // ===== 1. Follow-up lintas-hari (parseWhenHint) =====
  console.log('== follow-up lintas-hari ==');
  const protoSvc = Object.create(ProactiveService.prototype);
  const parse = (when) => protoSvc.parseWhenHint.call(protoSvc, when).then?.call?.(protoSvc.parseWhenHint.call(protoSvc, when));
  // parseWhenHint private async → panggil via call
  // Hitung selisih hari dari MIDNIGHT hari ini (bukan Date.now()) supaya
  // deterministik — "lusa" selalu = 2, mal atau pagi dijalankan.
  const todayMid = new Date();
  todayMid.setHours(0, 0, 0, 0);
  const daysBetween = (d) => {
    const dm = new Date(d);
    dm.setHours(0, 0, 0, 0);
    return Math.round((dm.getTime() - todayMid.getTime()) / 86400_000);
  };
  const pLusa = await Object.getPrototypeOf(protoSvc).parseWhenHint.call(protoSvc, 'lusa');
  t('lusa = +2 hari', daysBetween(pLusa), 2);
  const pHari = await Object.getPrototypeOf(protoSvc).parseWhenHint.call(protoSvc, '3 hari lagi');
  t('"3 hari lagi" = +3 hari', daysBetween(pHari), 3);
  const pMinggu = await Object.getPrototypeOf(protoSvc).parseWhenHint.call(protoSvc, 'minggu depan');
  t('minggu depan = +7 hari', daysBetween(pMinggu), 7);
  const pJumat = await Object.getPrototypeOf(protoSvc).parseWhenHint.call(protoSvc, 'jumat');
  t('jumat = hari jumat terdekat', pJumat.getDay(), 5);
  t('jumat terdekat maks 7 hari', (pJumat.getTime() - Date.now()) / 86400_000 <= 7.5, true);
  const pISO = await Object.getPrototypeOf(protoSvc).parseWhenHint.call(protoSvc, '2027-01-05');
  t('ISO date diurai (2027-01-05)', pISO.getFullYear(), 2027);
  t('bulan ISO benar', pISO.getMonth(), 0);

  // ===== 2. Peristiwa hidup USER (dua arah) =====
  console.log('\n== peristiwa hidup user (dua arah) ==');
  const userEv = await drama.create('u1', {
    title: 'Interview kerja di Tokopedia',
    description: 'Dia bilang besok jam 10 interview — katanya udah latihan cerita pengalaman.',
    category: 'kerja',
    intensity: 'medium',
    source: 'agent',
    subject: 'user',
    expiresInDays: 14,
  });
  t('event user tercatat dengan subject', userEv.subject, 'user');
  // triggerAt lalu → checkUserEvents menanyakan
  await drama.deferUserEvent(String(userEv._id), -2 * 3600_000);
  const asked = await drama.checkUserEvents('u1');
  t('kejadian user layak ditanyakan', asked, 1);
  const askMsg = proactiveDocs.find((p) => p.type === 'user_event_check');
  t('pesan proaktif penanya terjadwal', !!askMsg && askMsg.payload.topic.includes('Interview'), true);
  t('status tetap pending — belum terkirim ke user', lifeEvents.find((e) => e._id === userEv._id).status, 'pending');
  const again = await drama.checkUserEvents('u1');
  t('idempotent — tidak dobel tanya', again, 0);
  // Pertanyaan terkirim (teksnya menyebut judul) → baru "diceritakan"
  const marked = await drama.markDiscussedIfReferenced(
    'u1',
    'sayangg gimana hasil interview kerja di tokopedianya?'
  );
  t('terkirim & menyebut judul → active', marked >= 1 && lifeEvents.find((e) => e._id === userEv._id).status, 'active');

  const ctx = await drama.activeContext('u1');
  t('activeContext memuat bagian KEJADIAN HIDUP DIA', ctx.includes('KEJADIAN HIDUP DIA'), true);
  t('disebut judul interview', ctx.includes('Interview'), true);

  // ===== 3. Branching arc les =====
  console.log('\n== branching arc les ==');
  const finalEv = await drama.create('u1', {
    title: 'Evaluasi akhir program les', category: 'les', intensity: 'major',
    source: 'arc', dedupKey: 'les-arc-24', expiresInDays: 5,
  });
  await drama.resolve(String(finalEv._id), 'belum lulus, harus ngulang beberapa modul', 'sendiri');
  const setback = lifeEvents.find((e) => e.dedupKey === 'les-setback');
  t('branch NEGATIF → arc minder lahir', !!setback && setback.title.includes('minder'), true);
  t('arc minder berumur 14 hari', Math.round((setback.expiresAt - setback.createdAt) / 86400_000), 14);

  const finalEv2 = await drama.create('u1', {
    title: 'Evaluasi akhir program les', category: 'les', intensity: 'major',
    source: 'arc', dedupKey: 'les-arc-24', expiresInDays: 5,
    metadata: { retry: true },
  });
  await drama.resolve(String(finalEv2._id), 'alhamdulillah lulus, lanjut kelas advance', 'sendiri');
  const advance = lifeEvents.find((e) => e.dedupKey === 'les-advance');
  t('branch POSITIF → mikirin kelas advance', !!advance && advance.title.includes('Lulus'), true);

  // ===== 4. Ending kontrak rahasia =====
  console.log('\n== ending kontrak ditulis perjalanan (sinyal → finale) ==');
  const refl = await drama.checkMilestones('u1', persona);
  t('refleksi lahir dengan hint ending', refl.description.includes('perasaan') || refl.description.includes('lirik') || refl.description.includes('kayaknya') || refl.description.includes('firasa'), true);
  t('ending TIDAK dikunci di awal (meta kosong)', metaDocs.find((m) => String(m._id).includes('kontrak-kerja-2027')), undefined);
  const refl2 = await drama.checkMilestones('u1', persona);
  t('cadence tetap menahan refleksi kedua', refl2, null);
  // finale: tanggal lewat
  const past = { selfProfile: { milestones: [{ id: 'kontrak-kerja-2027', title: 'Kontrak kerja di kantor berakhir', date: '2026-12-01', kind: 'deadline', description: 'x' }] } };
  const finale = await drama.checkMilestones('u1', past);
  t('finale lahir saat hari-H lewat', !!finale && finale.title.startsWith('Harinya:'), true);
  // u1 di titik ini: dua arc les diselesaikan 'sendiri' → jarang ditemani
  t('jarang ditemani → PINDAH-BANDUNG', finale.description.includes('Bandung'), true);
  t('ekror finale jujur soal pendampingan', finale.description.includes('kupendam sendiri'), true);
  t('sinyal pendampingan tercatat di metadata', finale.metadata.support, 0);
  const metaSaved = metaDocs.find((m) => String(m._id).includes('kontrak-kerja-2027'));
  t('meta terisi hanya saat finale diputus', metaSaved?.value?.id, 'pindah-bandung');
  const finale2 = await drama.checkMilestones('u1', past);
  t('finale idempotent', finale2, null);

  // Skenario B: ditemani baik + suasana positif → DIPERPANJANG
  for (let i = 0; i < 3; i++) {
    lifeEvents.push({
      _id: oid(), userId: 'u2', title: `cerita${i}`, category: 'sosial', intensity: 'mild',
      status: 'resolved', subject: 'nisa', source: 'generator', resolution: { kind: 'cerita_sama_user' },
      triggerAt: new Date(), expiresAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
    });
  }
  moods.push({ userId: 'u2', date: '2026-12-08', current: { valence: 0.35, energy: 0.6 } });
  const finaleB = await drama.checkMilestones('u2', past);
  t('ditemani + positif → DIPERPANJANG', finaleB.description.includes('diperpanjang 1 tahun'), true);
  t('ekror: kita yang nulis bareng', finaleB.description.includes('kita yang nulis bareng'), true);

  // Skenario C: ditemani baik + masa berat → RESIGN-FREELANCE
  for (let i = 0; i < 3; i++) {
    lifeEvents.push({
      _id: oid(), userId: 'u3', title: `cerita${i}`, category: 'kerja', intensity: 'mild',
      status: 'resolved', subject: 'nisa', source: 'generator', resolution: { kind: 'cerita_sama_user' },
      triggerAt: new Date(), expiresAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
    });
  }
  moods.push({ userId: 'u3', date: '2026-12-08', current: { valence: -0.25, energy: 0.4 } });
  const finaleC = await drama.checkMilestones('u3', past);
  t('ditemani + berat → RESIGN-FREELANCE', finaleC.description.includes('freelance'), true);

  // Skenario D: hint refleksi mengikuti sinyal terkini (bukan dikunci)
  lifeEvents.push({
    _id: oid(), userId: 'u4', title: 'cerita', category: 'sosial', intensity: 'mild',
    status: 'resolved', subject: 'nisa', source: 'generator', resolution: { kind: 'cerita_sama_user' },
    triggerAt: new Date(), expiresAt: new Date(), createdAt: new Date(), updatedAt: new Date(),
  });
  moods.push({ userId: 'u4', date: '2026-12-08', current: { valence: 0.3, energy: 0.6 } });
  const refl4 = await drama.checkMilestones('u4', persona);
  t('hint bergeser ke arah diperpanjang (apresiasi)', refl4.description.includes('apresiasi'), true);

  // ===== 5. Musiman =====
  console.log('\n== musiman (Ramadan / Lebaran / anniversary) ==');
  const realNow = Date;
  const fake = (isoTs) => {
    global.Date = class extends realNow {
      constructor(...a) { if (!a.length) return new realNow(isoTs); return new realNow(...a); }
      static now() { return isoTs; }
    };
  };
  // H-10 Ramadan (2027-01-29) → belum; H-13 (2027-01-26) → prep event
  fake(new Date('2027-01-26T03:00:00Z').getTime());
  const prep = await drama.checkSeasonal('u1', persona, undefined);
  t('H-13 Ramadan → mikirin puasa', !!prep && prep.title.includes('puasa'), true);
  const prep2 = await drama.checkSeasonal('u1', persona, undefined);
  t('prep idempotent', prep2, null);
  // 1 Ramadan 2027
  fake(new Date('2027-02-08T03:00:00Z').getTime());
  const rStart = await drama.checkSeasonal('u1', persona, undefined);
  t('hari-1 Ramadan → puasa pertama', !!rStart && rStart.title.includes('Puasa pertama'), true);
  const sCtx = drama.seasonalContext();
  t('context musim: Ramadan hari ke-1', sCtx.includes('Ramadan hari ke-1'), true);
  t('larangan makan siang di context', /jangan cerita makan/.test(sCtx), true);
  // Jumat dalam Ramadan → agenda buka bersama
  fake(new Date('2027-02-12T03:00:00Z').getTime()); // jumat
  const agendaSvc = { create: async (input) => { agendas.push({ ...input, _id: oid() }); return { ...input, _id: 'x' }; } };
  await drama.checkSeasonal('u1', persona, agendaSvc);
  t('jumat Ramadan → agenda buka bersama', agendas.some((a) => a.title.includes('Buka bersama')), true);
  const agendaCount = agendas.filter((a) => a.title.includes('Buka bersama')).length;
  await drama.checkSeasonal('u1', persona, agendaSvc);
  t('buka bersama idempotent per tanggal', agendas.filter((a) => a.title.includes('Buka bersama')).length, agendaCount);
  // Lebaran H-10 → tiket
  fake(new Date('2027-02-28T03:00:00Z').getTime());
  const tiket = await drama.checkSeasonal('u1', persona, undefined);
  t('menjelang Lebaran → mikirin tiket kereta', !!tiket && tiket.title.includes('Tiket'), true);
  // anniversary 07-19 ±3 → kenang
  fake(new Date('2027-07-18T03:00:00Z').getTime());
  const anniv = await drama.checkSeasonal('u1', persona, undefined);
  t('anniversary OOR dikenang', !!anniv && anniv.title.includes('Konser'), true);
  t('deskripsi anniversary menyebut lagu', /lagu/.test(anniv.description), true);
  // di luar jendela musiman → null
  fake(new Date('2027-08-10T03:00:00Z').getTime());
  t('agustus: tidak ada acara musiman', await drama.checkSeasonal('u1', persona, undefined), null);
  t('context musim kosong', drama.seasonalContext(), '');
  global.Date = realNow;

  // ===== 6. Arc teman (Fia) =====
  console.log('\n== arc teman (Fia) ==');
  const b1 = await drama.checkFriendArcs('u1', persona);
  t('beat-1 Fia lahir (curhat)', !!b1 && b1.title.includes('Fia curhat'), true);
  const b1again = await drama.checkFriendArcs('u1', persona);
  t('beat-1 tidak dobel', b1again, null);
  // beat-1 belum resolved → beat-2 tidak muncul
  const none = await drama.checkFriendArcs('u1', persona);
  t('beat-2 menunggu beat-1 selesai', none, null);
  // resolve beat-1 + 8 hari → beat-2
  await drama.resolve(String(b1._id), 'ia cerita, lewat', 'cerita_sama_user');
  const b1doc = lifeEvents.find((e) => e._id === b1._id);
  b1doc.updatedAt = new Date(Date.now() - 8 * 86400_000);
  const b2 = await drama.checkFriendArcs('u1', persona);
  t('beat-2 lahir setelah beat-1 resolved ≥7 hari', !!b2 && b2.title.includes('pendapat'), true);
  // < 7 hari → belum
  const b2doc = lifeEvents.find((e) => e._id === b2._id);
  await drama.resolve(String(b2._id), 'ok', 'cerita_sama_user');
  b2doc.updatedAt = new Date(Date.now() - 3 * 86400_000);
  const notYet = await drama.checkFriendArcs('u1', persona);
  t('beat-3 tertahan < 7 hari', notYet, null);

  // ===== 7. Drama budget =====
  console.log('\n== drama budget ==');
  const budget = 2;
  env.dramaWeeklyBudget = budget;
  // isi friksi generator minggu ini sampai kuota
  lifeEvents.push({
    _id: oid(), userId: 'u9', title: 'f1', category: 'kerja', intensity: 'mild',
    triggerAt: new Date(Date.now() - 2*86400_000), expiresAt: new Date(Date.now() + 86400_000), status: 'pending',
    source: 'generator', subject: 'nisa', createdAt: new Date(Date.now() - 2*86400_000), updatedAt: new Date(),
  });
  lifeEvents.push({
    _id: oid(), userId: 'u9', title: 'f2', category: 'sosial', intensity: 'mild',
    triggerAt: new Date(), expiresAt: new Date(Date.now() + 86400_000), status: 'resolved',
    resolution: {}, source: 'generator', subject: 'nisa',
    createdAt: new Date(Date.now() - 86400_000), updatedAt: new Date(),
  });
  const origRandom = Math.random;
  Math.random = () => 0.01;
  const budgeted = await drama.dailyRoll('u9', persona, { activities: [{ title: 'kerja', startAt: new Date(), endAt: new Date() }] });
  t('kuota mingguan penuh → roll ditolak', budgeted, null);
  env.dramaWeeklyBudget = 6;
  const rolled = await drama.dailyRoll('u9', persona, { activities: [] });
  Math.random = origRandom;
  t('kuota longgar → roll jalan (kategori di luar cooldown)', !!rolled, true);
  t('kategori bukan yang cooldown', !['kerja', 'sosial'].includes(rolled.category), true);

  // ===== 8. Benang merah pagi (openLoopContext) =====
  console.log('\n== benang merah pagi ==');
  proactiveDocs.push({
    _id: oid(), userId: 'u1', type: 'user_request', status: 'pending',
    dueAt: new Date(), payload: { topic: 'kabarin pas udah sampai rumah' }, createdAt: new Date(),
  });
  memories.push({
    _id: oid(), userId: 'u1', category: 'user', content: 'Zam besok mau interview di Tokopedia jam 10',
    createdAt: new Date(Date.now() - 12 * 3600_000), importance: 0.7,
  });
  const loops = await drama.openLoopContext('u1');
  t('benang merah memuat followup terjadwal', loops.includes('sampai rumah'), true);
  t('benang merah memuat memori kemarin ber-intent', loops.includes('Tokopedia'), true);
  t('benang merah memuat kejadian user aktif', loops.includes('Interview'), true);
  t(' instruksi: pilih satu natural', /pilih SATU/.test(loops), true);

  // ===== 9. friendContext =====
  console.log('\n== friendContext ==');
  const fctx = await drama.friendContext('u1', persona);
  t('memuat relasi teman', fctx.includes('Bila (dekat)') && fctx.includes('Fia (cekcok)'), true);
  t('menyebut Fia drama pacar', /Fia lagi drama/.test(fctx), true);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
