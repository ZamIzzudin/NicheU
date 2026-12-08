/**
 * Klasifikasi level perhatian sebuah aktivitas — seberapa bisa Nisa
 * nge-chat SELAMA aktivitas itu berlangsung.
 *
 * - 'free' = lenggang: balas cepat & santai
 * - 'soft' = sibuk ringan: balas TELAT beberapa menit (bukan menunggu selesai)
 * - 'hard' = fokus penuh: tidak membalas sampai selesai
 *
 * Sumber utama: field `attention` dari generate LLM (siklus step-by-step).
 * Aktivitas lama / tanpa field → heuristik dari flexible + judul.
 */

export type AttentionLevel = 'free' | 'soft' | 'hard';

const HARD_RE =
  /meeting|rapat|presentasi|deadline|interview|wawancara|ujian|tes\s|les\b|kelas|konser|seminar|workshop|konsultasi|onsite|client call|pitching/;
const SOFT_RE =
  /berangkat|perjalanan|commute|transit|jalan\s?(ke|pulang)|pulang|naik\s|kereta|angkot|ojek|kerja|ngoding|coding|debug|deploy|review\s?kode|gym|olahraga|senam|bersih|beres-beres|cuci|mandi|masak|setrika|laundry|belanja|antre|urus\s|admin|bayar|transfer|bank|jemput|drum|latihan|praktik|rapat\s?tim|daily\s?stand/i;
const FREE_RE =
  /bangun|bangkit|sarapan|makan\s?(siang|malam|bareng)?|break|rehat|sejenak|kopi|ngopi|santai|senggang|rebahan|gebet|scroll|baca\s?buku|nonton|main|game|hobi|musik|dengerin|chat|iseng|jalan\s?(pagi|santai)|relaks|piknik|healing/i;

/** Normalisasi nilai attention mentah dari LLM. */
export function normalizeAttention(v: unknown): AttentionLevel | undefined {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'free' || s === 'lenggang' || s === 'relaxed' || s === 'low') return 'free';
  if (s === 'soft' || s === 'medium' || s === 'light') return 'soft';
  if (s === 'hard' || s === 'busy' || s === 'focus' || s === 'full') return 'hard';
  return undefined;
}

/** Klasifikasi final sebuah aktivitas (field attention > heuristik). */
export function classifyAttention(a: {
  title: string;
  flexible?: boolean;
  attention?: string;
}): AttentionLevel {
  const explicit = normalizeAttention(a.attention);
  if (explicit) return explicit;
  if (a.flexible === false) return 'hard';
  const t = a.title.toLowerCase();
  if (HARD_RE.test(t)) return 'hard';
  if (SOFT_RE.test(t)) return 'soft';
  if (FREE_RE.test(t)) return 'free';
  return 'soft';
}
