#!/usr/bin/env node
/**
 * Bandingkan kandidat vision model: gambar ber-teks (OCR) + latensi.
 * Usage: node scripts/test-vision-compare.cjs [model1] [model2] ...
 */
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');

// --- PNG generator dengan "teks" bitmap (uji OCR) ---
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

// Canvas 160x96 putih, teks hitam "HI" dari bitmap font 7-tall, scale 10
const W = 160, H = 96, S = 10;
const px = (x, y) => {
  const canvas = Buffer.alloc(W * H * 3, 255);
  // H: kolom 0 & 3 (rows 0-6), baris 3 penuh
  const put = (cx, cy) => {
    for (let dy = 0; dy < S; dy++)
      for (let dx = 0; dx < S; dx++) {
        const i = ((cy * S + dy) * W + (cx * S + dx)) * 3;
        canvas[i] = 20; canvas[i + 1] = 20; canvas[i + 2] = 20;
      }
  };
  // huruf H (5 kolom x 7 baris) di offset x=2
  for (let r = 0; r < 7; r++) { put(2, r); put(2 + 3, r); }
  for (let c = 0; c < 4; c++) put(2 + c, 3);
  // huruf I (1 kolom x 7 baris) di offset x=9
  for (let r = 0; r < 7; r++) put(9, r);
  return canvas;
};
const raw = Buffer.alloc(H * (1 + W * 3));
const canvas = px();
for (let y = 0; y < H; y++) {
  const row = y * (1 + W * 3);
  raw[row] = 0;
  canvas.copy(raw, row + 1, y * W * 3, (y + 1) * W * 3);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 2;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw)),
  chunk('IEND', Buffer.alloc(0)),
]);
const dataUrl = `data:image/png;base64,${png.toString('base64')}`;

// --- env ---
const env = {};
for (const line of fs.readFileSync(path.resolve('.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Z_0-9]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2];
}
const base = (env.API_BASE_URL || '').replace(/\/$/, '');

const models = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['mimo-v2.6-flash', 'claude-haiku-5-5'];

const PROMPTS = [
  ['OCR', 'Huruf apa yang tertulis di gambar ini? Jawab hanya teksnya.'],
  ['DESC', 'Deskripsikan gambar ini dalam 2 kalimat bahasa Indonesia.'],
];

(async () => {
  for (const model of models) {
    console.log(`\n═══ ${model} ═══`);
    for (const [label, prompt] of PROMPTS) {
      const t0 = Date.now();
      try {
        const ac = new AbortController();
        const to = setTimeout(() => ac.abort(), 60000); // 60s max per request
        const res = await fetch(`${base}/v1/chat/completions`, {
          method: 'POST',
          signal: ac.signal,
          headers: { Authorization: `Bearer ${env.API_KEY}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_tokens: 200,
            messages: [{
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
              ],
            }],
          }),
        });
        clearTimeout(to);
        const text = await res.text();
        const ms = Date.now() - t0;
        if (res.status >= 400) {
          console.log(`  ${label}: ❌ HTTP ${res.status} (${ms}ms) — ${text.slice(0, 200)}`);
          continue;
        }
        const content = JSON.parse(text).choices?.[0]?.message?.content;
        console.log(`  ${label}: (${ms}ms) ${JSON.stringify(content).slice(0, 220)}`);
      } catch (e) {
        console.log(`  ${label}: ❌ ${e.name === 'AbortError' ? 'TIMEOUT 60s' : e.message}`);
      }
    }
  }
})();
