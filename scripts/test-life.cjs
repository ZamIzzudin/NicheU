/**
 * Test kehidupan-Nisa: parser tanggal natural, recurrence, occurrences,
 * injectAgendaActivities (agenda menang atas LLM), konteks agenda,
 * mood dari jadwal, breathing-room topik.
 * Semua pure / mock-db — tanpa koneksi eksternal.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

const { AgendaService } = require(path.join(ROOT, 'dist/server/domain/agenda/service.js'));
const { ScheduleService } = require(path.join(ROOT, 'dist/server/domain/schedule/service.js'));
const { MoodService } = require(path.join(ROOT, 'dist/server/domain/mood/service.js'));
const { TopicService } = require(path.join(ROOT, 'dist/server/domain/topics/service.js'));

let pass = 0;
let fail = 0;
function t(name, actual, expected) {
  const ok = typeof expected === 'function' ? expected(actual) : actual === expected;
  if (ok) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name} → ${JSON.stringify(actual)} (ekspektasi ${JSON.stringify(expected)})`);
  }
}

const agenda = new AgendaService({});
const BASE = new Date(2026, 11, 8, 12, 0, 0); // Selasa 8 Des 2026

// ============ parseNaturalDate ============
console.log('\n== AgendaService.parseNaturalDate ==');
t('ISO 2026-12-25', agenda.parseNaturalDate('2026-12-25', BASE).getDate(), 25);
t('besok', agenda.parseNaturalDate('besok', BASE).getDate(), 9);
t('lusa', agenda.parseNaturalDate('lusa', BASE).getDate(), 10);
t('3 hari lagi', agenda.parseNaturalDate('3 hari lagi', BASE).getDate(), 11);
t('2 minggu lagi', agenda.parseNaturalDate('2 minggu lagi', BASE).getDate(), 22);
t('sabtu depan (Sabtu terdekat = 12)', agenda.parseNaturalDate('sabtu depan', BASE).getDate(), 12);
t('rabu depan (9 — Rabu terdekat)', agenda.parseNaturalDate('rabu depan', BASE).getDate(), 9);
t('minggu ini (13)', agenda.parseNaturalDate('minggu ini', BASE).getDate(), 13);
t('25 desember bulan+tahun sama', agenda.parseNaturalDate('25 desember', BASE).getMonth(), 11);
t('tanggal 15 bulan ini', agenda.parseNaturalDate('tanggal 15', BASE).getDate(), 15);
t('14-02-2027', agenda.parseNaturalDate('14-02-2027', BASE).getMonth(), 1);
t('aneh → null', agenda.parseNaturalDate('kapan ya entahlah', BASE), null);
t('kosong → null', agenda.parseNaturalDate(undefined, BASE), null);
t('pas hari yang sama nama harinya → minggu depan', agenda.parseNaturalDate('selasa', BASE).getDate(), 15);

// ============ parseDurationMinutes ============
console.log('\n== AgendaService.parseDurationMinutes ==');
t('"1 jam" → 60', agenda.parseDurationMinutes('1 jam'), 60);
t('"1,5 jam" → 90', agenda.parseDurationMinutes('1,5 jam'), 90);
t('"2.5 jam" → 150', agenda.parseDurationMinutes('2.5 jam'), 150);
t('"90 menit" → 90', agenda.parseDurationMinutes('90 menit'), 90);
t('aneh → fallback 120', agenda.parseDurationMinutes('ya kira-kira gitu'), 120);

// ============ parseRecurrence ============
console.log('\n== AgendaService.parseRecurrence ==');
const rec1 = agenda.parseRecurrence('tiap rabu selama 3 bulan', 3, BASE);
t('byDay [3]', JSON.stringify(rec1.byDay), '[3]');
t('until ~3 bulan (2027-03-08)', rec1.until, '2027-03-08');
t('weekly', rec1.frequency, 'weekly');
const rec2 = agenda.parseRecurrence('setiap sabtu', 3, BASE);
t('setiap sabtu → [6], tanpa until', JSON.stringify([rec2.byDay, rec2.until]), '[[6],null]');
const rec3 = agenda.parseRecurrence('tiap rabu dan sabtu', 3, BASE);
t('dua hari [3,6]', JSON.stringify(rec3.byDay), '[3,6]');
t('sekali saja → undefined', agenda.parseRecurrence('sekali saja', 3, BASE), undefined);
const rec4 = agenda.parseRecurrence('tiap minggu selama 8 minggu', 4, BASE);
t('"tiap minggu" = fallback day, tanpa salah deteksi minggu', JSON.stringify(rec4.byDay), '[4]');
t('8 minggu → until 2027-02-02', rec4.until, '2027-02-02');

// ============ occurrencesInRange (mock DB) ============
console.log('\n== AgendaService.occurrencesInRange (recurring) ==');
const now = new Date();
const lesStart = new Date(2026, 11, 8, 19, 30, 0);
const mockEvents = [
  {
    _id: 'ev1',
    userId: 'u1',
    title: 'Les bahasa Inggris',
    category: 'les',
    description: 'kelas speaking',
    startAt: lesStart,
    endAt: new Date(lesStart.getTime() + 90 * 60000),
    recurrence: { frequency: 'weekly', byDay: [3, 6], until: '2027-01-05' },
    fixed: true,
    tentative: false,
    status: 'planned',
  },
  {
    _id: 'ev2',
    userId: 'u1',
    title: 'Konser Pamungkas',
    category: 'konser',
    startAt: new Date(2026, 11, 19, 20, 0, 0),
    endAt: new Date(2026, 11, 19, 23, 0, 0),
    fixed: true,
    tentative: false,
    status: 'planned',
  },
  {
    _id: 'ev3',
    userId: 'u1',
    title: 'Konser JKT48 (belum pasti)',
    category: 'konser',
    startAt: new Date(2026, 11, 26, 18, 0, 0),
    endAt: new Date(2026, 11, 26, 21, 0, 0),
    fixed: false,
    tentative: true,
    status: 'planned',
  },
];
const mockDb = {
  agendas: {
    find: () => ({ sort: () => ({ toArray: async () => mockEvents }) }),
  },
  selfStates: {
    findOne: async () => ({ userId: 'u1', cutiDaysLeft: 9, cutiTotal: 12, cutiYear: 2026 }),
  },
};
const agendaDb = new AgendaService(mockDb);

(async () => {
  const occ = await agendaDb.occurrencesInRange('u1', '2026-12-07', '2026-12-31');
  const les = occ.filter((o) => o.title === 'Les bahasa Inggris');
  // Des 2026: 8(Rabu),12(Sabtu),15(Rabu),19(Sabtu) dalam range; until 2027-01-05 masih hidup
  t('les 7 kemunculan Des (Rabu+Sabtu)', les.length, 7);
  t('semua di Rabu/Sabtu', les.every((o) => [3, 6].includes(new Date(o.startAt).getDay())), true);
  t('jam les 19:30', les.every((o) => new Date(o.startAt).getHours() === 19 && new Date(o.startAt).getMinutes() === 30), true);
  t('durasi 90 menit', les.every((o) => (new Date(o.endAt) - new Date(o.startAt)) / 60000 === 90), true);
  t('recurring flag', les.every((o) => o.recurring), true);
  t('fixed flag', les.every((o) => o.fixed), true);
  const konser = occ.find((o) => o.title === 'Konser Pamungkas');
  t('one-off konser 19 Des muncul', !!konser && konser.date === '2026-12-19', true);
  t('tentative flag konser JKT48', occ.find((o) => o.title.includes('JKT48'))?.tentative, true);

  // setelah until → tidak muncul
  const after = await agendaDb.occurrencesInRange('u1', '2027-01-06', '2027-01-31');
  t('les berhenti setelah until', after.filter((o) => o.title === 'Les bahasa Inggris').length, 0);

  // forDate
  const forDate = await agendaDb.forDate('u1', '2026-12-12');
  t('forDate Sabtu 12 → les', forDate.length === 1 && forDate[0].title === 'Les bahasa Inggris', true);

  // ============ formatUpcomingContext ============
  console.log('\n== AgendaService.formatUpcomingContext ==');
  // mock: hari ini = 2026-12-08 (pakai real clock? tidak — formatUpcomingContext pakai tanggal nyata).
  // Kita monkey-patch formatDateInTz? Tidak bisa — module internal. Pakai real today:
  const ctx = await agendaDb.formatUpcomingContext('u1', 30);
  t('menyebut PENTING utk fixed', ctx.includes('PENTING'), true);
  t('menyebut cuti 9', ctx.includes('9'), true);
  t('header konteks kehidupan sendiri', ctx.includes('kehidupanmu sendiri'), true);

  // ============ injectAgendaActivities ============
  console.log('\n== ScheduleService.injectAgendaActivities (agenda menang) ==');
  const d = (h, m) => new Date(2026, 11, 8, h, m, 0);
  const llmActs = [
    { id: 'a1', title: 'Kerja di kantor', startAt: d(9, 0), endAt: d(17, 30), status: 'planned', flexible: true },
    { id: 'a2', title: 'Nongkrong cafe', startAt: d(19, 0), endAt: d(21, 30), status: 'planned', flexible: true }, // bentrok les 19:30-21:00
    { id: 'a3', title: 'Rebahan + drakor', startAt: d(21, 30), endAt: d(23, 0), status: 'planned', flexible: true },
  ];
  const injected = ScheduleService.prototype.injectAgendaActivities.call(
    Object.create(ScheduleService.prototype),
    '2026-12-08',
    llmActs,
    [
      {
        eventId: 'ev1',
        title: 'Les bahasa Inggris',
        category: 'les',
        description: 'kelas speaking',
        date: '2026-12-08',
        startAt: d(19, 30),
        endAt: d(21, 0),
        fixed: true,
        tentative: false,
        recurring: true,
      },
    ]
  );
  t('agenda masuk jadwal', injected.some((a) => a.title === 'Les bahasa Inggris'), true);
  t('aktivitas bentrok dibuang', injected.some((a) => a.id === 'a2'), false);
  t('aktivitas non-bentrok tetap', injected.filter((a) => ['a1', 'a3'].includes(a.id)).length, 2);
  t('agenda flexible=false (penting)', injected.find((a) => a.title === 'Les bahasa Inggris').flexible, false);
  t('hasil terurut kronologis', injected.map((a) => a.title).indexOf('Kerja di kantor') === 0, true);
  t('tanpa agenda → jadwal asli', ScheduleService.prototype.injectAgendaActivities.call({}, '2026-12-08', llmActs, []).length, 3);

  // ============ Mood deriveFromSchedule ============
  console.log('\n== MoodService.deriveFromSchedule ==');
  const moodStore = new Map();
  const moodDb = {
    moods: {
      findOne: async (q) => {
        if (q.date) return moodStore.get(q.date) || null;
        return null;
      },
      updateOne: async (q, update) => {
        const base = moodStore.get(q.date) || {
          userId: 'u1',
          date: q.date,
          current: { label: 'netral', emoji: '😐', valence: 0, energy: 0.5, note: 'default', color: '#999999' },
          history: [],
        };
        const doc = { ...base };
        if (update.$set) Object.assign(doc, update.$set);
        if (update.$push?.history?.$each) doc.history = [...base.history, ...update.$push.history.$each];
        moodStore.set(q.date, doc);
        return { modifiedCount: 1 };
      },
    },
  };
  const mood = new MoodService(moodDb);
  const busySchedule = {
    date: '2026-12-08',
    activities: [
      { title: 'Kerja + sprint deadline', startAt: d(9, 0), endAt: d(18, 0), flexible: false },
      { title: 'Rapat penting presentasi', startAt: d(10, 0), endAt: d(11, 30), flexible: false },
      { title: 'Lembur deploy release', startAt: d(19, 0), endAt: d(21, 0), flexible: false },
    ],
  };
  const busyDay = await mood.deriveFromSchedule('u1', busySchedule);
  t('hari padat menghasilkan mood', !!busyDay, true);
  t('note mood menyebut padat/deadline', /padat|deadline/.test(busyDay?.current?.note || busyDay?.note || ''), true);

  // ============ TopicService.hasBreathingRoom ============
  console.log('\n== TopicService.hasBreathingRoom ==');
  const topics = new TopicService({});
  const weekendCheck = TopicService.prototype.hasBreathingRoom.call(
    topics,
    { activities: [{ title: 'Kerja nonstop', startAt: d(9, 0), endAt: d(17, 0), flexible: false }] }
  );
  // weekday real → false kecuali hari ini Sabtu/Minggu
  const isWeekendNow = [0, 6].includes(new Date().getDay());
  t('weekend selalu lega', weekendCheck, isWeekendNow ? true : false);
  const relaxed = TopicService.prototype.hasBreathingRoom.call(topics, {
    activities: [{ title: 'Santai rebahan baca buku', startAt: d(19, 0), endAt: d(21, 0), flexible: true }],
  });
  t('aktivitas santai (flexible) → lega', relaxed, true);
  const locked = TopicService.prototype.hasBreathingRoom.call(topics, {
    activities: [{ title: 'Santai rebahan', startAt: d(19, 0), endAt: d(21, 0), flexible: false }],
  });
  t('santai tapi terkunci → tidak dihitung', locked, isWeekendNow ? true : false);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('Test error:', e);
  process.exit(1);
});
