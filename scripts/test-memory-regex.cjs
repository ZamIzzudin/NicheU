#!/usr/bin/env node
/** Simulasi jalur memory-search: clean query + escape regex (dulu bikin Mongo crash). */
const query =
  '[User me-reply dengan quote ke pesan user sendiri yang lalu — pesan: "baru sampe sayangg 🙏"]\n\n' +
  '(User me-reply dengan quote — pesan yang di-quote di atas adalah konteks utama.)\n' +
  'yeuuu katanya mau ngabarin 😒';

// Sama seperti implementasi di memory/service.ts
const cleanQuery = query.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
console.log('cleanQuery :', JSON.stringify(cleanQuery));

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const terms = cleanQuery.split(/\s+/).slice(0, 4).map((t) => escapeRegex(t)).filter(Boolean);
console.log('regex terms:', JSON.stringify(terms.join('|')));

let ok = true;
try {
  new RegExp(terms.join('|'));
} catch (e) {
  ok = false;
  console.log('❌ INVALID REGEX:', e.message);
}

// Sanity: query jahat penuh karakter regex
const evil = '[Foto (1) yang | user *kirim* ? ^$ \\ .+';
const evilClean = evil.replace(/\[[^\]]*\]/g, ' ').trim();
const evilTerms = evilClean.split(/\s+/).map((t) => escapeRegex(t));
try {
  new RegExp(evilTerms.join('|'));
  console.log('✓ regex dari query jahat pun valid');
} catch (e) {
  ok = false;
  console.log('❌ evil invalid:', e.message);
}

// Sanity: input asli (tanpa escape) memang crash — bukti bug lama
try {
  new RegExp('[User|me-reply|dengan|quote');
  console.log('(tidak terduga: regex lama valid?)');
} catch (e) {
  console.log('✓ regex LAMA memang invalid — bug lama terkonfirmasi:', e.message);
}

console.log(ok ? '\n✅ Semua skenario lulus' : '\n❌ ADA GAGAL');
process.exit(ok ? 0 : 1);
