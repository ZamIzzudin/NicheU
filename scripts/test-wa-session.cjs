#!/usr/bin/env node
/**
 * Tes apakah session WhatsApp di folder auth masih hidup.
 * Usage: node scripts/test-wa-session.cjs [authDir]
 *
 * Tidak butuh Mongo/API — mungkin Baileys langsung.
 * Verdict:
 *   ✅ session hidup  → bisa langsung connect tanpa QR
 *   💀 session mati   → device sudah di-unlink, wajib pairing QR baru
 */
const path = require('path');
const fs = require('fs');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion,
} = require('@whiskeysockets/baileys');

const authDir = path.resolve(process.argv[2] || 'whatsapp_auth');
if (!fs.existsSync(path.join(authDir, 'creds.json'))) {
  console.error(`❌ Tidak ada creds.json di ${authDir}`);
  process.exit(2);
}

// Harus konsisten dengan RECENT_WA_VERSION di bot.ts
const RECENT_WA_VERSION = [2, 3000, 1056491763];
// Logger stub yang menampung SEMUA metode pino (debug, info, dsb.)
const silentLogger = new Proxy(
  { level: 'silent' },
  {
    get(target, prop) {
      if (prop === 'level') return 'silent';
      if (prop === 'child') return () => silentLogger;
      if (prop === 'bindings') return () => ({});
      if (typeof prop === 'string') return () => {};
      return undefined;
    },
  }
);
const BROWSER = ['Niche Daily', 'Chrome', '122.0.0'];

let attempt = 0;
const MAX_ATTEMPTS = 3;
let finished = false;

const verdicts = {
  401: '💀 loggedOut — device sudah di-unlink. Session MATI, wajib pairing QR baru.',
  403: '🚫 forbidden/banned — akun ditolak server.',
  440: '💀 conflict/connectionReplaced — session sedang dipakai device lain.',
};

function finish(code, message) {
  if (finished) return;
  finished = true;
  console.log(message);
  try { sock.end(undefined); } catch {}
  setTimeout(() => process.exit(code), 300);
}

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  console.log(`Akun session : ${state.creds.me?.id || '(belum ter-pair)'}`);

  let version = RECENT_WA_VERSION;
  try {
    const fetched = await fetchLatestBaileysVersion();
    if (fetched?.isLatest && Array.isArray(fetched.version) && fetched.version.length === 3) {
      version = fetched.version;
    }
  } catch {}
  console.log(`Versi client : ${version.join('.')}`);

  sock = makeWASocket({
    version,
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, silentLogger) },
    logger: silentLogger,
    printQRInTerminal: false,
    browser: BROWSER,
    syncFullHistory: false,
    markOnlineOnConnect: false,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (u) => {
    if (u.connection === 'connecting') console.log('... connecting');
    if (u.connection === 'open') {
      finish(0, `✅ Session HIDUP — connected sebagai ${sock.user?.id}`);
    }
    if (u.connection === 'close') {
      const err = u.lastDisconnect?.error;
      const code = err?.output?.statusCode;
      console.log(`closed: code=${code} — ${err?.message || ''}`.trim());
      // retryable: 428 timedOut, 500 connectionFailure, 515 restartRequired
      if ((code === 428 || code === 500 || code === 515) && attempt + 1 < MAX_ATTEMPTS) {
        attempt += 1;
        console.log(`↻ retry (${attempt}/${MAX_ATTEMPTS - 1})...`);
        setTimeout(connect, 1500);
        return;
      }
      if (code === 500) {
        finish(1, '❌ connectionFailure persisten — kemungkinan versi/IP ditolak.');
        return;
      }
      finish(1, verdicts[code] || `❌ closed code=${code}: ${err?.message}`);
    }
  });
}

let sock;
connect();
setTimeout(() => finish(1, '⏱ Timeout 60 detik tanpa verdict.'), 60000);
