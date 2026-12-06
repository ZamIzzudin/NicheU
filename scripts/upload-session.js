/**
 * Upload folder whatsapp_auth lokal ke server — import session tanpa scan QR.
 * Berguna saat IP server diblokir Meta untuk pairing baru, tapi Anda punya
 * session hasil pairing dari jaringan lain (mis. lokal/rumah).
 *
 * Contoh:
 *   node scripts/upload-session.js whatsapp_auth https://niche.notu.dev
 *
 * Argumen: [folderAuth] [baseUrl] [token]
 * Token default dari env API_TOKEN atau 'niche-daily-local'.
 */
const fs = require('fs');
const path = require('path');

const [authDirArg, baseUrlArg, tokenArg] = process.argv.slice(2);
const authDir = path.resolve(authDirArg || 'whatsapp_auth');
const baseUrl = (baseUrlArg || 'http://localhost:3000').replace(/\/$/, '');
const token = tokenArg || process.env.API_TOKEN || 'niche-daily-local';

if (!fs.existsSync(authDir) || !fs.statSync(authDir).isDirectory()) {
  console.error(`Folder auth tidak ditemukan: ${authDir}`);
  process.exit(1);
}

const files = {};
for (const name of fs.readdirSync(authDir)) {
  const full = path.join(authDir, name);
  if (!fs.statSync(full).isFile() || !name.endsWith('.json')) continue;
  files[name] = fs.readFileSync(full).toString('base64');
}
const count = Object.keys(files).length;
if (!count) {
  console.error(`Tidak ada file .json di ${authDir} — session belum ada?`);
  process.exit(1);
}
if (!files['creds.json']) {
  console.error('creds.json tidak ditemukan — ini bukan session pairing yang valid.');
  process.exit(1);
}

console.log(`Mengupload ${count} file session ke ${baseUrl}/api/whatsapp/session ...`);

fetch(`${baseUrl}/api/whatsapp/session`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-api-token': token },
  body: JSON.stringify({ files }),
})
  .then(async (r) => {
    const text = await r.text();
    console.log(`HTTP ${r.status}`);
    console.log(text);
    if (r.ok) {
      console.log(`\nCek status: ${baseUrl}/api/whatsapp/status`);
      console.log('Kalau "connected": true → BERHASIL tanpa scan QR 🎉');
    } else {
      console.log('\nUpload ditolak — pastikan token benar & server sudah versi terbaru.');
    }
  })
  .catch((e) => {
    console.error('Upload gagal:', e.message);
    process.exit(1);
  });
