/**
 * test-image-gen-cf.cjs — Uji coba image generation via Cloudflare Workers AI
 * -----------------------------------------------------------------------------
 * Rute: POST /accounts/{account}/ai/run/@cf/black-forest-labs/flux-1-schnell
 * (model yang sama dengan repo referensi saurav-z/free-image-generation-api,
 * tapi dipanggil langsung via REST — tanpa perlu deploy Worker).
 *
 * Kuota: Workers AI free tier ±10.000 neuron/hari → ~ ribuan gambar/hari.
 * Output: JPEG 1024x1024 (square, umum utk foto WhatsApp).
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

// ---------- identitas visual Nisa (baseline — masih bisa disetel) ----------
const PERSONA_VISUAL = [
  'Nisa: Indonesian woman, 24 years old, warm tan skin (sawo matang), oval face,',
  'gentle warm smile, shoulder-length dark brown wavy hair (sometimes half-tied),',
  'slim build, dresses casually — soft oversized t-shirt or hoodie, jeans or long',
  'skirt, sneakers, canvas tote bag, thin silver bracelet, no heavy makeup.',
].join(' ');

// estetika: foto WhatsApp asli, bukan foto studio
const AESTHETIC = [
  'Shot on a phone camera: candid, slightly imperfect framing, natural available',
  'lighting, mild motion blur allowed — an authentic everyday social-media photo',
  'someone sends on WhatsApp. Photorealistic, natural skin texture. No text',
  'overlay, no watermark, no studio lighting, no dramatic retouching.',
].join(' ');

// ---------- 6 skenario berdasarkan dinamika project ----------
const SCENARIOS = [
  {
    id: '01-latihan-drum',
    title: 'Latihan drum di studio (minat aktif + agenda band kantor)',
    prompt: `${PERSONA_VISUAL} ${AESTHETIC} Scene: a slightly messy music practice room in Jakarta after work hours. She sits behind a drum kit mid-song, drumsticks captured in slight motion blur, hair falling loose, laughing between beats. A friend snapped this candid shot from the side. Muted warm room lighting, carpeted walls, a guitar case on the floor, her canvas tote bag and hoodie draped over an amp in the background.`,
  },
  {
    id: '02-nongkrong-cafe-teman',
    title: 'Nongkrong cafe bareng teman (aktivitas busy_soft)',
    prompt: `${PERSONA_VISUAL} ${AESTHETIC} Scene: a cozy mid-range Indonesian cafe in the evening, four young women friends hanging out around a wooden table — she is at the near side, holding her phone up showing something funny. On the table: iced kopi susu, a slice of tiramisu on a small plate, a latte, a book. Friends laughing. Warm hanging-bulb lighting, busy cafe background softly blurred. Candid, joyful, mid-conversation.`,
  },
  {
    id: '03-meja-kerja-jakarta',
    title: 'Meja kerja mobile developer Jakarta (tekanan kontrak 2027)',
    prompt: `${PERSONA_VISUAL} ${AESTHETIC} Scene: her work desk in a modern Jakarta office, seen from her own point of view (POV phone photo, no face visible — her hand enters the frame holding an iced latte). Dual monitors showing a mobile app code editor and a phone emulator, mechanical keyboard, sticky notes, a small succulent, tumbler, slightly tangled earphones. Late-afternoon window light, other colleagues blurred in the background. Authentic work-life snapshot.`,
  },
  {
    id: '04-kereta-pulang-pasuruan',
    title: 'Kereta pulang kampung ke Pasuruan (perantau, hari besar)',
    prompt: `${PERSONA_VISUAL} ${AESTHETIC} Scene: inside an Indonesian intercity economy-class train cabin during golden hour. She sits by the window seat, leaning her head lightly against the glass, peaceful tired smile, tote bag on her lap. Through the window: East Javanese countryside — rice fields and distant hills glowing orange. Soft reflection of her face on the window glass. A quiet, nostalgic going-home-for-the-holidays photo.`,
  },
  {
    id: '05-konser-rock',
    title: 'Konser rock (resonansi memori OOR "bareng kamu")',
    prompt: `${AESTHETIC} Scene: a live rock concert shot from within the crowd on a phone — raised hands and phone lights in the foreground silhouettes, distant stage with a drummer and vocalist under purple and blue spotlights, light haze from smoke machines, slightly grainy low-light photo with motion blur, euphoric energy. No recognizable real people or band logos — generic rock concert.`,
  },
  {
    id: '06-baca-buku-cafe',
    title: 'Baca novel Leila S. Chudori di cafe (minat baca)',
    prompt: `${PERSONA_VISUAL} ${AESTHETIC} Scene: a quiet cafe corner table by a big window in the afternoon. She is absorbed in reading an Indonesian literary novel with a plain green cover, one hand holding her chin, iced kopi susu with melting ice and a bookmark beside it. Soft daylight through the window, plants and bookshelf blurred in the background. A calm, introverted moment — candid taken from across the table.`,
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
