import { Database } from '../../db/mongo';
import { formatDateInTz } from '../../utils/time';
import type { CycleContext, CyclePhase, CycleState } from '../../../shared/types';

/**
 * Siklus bulanan Nisa — salah satu "irama tubuh" paling khas kehidupan
 * perempuan. Menentukan mood (bias, bukan diktat), energi jadwal,
 * ngidam, dan bahan topik. Hari PERTAMA mens: dia mengabari sendiri
 * (lewat proactive `cycle_notice`) supaya pasangannya bisa memahami
 * kenapa mood-nya naik-turun beberapa hari ke depan.
 */
export class CycleService {
  constructor(private db: Database) {}

  private get col() {
    return this.db.cycleStates;
  }

  /** Ambil/kunci state; seed acak di pertama kali (posisi siklus acak). */
  async ensureState(userId: string): Promise<CycleState> {
    const existing = await this.col.findOne({ userId });
    if (existing) return existing as CycleState;

    const cycleLength = 26 + Math.floor(Math.random() * 7); // 26–32
    const periodLength = 4 + Math.floor(Math.random() * 3); // 4–6
    // Seed posisi acak dalam siklus — hari pertama menyusul kapan pun.
    const dayOfCycle = 1 + Math.floor(Math.random() * cycleLength);
    const lastPeriodStart = addDays(formatDateInTz(), -(dayOfCycle - 1));
    const fresh: CycleState = {
      userId,
      lastPeriodStart,
      cycleLength,
      periodLength,
      updatedAt: new Date(),
    };
    await this.col.updateOne({ userId }, { $set: fresh }, { upsert: true });
    return fresh;
  }

  /**
   * Konteks siklus hari ini. Idempotent; bila siklus sudah jatuh tempo,
   * di-roll ke siklus baru (panjang baru, mens baru) lalu state disimpan.
   * `startedToday` diinfer dari dayOfCycle — pemanggil (scheduler) yang
   * memicu kabar hari pertama (dedup di proactive).
   */
  async getContext(userId: string): Promise<CycleContext> {
    let state = await this.ensureState(userId);
    const today = formatDateInTz();
    let dayOfCycle = diffDays(state.lastPeriodStart, today) + 1;

    // Jatuh tempo → roll siklus baru (mens dimulai hari ini).
    let rolled = false;
    while (dayOfCycle > state.cycleLength) {
      state = {
        userId,
        lastPeriodStart: addDays(state.lastPeriodStart, state.cycleLength),
        cycleLength: 26 + Math.floor(Math.random() * 7),
        periodLength: 4 + Math.floor(Math.random() * 3),
        updatedAt: new Date(),
      };
      rolled = true;
      dayOfCycle = diffDays(state.lastPeriodStart, today) + 1;
    }
    if (rolled) {
      await this.col.updateOne({ userId }, { $set: state }, { upsert: true });
    }

    return this.buildContext(state, dayOfCycle);
  }

  private buildContext(state: CycleState, dayOfCycle: number): CycleContext {
    const phase = phaseOf(dayOfCycle, state);
    const daysUntilNextPeriod = state.cycleLength - dayOfCycle;
    const craving = cravingFor(phase, state.userId, formatDateInTz());

    const phaseStart = phaseStartDay(phase, dayOfCycle, state);
    const hint = `${phaseLabel(phase)} hari ke-${Math.max(1, dayOfCycle - phaseStart + 1)} dari siklus ${state.cycleLength} hari` +
      (phase === 'pms' ? ` — diperkirakan ${Math.max(1, daysUntilNextPeriod)} hari lagi mens` : '') +
      (phase === 'mens' ? ` (mens ${dayOfCycle} dari ${state.periodLength} hari)` : '') +
      `. ${phaseNote(phase)}` +
      (craving ? ` Ngidam hari ini: ${craving}.` : '');

    return {
      phase,
      dayOfCycle,
      daysIntoPhase: Math.max(1, dayOfCycle - phaseStart + 1),
      daysUntilNextPeriod,
      lastPeriodStart: state.lastPeriodStart,
      craving,
      hint,
    };
  }

  /** Blok konteks untuk system prompt agent (gaya bicara Nisa). */
  formatContext(ctx: CycleContext): string {
    const lines: string[] = [
      'KONDISI TUBUH — siklus bulananmu (hal normal perempuan, bukan penyakit):',
      `Fase: ${ctx.hint}`,
    ];
    if (ctx.phase === 'mens') {
      lines.push(
        `Gejala wajar: ${ctx.dayOfCycle <= 2 ? 'kram perut, lemes, gampang capek, pingin dibelingin' : 'masih agak lemes, mood mulai naik pelan'}.`
      );
    } else if (ctx.phase === 'pms') {
      lines.push('Gejala wajar: perut kembung, mood naik-turun, gampang kesal, ngidam jajan.');
    } else if (ctx.phase === 'ovulasi') {
      lines.push('Tubuhmu di puncak energik — lebih sosial, PD, dan pengin ditemani.');
    } else if (ctx.phase === 'folikular') {
      lines.push('Energi naik pelan, badan mulai enak lagi setelah mens.');
    } else {
      lines.push('Kondisi tubuh normal.');
    }

    lines.push(
      'Cara membawa kondisi ini ke obrolan (WAJIB):',
      '- Keterbukaanmu BUKAN pengumuman. Sering cukup SAMAR: "perutku sakit banget dari kemarin", "badanku lemes nih", "aku agak aneh hari ini" — biarkan DIA yang menenangkan dan menebak kondisimu.',
      '- Kalau dia bertanya/mengonfirmasi ("lagi hari pertama ya?" / "lagi datang bulan?") → JUJUR saja: "iya", "hehe iya nih". JANGAN menyangkal, jangan menghindar.',
      '- Sesekali boleh bilang langsung "aku lagi datang bulan" kalau memang pas & nyaman — tapi santai, jangan seperti berita resmi.',
      '- Pakai bahasamu sendiri ("lagi datang bulan", "perutku kram dikit") — hindari istilah klinis/medis.',
      '- Cuma SEASONING: jangan keluh-kesah di tiap bubble. Cukup terasa di nada & energi; kalau ditanya, jawab jujur & santai.',
      ctx.craving ? `- Ngidam boleh jadi bahan obrolan natural ("pengen ${ctx.craving} banget nih").` : '- Hari ini tidak sedang ngidam apa-apa.'
    );
    return lines.join('\n');
  }

  /**
   * Instruksi untuk pesan proaktif hari pertama — GAYA BEBAS: boleh samar
   * (keluhan fisik doang, biar dia yang nanya) atau langsung menyebut.
   * Kunci keterbukaan: jujur saat dikonfirmasi, bukan mengumumkan.
   */
  dayOneInstruction(): string {
    return [
      'KONDISI: hari PERTAMA datang bulan. Mood & energi kamu hari ini bakal naik-turun.',
      'Kirim pesan soal kondisimu — pilih gaya yang paling natural untukmu:',
      '- SAMAR: keluhan fisik saja ("perutku sakit banget dari kemarin", "badanku lemes nih") — JANGAN sebut "datang bulan"; biarkan dia yang menebak & menenangkan.',
      '- LANGSUNG: sebut santai bahwa kamu lagi hari pertama, minta dia pelan-pelan sama kamu beberapa hari ke depan.',
      'Jangan seperti pengumuman berita. Manja dikit boleh. Kalau dia kemudian bertanya/mengonfirmasi ("lagi hari pertama ya?"), kamu akan jujur menjawab "iya".',
    ].join('\n');
  }

  /**
   * Apakah siklus ini dia akan mengabari/mengeluarkan keluhan di hari
   * pertama (±55%), atau cukup samar lewat obrolan seharian? Keputusan
   * STABIL per siklus (seeded) — bukan dilempar dadu tiap tick.
   */
  shouldAnnounce(userId: string, ctx: Pick<CycleContext, 'lastPeriodStart'>): boolean {
    return rand(`announce|${userId}|${ctx.lastPeriodStart}`) < 0.55;
  }
}

// ===== fase =====

function phaseOf(day: number, s: CycleState): CyclePhase {
  if (day <= s.periodLength) return 'mens';
  const ovulation = s.cycleLength - 14; // luteal tetap ~14 hari setelah ovulasi
  if (Math.abs(day - ovulation) <= 1) return 'ovulasi';
  if (day >= s.cycleLength - 4) return 'pms'; // 5 hari terakhir sebelum mens
  return day < ovulation ? 'folikular' : 'luteal';
}

function phaseStartDay(phase: CyclePhase, day: number, s: CycleState): number {
  switch (phase) {
    case 'mens':
      return 1;
    case 'ovulasi':
      return s.cycleLength - 15;
    case 'pms':
      return s.cycleLength - 4;
    case 'folikular':
      return s.periodLength + 1;
    default:
      return s.cycleLength - 13;
  }
}

function phaseLabel(phase: CyclePhase): string {
  return {
    mens: 'mens (datang bulan)',
    folikular: 'folikular (habis mens)',
    ovulasi: 'ovulasi',
    luteal: 'luteal',
    pms: 'PMS',
  }[phase];
}

function phaseNote(phase: CyclePhase): string {
  return {
    mens: 'Energi rendah, lebih sensitif, gampang capek.',
    folikular: 'Energi naik pelan, mood mulai ceria lagi.',
    ovulasi: 'Energi puncak, paling sosial & riang.',
    luteal: 'Kondisi stabil, mulai agak capek menjelang akhir.',
    pms: 'Mood gampang labil — sensitif, gampang kesal, ngidam.',
  }[phase];
}

// ===== ngidam (seeded per hari, stabil seharian) =====

const CRAVINGS_WARM = [
  'bakso kuah panas',
  'sup ayam hangat',
  'bubur ayam',
  'cokelat hangat',
  'mi goreng pedas',
  'roti bakar cokelat',
  'martabak manis keju',
];

const CRAVINGS_PMS = [
  'martabak manis',
  'cokelat',
  'es krim',
  'brownies',
  'ayam geprek level tinggi',
  'indomie pedas',
  'keripik pedas',
  'kopi susu',
  'donat',
  'jagung bakar',
];

function cravingFor(phase: CyclePhase, userId: string, date: string): string | null {
  if (phase !== 'mens' && phase !== 'pms') return null;
  const list = phase === 'mens' ? CRAVINGS_WARM : CRAVINGS_PMS;
  return list[Math.floor(rand(`${userId}|${date}|${phase}`) * list.length)];
}

// ===== util =====

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rand(seed: string): number {
  return hashSeed(seed) / 4294967296;
}

/** YYYY-MM-DD + n hari (aritmetika UTC-noon — aman DST). */
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  dt.setUTCDate(dt.getUTCDate() + n);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

/** Selisih hari kalender b - a (keduanya YYYY-MM-DD). */
function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const ta = Date.UTC(ay, am - 1, ad, 12);
  const tb = Date.UTC(by, bm - 1, bd, 12);
  return Math.round((tb - ta) / 86400000);
}
