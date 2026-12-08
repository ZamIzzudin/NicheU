/**
 * Test kehidupan Nisa: agenda rekuren, parser tanggal natural,
 * injeksi agenda ke jadwal harian, dan parser durasi/recurrence.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const AgendaService = require(
  path.join(ROOT, 'dist/server/domain/agenda/service.js')
).AgendaService;
const ScheduleService = require(
  path.join(ROOT, 'dist/server/domain/schedule/service.js')
).ScheduleService;

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = expected instanceof RegExp ? expected.test(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}\n     hasil: ${JSON.stringify(actual)}\n     ekspektasi: ${JSON.stringify(expected)}`); }
}

const svc = new AgendaService({});
const parseDate = (t, base) => svc.parseNaturalDate(t, base);

// ===== parseNaturalDate =====
console.log('== parseNaturalDate ==');
const BASE = new Date(2026, 0, 7, 10, 0, 0); // Rabu 7 Jan 2026

let d = parseDate('2026-03-12', BASE);
check('ISO YYYY-MM-DD', `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`, '2026-2-12');
d = parseDate('besok', BASE);
check('besok', d.getDate(), 8);
d = parseDate('lusa', BASE);
check('lusa', d.getDate(), 9);
d = parseDate('3 hari lagi', BASE);
check('N hari lagi', d.getDate(), 10);
d = parseDate('sabtu depan', BASE);
check('sabtu depan = 10 Jan (Sabtu terdekat)', d.getDate(), 10);
d = parseDate('rabu depan', BASE);
check('rabu depan = 14 Jan', d.getDate(), 14);
d = parseDate('senin ini', BASE);
check('senin ini = 12 Jan (senin berikutnya)', d.getDate(), 12);
d = parseDate('12 desember', BASE);
check('12 desember → 12 Des 2026', `${d.getMonth()}-${d.getDate()}-${d.getFullYear()}`, '11-12-2026');
d = parseDate('tanggal 20', BASE);
check('tanggal 20 bulan ini', d.getDate(), 20);
d = parseDate('kayaknya entah kapan', BASE);
check('tidak dikenali → null', d, null);

// ===== parseDurationMinutes =====
console.log('\n== parseDurationMinutes ==');
check('"2 jam" → 120', svc.parseDurationMinutes('2 jam'), 120);
check('"1,5 jam" → 90', svc.parseDurationMinutes('1,5 jam'), 90);
check('"90 menit" → 90', svc.parseDurationMinutes('90 menit'), 90);
check('fallback', svc.parseDurationMinutes('asal'), 120);

// ===== parseRecurrence =====
console.log('\n== parseRecurrence ==');
let rec = svc.parseRecurrence('tiap rabu selama 3 bulan', 3, BASE);
check('byDay rabu', JSON.stringify(rec.byDay), '[3]');
check('until ~3 bulan', /^2026-04/.test(rec.until), true);
rec = svc.parseRecurrence('setiap sabtu', 3, BASE);
check('setiap sabtu → [6]', JSON.stringify(rec.byDay), '[6]');
check('until kosong', rec.until, undefined);
check('sekali saja → undefined', svc.parseRecurrence('sekali', 3), undefined);
rec = svc.parseRecurrence('tiap rabu dan sabtu selama 8 minggu', 3, BASE);
check('dua hari [3,6]', JSON.stringify(rec.byDay), '[3,6]');
check('8 minggu → until 8 minggu', /2026-0[23]/.test(rec.until), true);

// ===== occurrencesInRange (recurring mingguan via mock db) =====
console.log('\n== occurrencesInRange (weekly recurrence) ==');
const firstStart = new Date(2026, 0, 7, 19, 30, 0); // Rabu 7 Jan 19:30
const events = [
  {
    _id: 'ev1',
    userId: 'u1',
    title: 'Les bahasa Inggris (kelas speaking)',
    category: 'les',
    startAt: firstStart,
    endAt: new Date(2026, 0, 7, 21, 0, 0),
    recurrence: { frequency: 'weekly', byDay: [3, 6], until: '2026-04-07' },
    fixed: true,
    tentative: false,
    status: 'planned',
  },
  {
    _id: 'ev2',
    userId: 'u1',
    title: 'Konser Pamungkas',
    category: 'konser',
    startAt: new Date(2026, 0, 17, 20, 0, 0),
    endAt: new Date(2026, 0, 17, 23, 0, 0),
    fixed: true,
    tentative: false,
    status: 'planned',
  },
  {
    _id: 'ev3',
    userId: 'u1',
    title: 'Konser misterius (menunggu tanggal)',
    category: 'konser',
    startAt: new Date(2026, 1, 20, 19, 0, 0),
    endAt: new Date(2026, 1, 20, 22, 0, 0),
    tentative: true,
    fixed: false,
    status: 'planned',
  },
];
const mockDb = {
  agendas: {
    find: () => ({ sort: () => ({ toArray: async () => events }) }),
  },
  selfStates: {
    findOne: async () => ({ userId: 'u1', cutiDaysLeft: 9, cutiTotal: 12, cutiYear: 2026 }),
  },
};
const svcDb = new AgendaService(mockDb);

(async () => {
  const occ = await svcDb.occurrencesInRange('u1', '2026-01-05', '2026-01-25');
  // les: Rabu 7, Sabtu 10, Rabu 14, Sabtu 17... (dalam 5-25 Jan: 7,10,14,17,21,24) = 6
  const lesOcc = occ.filter((o) => o.eventId === 'ev1');
  check('les muncul 6x dalam 3 minggu', lesOcc.length, 6);
  check('semua les di Rabu/Sabtu', lesOcc.every((o) => [3, 6].includes(new Date(o.startAt).getDay())), true);
  check('jam les tepat 19:30', lesOcc.every((o) => new Date(o.startAt).getHours() === 19 && new Date(o.startAt).getMinutes() === 30), true);
  check('durasi les 90m', lesOcc.every((o) => (new Date(o.endAt) - new Date(o.startAt)) / 60000 === 90), true);

  const konser = occ.filter((o) => o.eventId === 'ev2');
  check('konser one-off 17 Jan', konser.length === 1 && konser[0].date === '2026-01-17', true);

  const tentativeList = occ.filter((o) => o.eventId === 'ev3');
  check('tentative di luar rentang Jan → 0', tentativeList.length, 0);

  // beyond until → tidak muncul
  const occAfter = await svcDb.occurrencesInRange('u1', '2026-04-08', '2026-04-30');
  check('setelah until → tidak ada les', occAfter.filter((o) => o.eventId === 'ev1').length, 0);

  // ===== injectAgendaActivities (jadwal harian menghormati agenda) =====
  console.log('\n== injectAgendaActivities ==');
  const acts = [
    { id: 'a1', title: 'Kerja di kantor', startAt: new Date(2026, 0, 7, 9, 0), endAt: new Date(2026, 0, 7, 17, 0), status: 'planned' },
    { id: 'a2', title: 'Nongkrong santai', startAt: new Date(2026, 0, 7, 19, 0), endAt: new Date(2026, 0, 7, 21, 30), status: 'planned' }, // BENTROK dengan les 19:30-21:00
    { id: 'a3', title: 'Waktu rebahan', startAt: new Date(2026, 0, 7, 21, 45), endAt: new Date(2026, 0, 7, 22, 30), status: 'planned' }, // tidak bentrok
  ];
  const result = ScheduleService.prototype.injectAgendaActivities.call(
    {},
    '2026-01-07',
    acts,
    [
      {
        eventId: 'ev1',
        title: 'Les bahasa Inggris (kelas speaking)',
        category: 'les',
        date: '2026-01-07',
        startAt: new Date(2026, 0, 7, 19, 30),
        endAt: new Date(2026, 0, 7, 21, 0),
        fixed: true,
        tentative: false,
        recurring: true,
      },
    ]
  );
  check('agenda masuk jadwal', result.some((a) => a.title.includes('Les bahasa Inggris')), true);
  check('aktivitas bentrok dihapus', result.some((a) => a.id === 'a2'), false);
  check('aktivitas aman tetap', result.some((a) => a.id === 'a1') && result.some((a) => a.id === 'a3'), true);
  const les = result.find((a) => a.title.includes('Les'));
  check('les fixed (flexible=false)', les.flexible, false);
  check('urutan kronologis', result[0].id === 'a1', true);

  // formatUpcomingContext via mock relatif waktu nyata
  const nextSat = new Date();
  nextSat.setDate(nextSat.getDate() + (((6 - nextSat.getDay() + 7) % 7) || 7));
  nextSat.setHours(19, 30, 0, 0);
  const upcomingEvents = [
    {
      _id: 'ev1',
      userId: 'u1',
      title: 'Les bahasa Inggris (kelas speaking)',
      category: 'les',
      startAt: nextSat,
      endAt: new Date(nextSat.getTime() + 90 * 60000),
      recurrence: { frequency: 'weekly', byDay: [3, 6], until: '2099-01-01' },
      fixed: true,
      tentative: false,
      status: 'planned',
    },
    {
      _id: 'ev2',
      userId: 'u1',
      title: 'Konser Pamungkas',
      category: 'konser',
      startAt: new Date(nextSat.getTime() + 6 * 86400000),
      endAt: new Date(nextSat.getTime() + 6 * 86400000 + 3 * 3600000),
      fixed: true,
      tentative: false,
      status: 'planned',
    },
  ];
  const mockUpcomingDb = {
    agendas: {
      find: () => ({ sort: () => ({ toArray: async () => upcomingEvents }) }),
    },
    selfStates: {
      findOne: async () => ({ userId: 'u1', cutiDaysLeft: 9, cutiTotal: 12, cutiYear: 2026 }),
    },
  };
  const svcUpcoming = new AgendaService(mockUpcomingDb);
  const ctx = await svcUpcoming.formatUpcomingContext('u1', 30);
  check('konteks upcoming memuat les', ctx.includes('Les bahasa Inggris'), true);
  check('konteks upcoming memuat konser', ctx.includes('Konser Pamungkas'), true);
  check('konteks upcoming menandai PENTING', ctx.includes('PENTING'), true);
  check('konteks menampilkan sisa cuti', ctx.includes('9'), true);

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
