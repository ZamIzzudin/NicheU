#!/usr/bin/env node
/**
 * Test vision capability sebuah model di gateway.
 * Usage: node scripts/test-vision.cjs [model]
 */
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

// --- generate PNG 64x64 merah solid ---
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
const W = 64, H = 64;
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
const raw = Buffer.alloc(H * (1 + W * 3));
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 3);
  raw[row] = 0; // filter none
  for (let x = 0; x < W; x++) {
    raw[row + 1 + x * 3] = 220; // R
    raw[row + 2 + x * 3] = 30;  // G
    raw[row + 3 + x * 3] = 30;  // B
  }
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);
const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

// --- load env ---
const envFile = fs.readFileSync(path.resolve('.env'), 'utf8');
const env = {};
for (const line of envFile.split('\n')) {
  const m = line.match(/^\s*([A-Z_0-9]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2];
}
const base = (env.API_BASE_URL || '').replace(/\/$/, '');
const key = env.API_KEY;
const model = process.argv[2] || env.VISION_MODEL || env.API_MODEL;

(async () => {
  console.log(`Model: ${model} @ ${base}`);
  const url = `${base}/v1/chat/completions`;
  const body = {
    model,
    temperature: 0,
    max_tokens: 50,
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Warna apa gambar ini? Jawab satu kata saja.' },
        { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
      ],
    }],
  };
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    console.log(`HTTP ${res.status} (${Date.now() - t0}ms)`);
    if (res.status >= 400) {
      console.log('BODY:', text.slice(0, 600));
      console.log(`\n❌ ${model} TIDAK menerima input gambar (atau error lain).`);
      process.exit(1);
    }
    const j = JSON.parse(text);
    const content = j.choices?.[0]?.message?.content;
    console.log('JAWABAN:', JSON.stringify(content).slice(0, 200));
    const ok = typeof content === 'string' && content.trim().length > 0;
    console.log(ok ? `\n✅ ${model} mendukung input gambar.` : `\n❌ ${model} merespons tapi kosong.`);
    process.exit(ok ? 0 : 1);
  } catch (e) {
    console.log('REQUEST GAGAL:', e.message);
    process.exit(1);
  }
})();
