/**
 * test-image-gen-cf.cjs — Uji coba image generation via Cloudflare Workers AI
 * -----------------------------------------------------------------------------
 * Rute: POST /accounts/{account}/ai/run/@cf/black-forest-labs/flux-1-schnell
 * (model yang sama dengan repo referensi saurav-z/free-image-generation-api,
 * tapi dipanggil langsung via REST — tanpa perlu deploy Worker).
 *
 * v4 (anti stock-photo): foto "pap" asli salah secara komposisi —
 *   1. NOL manusia; fokus aktivitas/ambience + jejak pakai
 *   2. Prompt: arah spasial EKSPLISIT anti-komposisi — subjek pinggir,
 *      dead space, objek asing tak relevan, framing memotong sembarangan
 *   3. Kekacauan mekanis random per-foto:
 *      - rotasi tangan ±1.8°
 *      - pinch-zoom digital (45%) → crop dalam + upscale cubic (lembut)
 *      - rasio portrait bervariasi 0.72–0.80 (bukan 3:4 pas)
 *      - brightness jitter (ada yang kegelapan, ada yang kecerahan)
 *      - suffix acak: flash keras 30% / motion smear 20%
 *      - steps 2–4 (rendah = kasar, khas schnell)
 *   4. Grade per-piksel: warm cast, desat, black lift, vignette, grain
 *   5. JPEG q76–86 (kompresi ala WhatsApp)
 *
 * Kredensial dibaca dari D:\download\cloudflare.txt (atau env
 * CF_AI_TOKEN + CF_ACCOUNT_ID) supaya tidak masuk repo.
 *
 * Jalankan: node scripts/test-image-gen-cf.cjs
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

// ---------- kredensial (di luar repo) ----------
function readCreds() {
  if (process.env.CF_AI_TOKEN && process.env.CF_ACCOUNT_ID) {
    return { token: process.env.CF_AI_TOKEN, accountId: process.env.CF_ACCOUNT_ID };
  }
  try {
    const raw = fs.readFileSync('D:\\download\\cloudflare.txt', 'utf8');
    const token = (raw.match(/(cfut_[A-Za-z0-9_-]+)/) || [])[1];
    const accountId = (raw.match(/accounts\/([0-9a-f]{32})/) || [])[1];
    if (token && accountId) return { token, accountId };
  } catch { /* lanjut */ }
  throw new Error('Kredensial Cloudflare tidak ditemukan (D:\\download\\cloudflare.txt atau env CF_AI_TOKEN/CF_ACCOUNT_ID)');
}
const { token, accountId } = readCreds();

const MODEL = '@cf/black-forest-labs/flux-1-schnell';
const OUT_DIR = path.join(__dirname, '..', 'generated-test');

// ---------- estetika: pap yang SALAH komposisinya ----------
const RAW_PHONE = [
  'A photo taken in a hurry on a cheap Android phone with no editing: accidental',
  'composition — the subject is NOT centered, there is meaningless dead space,',
  'unrelated objects intrude into the frame, things get cut off by the frame',
  'edges, taken at an awkward height and angle. The auto white balance is',
  'visibly off, uneven exposure with part of the frame too bright or too dark,',
  'digital noise in the shadows, slightly missed focus. Every surface worn —',
  'scratched, stained, faded, dusty. Humid hazy air. An ordinary, unglamorous,',
  'badly-taken snapshot someone sends without thinking twice. NO people, NO',
  'faces, NO hands, NO readable text.',
].join(' ');

// suffix kondisi kamera acak (per generate — tiap foto beda "kondisi")
const CONDITION_SUFFIXES = [
  { w: 0.3, tag: 'flash', text: ' Harsh on-camera phone flash: blown-out hot spots, hard shadow edges, dust lit up in the beam.' },
  { w: 0.2, tag: 'motion', text: ' Shot while slightly moving: mild motion smear across the whole frame.' },
  { w: 0.5, tag: 'std', text: '' },
];
function pickCondition() {
  const r = Math.random();
  let acc = 0;
  for (const c of CONDITION_SUFFIXES) { acc += c.w; if (r <= acc) return c; }
  return CONDITION_SUFFIXES[2];
}

// ---------- 6 skenario: komposisi sengaja "salah" ----------
// grade = karakter tone pasca-proses per scene (warm + = bohlam, − = fluorescent)
const SCENARIOS = [
  {
    id: '01-latihan-drum',
    title: 'Latihan drum di studio (minat aktif + agenda band kantor)',
    grade: { warm: 14, noise: 7 },
    prompt: `${RAW_PHONE} Scene: a small worn music-practice rental room, shot from the drum stool at seat height — the drum kit pushed to the LEFT third of the frame, the right side is just a dirty wall, a random old amplifier and tangled cables. A motorcyclist helmet sitting on the stained carpet in the foreground corner, unrelated to the music. Scratched cymbals, worn drum heads, two drumsticks lying crossed on the snare, a crumpled water bottle on the floor tom, a hoodie thrown over the amp, peeling foam wall panels. One dim warm lamp plus a flickering fluorescent tube, part of the frame underexposed.`,
  },
  {
    id: '02-nongkrong-cafe-teman',
    title: 'Nongkrong cafe bareng teman (aktivitas busy_soft)',
    grade: { warm: 10, noise: 6 },
    prompt: `${RAW_PHONE} Scene: a mid-range cafe at night, shot at chest level from where I sit — the worn wooden-laminate table fills the BOTTOM half of the frame, two glasses of iced kopi susu with condensation and a half-eaten tiramisu pushed to the RIGHT side, a crumpled napkin out of focus in the near foreground corner, someone else’s shopping bag sitting on the next table behind, meaningless blurry dead space on the left. Plastic rattan chair corner intruding into the frame edge. Warm tungsten bulbs mixed with cold fluorescent from the counter.`,
  },
  {
    id: '03-meja-kerja-jakarta',
    title: 'Meja kerja mobile developer Jakarta (tekanan kontrak 2027)',
    grade: { warm: -8, noise: 6 },
    prompt: `${RAW_PHONE} Scene: an ordinary Jakarta office desk, shot lazily from the chair — the two mismatched monitors take the top half awkwardly, the LEFT monitor partially cut off by the frame edge, window glare washing out part of the screen. The bottom-right foreground is dominated by tangled earphones and a half-melted iced latte; the rest is just worn desk clutter — mechanical keyboard with worn shiny keycaps, crumbs, sticky notes curling off, an old coffee-ring stain, a dying succulent. Cold fluorescent office light with a bit of warm sun leaking in.`,
  },
  {
    id: '04-kereta-pulang-pasuruan',
    title: 'Kereta pulang kampung ke Pasuruan (perantau, hari besar)',
    grade: { warm: 16, noise: 8 },
    prompt: `${RAW_PHONE} Scene: an economy-class train seat, shot without getting up — the window takes only the UPPER-RIGHT portion of the frame, the worn blue fabric headrest and a canvas tote bag dominate the LOWER LEFT, most of the frame is just tired seat fabric. The dirty glass has smudges, dust and fingerprint streaks; outside, rice fields and hills rush past smeared with motion blur and golden-hour glare flaring harshly across the glass. Crooked, hurried, nostalgic going-home snapshot.`,
  },
  {
    id: '05-konser-rock',
    title: 'Konser rock (resonansi memori OOR "bareng kamu")',
    grade: { warm: 4, noise: 12, lift: 4, vignette: 0.2 },
    prompt: `${RAW_PHONE} Scene: a live rock concert seen from deep inside the crowd — the stage flare pushed to the UPPER-LEFT corner, the lower half of the frame is just dark smeared silhouettes of raised hands and phone lights, most of the frame underexposed black with noise. Purple and blue spotlights flaring straight into the lens, smoke and humid sweat-haze catching the beams. An authentic poorly-taken fan photo. No logos.`,
  },
  {
    id: '06-baca-buku-cafe',
    title: 'Baca novel Leila S. Chudori di cafe (minat baca)',
    grade: { warm: 8, noise: 6 },
    prompt: `${RAW_PHONE} Scene: a quiet cafe corner, shot lazily at chest level — a closed novel with a plain worn green cover and an iced kopi susu with melting ice pushed to the LOWER-RIGHT of the frame, most of the frame is just worn table surface with a harsh tropical sun patch, crumbs and a crumpled napkin, dust floating in the light beam, bookshelf blurred far behind. Calm, ordinary, half of the photo is just table.`,
  },
];

// ---------- generate ----------
async function generate(prompt, steps) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt, steps }),
    }
  );
  if (!res.ok) {
    const text = await res.text();
    let msg = text.slice(0, 200);
    try { msg = JSON.parse(text).errors?.[0]?.message || msg; } catch { /* biarkan */ }
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  const json = await res.json();
  const b64 = json?.result?.image;
  if (!b64) throw new Error('tidak ada field result.image dalam respons');
  return Buffer.from(b64, 'base64');
}

const steps = () => [2, 3, 3, 4][Math.floor(Math.random() * 4)];

/**
 * POST-PROCESSING: foto "pap" — kekacauan mekanis + grade sensor murah.
 */
async function makeItPhoneReal(buf, grade = {}) {
  const {
    warm = 10,      // cast: + = bohlam tungsten, − = fluorescent
    desat = 0.14,
    noise = 7,
    lift = 8,
    vignette = 0.15,
  } = grade;

  const notes = [];

  // 1. rotasi tangan yang tidak rata
  const angle = (Math.random() - 0.5) * 3.6; // ±1.8°
  buf = await sharp(buf)
    .rotate(angle, { background: '#141210' })
    .toBuffer();
  notes.push(`rot ${angle.toFixed(1)}°`);

  // 2. pinch-zoom digital (45%) — crop dalam + upscale cubic (interpolasi lembut)
  const m1 = await sharp(buf).metadata();
  if (Math.random() < 0.45) {
    const scale = 0.62 + Math.random() * 0.26;
    const zw = Math.round(m1.width * scale);
    const zh = Math.round(m1.height * scale);
    const left = Math.round(Math.random() * (m1.width - zw));
    const top = Math.round(Math.random() * (m1.height - zh));
    buf = await sharp(buf)
      .extract({ left, top, width: zw, height: zh })
      .resize({ width: m1.width, kernel: 'cubic' })
      .toBuffer();
    notes.push(`zoom ${(scale * 100).toFixed(0)}%`);
  }

  // 3. crop portrait dengan rasio bervariasi (0.72–0.80) + offset acak penuh
  const m2 = await sharp(buf).metadata();
  const ratio = 0.72 + Math.random() * 0.08;
  const cw = Math.min(m2.width, Math.round(m2.height * ratio));
  const ch = Math.round(cw / ratio);
  const left = Math.round(Math.random() * Math.max(0, m2.width - cw));
  const top = Math.round(Math.random() * Math.max(0, m2.height - ch));
  buf = await sharp(buf)
    .extract({ left, top, width: cw, height: Math.min(ch, m2.height) })
    .toBuffer();
  notes.push(`ratio ${ratio.toFixed(2)}`);

  // 4. grade per-piksel + brightness jitter (ada yang gelap, ada yang cerah)
  const brightness = 0.86 + Math.random() * 0.28; // 0.86–1.14
  notes.push(`exp ${brightness.toFixed(2)}`);
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height;
  const cx = w / 2, cy = h / 2;
  const maxD = Math.sqrt(cx * cx + cy * cy);
  const jit = () => (Math.random() - 0.5) * 2 * noise;

  for (let i = 0; i < data.length; i += 4) {
    let r = (data[i] + warm) * brightness;
    let g = data[i + 1] * brightness;
    let b = (data[i + 2] - warm) * brightness;

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    r += (lum - r) * desat;
    g += (lum - g) * desat;
    b += (lum - b) * desat;

    if (r < 45) r += lift;
    if (g < 45) g += lift;
    if (b < 45) b += lift;

    const px = (i / 4) % w;
    const py = Math.floor((i / 4) / w);
    const dist = Math.sqrt((px - cx) ** 2 + (py - cy) ** 2) / maxD;
    const v = dist > 0.62 ? 1 - vignette * (dist - 0.62) / 0.38 : 1;

    r = r * v + jit();
    g = g * v + jit();
    b = b * v + jit();

    data[i] = Math.max(0, Math.min(255, r | 0));
    data[i + 1] = Math.max(0, Math.min(255, g | 0));
    data[i + 2] = Math.max(0, Math.min(255, b | 0));
  }

  // 5. re-encode ala kompresi WhatsApp
  const quality = 76 + Math.round(Math.random() * 10);
  const out = await sharp(data, { raw: { width: w, height: h, channels: 3 } })
    .jpeg({ quality, chromaSubsampling: '4:2:0' })
    .toBuffer();

  return { out, notes };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`Model: ${MODEL} (Cloudflare Workers AI — free tier)`);
  console.log(`Pasca-proses: rotasi acak · zoom digital 45% · rasio 0.72–0.80 · exp jitter · warm cast · grain · JPEG q76–86\n`);
  let ok = 0;

  for (const sc of SCENARIOS) {
    const t0 = Date.now();
    try {
      const cond = pickCondition();
      const st = steps();
      const raw = await generate(sc.prompt + cond.text, st);
      const { out, notes } = await makeItPhoneReal(raw, sc.grade);
      const file = path.join(OUT_DIR, `${sc.id}.jpg`);
      fs.writeFileSync(file, out);
      ok++;
      const dim = await sharp(out).metadata();
      console.log(
        `✅ ${sc.id} — ${sc.title}\n   ${dim.width}x${dim.height} · ${Math.round(out.length / 1024)} KB · ${((Date.now() - t0) / 1000).toFixed(1)}s · steps=${st} · kondisi=${cond.tag} · ${notes.join(' ')}`
      );
    } catch (e) {
      console.log(`❌ ${sc.id} — ${sc.title}\n   ${e.message}`);
    }
  }

  console.log(`\n${ok}/${SCENARIOS.length} gambar tersimpan di: ${OUT_DIR}`);
}

main().catch((e) => {
  console.error('FATAL:', e.message);
  process.exit(1);
});
