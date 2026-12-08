/**
 * test-image-gen-cf.cjs — Uji coba image generation via Cloudflare Workers AI
 * -----------------------------------------------------------------------------
 * Rute: POST /accounts/{account}/ai/run/@cf/black-forest-labs/flux-1-schnell
 * (model yang sama dengan repo referensi saurav-z/free-image-generation-api,
 * tapi dipanggil langsung via REST — tanpa perlu deploy Worker).
 *
 * Prinsip v2 (anti "AI slop"):
 *   - NOL wajah, NOL tangan, NOL manusia — hanya aktivitas/ambience +
 *     jejak kehadiran manusia (sedotan penyok, napkin kusut, stik drum)
 *   - Estetika snapshot HP asli: framing miring, objek terpotong tepi,
 *     noise digital, highlight blow-out, cahaya campur, permukaan pakai
 *
 * Kuota: Workers AI free tier ±10.000 neuron/hari → ~ ribuan gambar/hari.
 * Output: JPEG 1024x1024.
 *
 * Kredensial dibaca dari D:\download\cloudflare.txt (atau env
 * CF_AI_TOKEN + CF_ACCOUNT_ID) supaya tidak masuk repo.
 *
 * Jalankan: node scripts/test-image-gen-cf.cjs
 */
const fs = require('fs');
const path = require('path');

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

// ---------- estetika: snapshot HP mentah, bukan foto studio ----------
const RAW_PHONE = [
  'An unedited casual snapshot taken on a mid-range smartphone: framing slightly',
  'tilted and off-center, objects partially cut off at the frame edges, mixed',
  'indoor lighting with uneven color temperature, digital noise in shadows,',
  'blown-out highlights, slight lens smudge, ordinary depth of field. Real-world',
  'wear and clutter: worn surfaces, smudges, fingerprints, crumbs, dust. Straight',
  'out of the phone camera, sent casually to a boyfriend — no retouching, no',
  'studio lighting, no curated composition. Absolutely NO people, NO faces, NO',
  'hands — only the scene and traces of activity.',
].join(' ');

// ---------- 6 skenario: aktivitas & ambience, tanpa manusia ----------
const SCENARIOS = [
  {
    id: '01-latihan-drum',
    title: 'Latihan drum di studio (minat aktif + agenda band kantor)',
    prompt: `${RAW_PHONE} Scene: view from behind a drum kit in a small carpeted music practice room after work — crash cymbal with visible fingerprints and smudges, worn drum heads, two drumsticks lying crossed on the snare, a half-empty water bottle on the floor tom, tangled audio cables snaking across the carpet, a guitar case leaning against the wall, a hoodie draped over an amp. Dim warm lamp, slightly underexposed, mild motion blur on the cymbal edge.`,
  },
  {
    id: '02-nongkrong-cafe-teman',
    title: 'Nongkrong cafe bareng teman (aktivitas busy_soft)',
    prompt: `${RAW_PHONE} Scene: a wooden cafe table during an evening hangout, seen from where one of the friends sits — two glasses of iced kopi susu heavy with condensation, one already half-drunk with a bent dented straw, a half-eaten slice of tiramisu with a used fork left in it, crumpled paper napkins, a crumpled receipt, one phone lying face-down near the table edge, a canvas tote bag hanging on a chair corner. Warm hanging-bulb light from one side, the rest of the busy cafe softly out of focus behind.`,
  },
  {
    id: '03-meja-kerja-jakarta',
    title: 'Meja kerja mobile developer Jakarta (tekanan kontrak 2027)',
    prompt: `${RAW_PHONE} Scene: a mobile developer desk in a Jakarta office, shot from the chair — dual monitors slightly misaligned (code editor on one, phone emulator on the other) with window glare washing out part of the screen, mechanical keyboard with worn shiny keycaps, tangled earphones, sticky notes curling at the edges, an old coffee-ring stain on the desk, a half-melted iced latte, a slightly crooked small succulent. Late-afternoon light, colleagues out of focus far behind.`,
  },
  {
    id: '04-kereta-pulang-pasuruan',
    title: 'Kereta pulang kampung ke Pasuruan (perantau, hari besar)',
    prompt: `${RAW_PHONE} Scene: view from a train window seat — the window frame and part of the seat headrest intruding into the frame, East Javanese rice fields and distant hills rushing past with horizontal motion blur, golden-hour sun flaring across the dirty glass with smudges and dust, a canvas tote bag resting on the seat edge in the corner of the frame. Slightly crooked, nostalgic going-home-for-the-holidays snapshot.`,
  },
  {
    id: '05-konser-rock',
    title: 'Konser rock (resonansi memori OOR "bareng kamu")',
    prompt: `${RAW_PHONE} Scene: a live rock concert seen from deep inside the crowd — dark, grainy, badly underexposed snapshot with heavy digital noise, silhouetted raised hands and phone lights smeared with motion blur, a distant stage with purple and blue spotlights flaring directly into the lens, smoke haze catching the beams. An authentic poorly-taken fan photo with camera shake. No logos, no readable text.`,
  },
  {
    id: '06-baca-buku-cafe',
    title: 'Baca novel Leila S. Chudori di cafe (minat baca)',
    prompt: `${RAW_PHONE} Scene: a quiet cafe corner table by a big window in the afternoon — a closed Indonesian literary novel with a plain worn green cover and a paper bookmark sticking out of the top, an iced kopi susu with melting ice and a condensation ring on the wood, a crumpled napkin, a patch of warm sunlight moving across the table with floating dust visible in the beam, a blurred bookshelf behind. Calm, unhurried, mid-afternoon stillness.`,
  },
];

// ---------- panggil Cloudflare Workers AI ----------
async function generate(prompt, steps = 4) {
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

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`Model: ${MODEL} (Cloudflare Workers AI — free tier)\n`);
  let ok = 0;

  for (const sc of SCENARIOS) {
    const t0 = Date.now();
    try {
      const buf = await generate(sc.prompt);
      const file = path.join(OUT_DIR, `${sc.id}.jpg`);
      fs.writeFileSync(file, buf);
      ok++;
      console.log(
        `✅ ${sc.id} — ${sc.title}\n   ${Math.round(buf.length / 1024)} KB · ${((Date.now() - t0) / 1000).toFixed(1)}s`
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
