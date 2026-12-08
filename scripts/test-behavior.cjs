/**
 * Test perilaku kanal baru: [react:] / [noreply], jitter jadwal,
 * deteksi commute, dan parse waktu follow-up.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const Bot = require(path.join(ROOT, 'dist/server/integrations/whatsapp/bot.js')).WhatsAppBot;
const ScheduleService = require(
  path.join(ROOT, 'dist/server/domain/schedule/service.js')
).ScheduleService;
const ProactiveService = require(
  path.join(ROOT, 'dist/server/domain/proactive/service.js')
).ProactiveService;

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = expected instanceof RegExp ? expected.test(actual) : actual === expected;
  if (ok) { pass++; console.log(`  ✅ ${name}`); }
  else { fail++; console.log(`  ❌ ${name}\n     hasil: ${JSON.stringify(actual)}`); }
}

// ===== parseChannelTags ([react:] / [noreply]) =====
console.log('== parseChannelTags ==');
const parseTags = (t) => Bot.prototype.parseChannelTags.call({}, t);

let r = parseTags('iyaa sayangg [react:❤️]');
check('react diparse', r.reactEmoji, '❤️');
check('teks react dibersihkan', r.reply, 'iyaa sayangg');
check('tidak silent', r.wantsSilent, false);

r = parseTags('oke [noreply]');
check('noreply → silent', r.wantsSilent, true);
check('noreply tag dibersihkan', r.reply, 'oke');
check('noreply tanpa react', r.reactEmoji, null);

r = parseTags('wkwk [react:😂] [noreply]');
check('react-only (react + noreply)', r.reactEmoji === '😂' && r.wantsSilent === true, true);

r = parseTags('halo [react:hehe]');
check('react non-emoji ditolak', r.reactEmoji, null);
check('tag invalid tetap dibersihkan', r.reply, 'halo');

r = parseTags('pesanku ke dia: [react:😭🙏]');
check('emoji majemuk diterima', r.reactEmoji, '😭🙏');

r = parseTags('biasa aja gapapa');
check('tanpa tag apa pun', r.reactEmoji === null && r.wantsSilent === false && r.reply === 'biasa aja gapapa', true);

// ===== findCommuteActivity =====
console.log('\n== findCommuteActivity ==');
const mkAct = (title, startHour) => ({
  id: 'a' + startHour,
  title,
  startAt: new Date(2026, 11, 7, startHour, 0),
  endAt: new Date(2026, 11, 7, startHour + 1, 0),
  status: 'planned',
});
const acts = [
  mkAct('Sarapan di rumah', 7),
  mkAct('Berangkat kerja', 8),
  mkAct('Kerja di kantor', 9),
  mkAct('Pulang dari kantor', 17),
  mkAct('Waktu santai', 19),
];
const findCommute = (direction) =>
  ScheduleService.prototype.findCommuteActivity.call({}, acts, direction);
check('deteksi berangkat', findCommute('leave').title, 'Berangkat kerja');
check('deteksi pulang', findCommute('home').title, 'Pulang dari kantor');
check('tidak ada commute → undefined', ScheduleService.prototype.findCommuteActivity.call({}, [mkAct('Tidur', 22)], 'leave'), undefined);

// ===== jitteredTime (range ±12 menit, tetap dalam hari) =====
console.log('\n== jitteredTime ==');
let inRange = true;
for (let i = 0; i < 60; i++) {
  const t = ScheduleService.prototype.jitteredTime.call({}, '2026-12-07', '08:00');
  const base = new Date('2026-12-07T08:00:00');
  const diffMin = Math.abs((t.getTime() - base.getTime()) / 60000);
  if (diffMin > 12) { inRange = false; break; }
}
check('jitter selalu dalam ±12 menit', inRange, true);
const variatif = new Set();
for (let i = 0; i < 30; i++) {
  variatif.add(ScheduleService.prototype.jitteredTime.call({}, '2026-12-07', '08:00').getMinutes());
}
check('jitter menghasilkan variasi menit', variatif.size > 3, true);
const nearDayEnd = ScheduleService.prototype.jitteredTime.call({}, '2026-12-07', '23:58');
check('jitter tidak keluar hari', nearDayEnd.getDate(), 7);

// ===== parseWhenHint (waktu follow-up natural, async) =====
console.log('\n== parseWhenHint ==');
const parseWhen = (t) => ProactiveService.prototype.parseWhenHint.call({}, t);
(async () => {
const now = Date.now();

let w = await parseWhen('1 jam lagi');
check('"1 jam lagi" ≈ +60m', Math.abs(w.getTime() - now - 3600000) < 5000, true);
w = await parseWhen('45 menit lagi');
check('"45 menit lagi" ≈ +45m', Math.abs(w.getTime() - now - 2700000) < 5000, true);
w = await parseWhen(undefined);
check('default ≈ +2 jam', Math.abs(w.getTime() - now - 7200000) < 5000, true);
w = await parseWhen('besok');
check('"besok" besok pagi', w.getDate() === new Date(now + 86400000).getDate() && w.getHours() === 9, true);

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
})();
