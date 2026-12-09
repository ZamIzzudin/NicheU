import {
  AgendaCategory,
  AgendaEvent,
  DailySchedule,
  SelfState,
} from '../../../shared/types';
import { Database } from '../../db/mongo';
import { env } from '../../config/env';
import { formatDateInTz, formatTimeInTz, zonedDateTime } from '../../utils/time';

/** Satu kemunculan konkret agenda pada tanggal tertentu. */
export interface AgendaOccurrence {
  eventId: string;
  title: string;
  category: AgendaCategory;
  description?: string;
  date: string; // YYYY-MM-DD
  startAt: Date;
  endAt: Date;
  fixed: boolean;
  tentative: boolean;
  recurring: boolean;
}

export class AgendaService {
  constructor(private db: Database) {}

  // ================= CRUD =================

  async create(input: {
    userId: string;
    title: string;
    category?: AgendaCategory;
    description?: string;
    startAt: Date;
    endAt: Date;
    recurrence?: { frequency: 'weekly'; byDay: number[]; until?: string };
    fixed?: boolean;
    tentative?: boolean;
    source?: AgendaEvent['source'];
  }): Promise<AgendaEvent> {
    if (input.endAt <= input.startAt) {
      throw new Error('endAt harus setelah startAt');
    }
    if (input.recurrence && input.recurrence.until) {
      const untilDate = zonedDateTime(input.recurrence.until, '23:59');
      if (untilDate < input.startAt) {
        throw new Error(`until (${input.recurrence.until}) sebelum startAt`);
      }
    }
    const event: AgendaEvent = {
      userId: input.userId,
      title: input.title.trim().slice(0, 120),
      category: input.category || 'lainnya',
      description: input.description?.slice(0, 500),
      startAt: input.startAt,
      endAt: input.endAt,
      recurrence: input.recurrence,
      fixed: input.fixed ?? true,
      tentative: input.tentative ?? false,
      source: input.source || 'agent',
      status: 'planned',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const res = await this.db.agendas.insertOne(event as any);
    return { ...event, _id: res.insertedId };
  }

  async list(
    userId: string,
    opts: { from?: Date; to?: Date; includeCancelled?: boolean } = {}
  ): Promise<AgendaEvent[]> {
    const query: Record<string, unknown> = { userId };
    if (!opts.includeCancelled) query.status = { $ne: 'cancelled' };
    if (opts.from || opts.to) {
      query.startAt = {};
      if (opts.from) (query.startAt as any).$gte = opts.from;
      if (opts.to) (query.startAt as any).$lte = opts.to;
    }
    return this.db.agendas.find(query).sort({ startAt: 1 }).toArray();
  }

  async get(userId: string, id: string): Promise<AgendaEvent | null> {
    const { ObjectId } = require('mongodb');
    try {
      return await this.db.agendas.findOne({ userId, _id: new ObjectId(id) });
    } catch {
      return null;
    }
  }

  async cancel(userId: string, id: string): Promise<boolean> {
    const { ObjectId } = require('mongodb');
    try {
      const r = await this.db.agendas.updateOne(
        { userId, _id: new ObjectId(id), status: { $ne: 'done' } },
        { $set: { status: 'cancelled', updatedAt: new Date() } }
      );
      return r.modifiedCount > 0;
    } catch {
      return false;
    }
  }

  /** Tandai agenda (kemunculan) selesai — untuk cuti, kurangi kuota. */
  async markDone(userId: string, id: string): Promise<void> {
    const event = await this.get(userId, id);
    if (!event || event.status === 'done') return;
    await this.db.agendas.updateOne(
      { _id: event._id },
      { $set: { status: 'done', updatedAt: new Date() } }
    );
    if (event.category === 'cuti' && !event.recurrence) {
      await this.useCuti(userId, 1);
    }
  }

  /**
   * Agenda yang waktunya sudah lewat → done (dipanggil scheduler tiap tick).
   * Cuti non-recurring yang selesai otomatis mengurangi kuota. Recurring
   * dibiarkan planned sampai melewati until (masih muncul minggu depan).
   */
  async sweepCompleted(userId: string): Promise<number> {
    // one-off yang sudah lewat
    const r = await this.db.agendas.updateMany(
      {
        userId,
        status: 'planned',
        recurrence: { $exists: false },
        endAt: { $lt: new Date() },
      },
      { $set: { status: 'done', updatedAt: new Date() } }
    );

    // cuti one-off yang baru selesai → kurangi kuota sekali saja.
    // Deteksi: status berubah oleh update di atas — ambil daftarnya dulu.
    const finishedCuti = await this.db.agendas
      .find({
        userId,
        category: 'cuti',
        status: 'done',
        recurrence: { $exists: false },
        cutiApplied: { $exists: false },
      })
      .toArray();
    for (const ev of finishedCuti) {
      await this.db.agendas.updateOne(
        { _id: ev._id },
        { $set: { cutiApplied: true } }
      );
      await this.useCuti(userId, 1);
    }

    // recurring yang sudah melewati until → done
    const recurring = await this.db.agendas
      .find({ userId, status: 'planned', 'recurrence.until': { $exists: true } })
      .toArray();
    let extra = 0;
    for (const ev of recurring) {
      const until = zonedDateTime(String(ev.recurrence!.until), '23:59');
      if (until < new Date()) {
        await this.db.agendas.updateOne(
          { _id: ev._id },
          { $set: { status: 'done', updatedAt: new Date() } }
        );
        extra++;
      }
    }
    return r.modifiedCount + extra;
  }

  // ================= Ekspansi occurrence =================

  /** Semua kemunculan agenda dalam rentang tanggal (recurring dihitung). */
  async occurrencesInRange(
    userId: string,
    fromISO: string,
    toISO: string
  ): Promise<AgendaOccurrence[]> {
    const events = await this.db.agendas
      .find({
        userId,
        status: { $ne: 'cancelled' },
        // events that could touch the range: start before range end
        startAt: { $lte: zonedDateTime(toISO, '23:59') },
      })
      .sort({ startAt: 1 })
      .toArray();

    const out: AgendaOccurrence[] = [];
    for (const ev of events) {
      // berhenti jika event sudah lewat range secara total
      const evEnd = ev.recurrence?.until
        ? zonedDateTime(ev.recurrence.until, '23:59')
        : new Date(ev.endAt);
      if (evEnd < zonedDateTime(fromISO, '00:00')) continue;

      if (!ev.recurrence) {
        const d = formatDateInTz(new Date(ev.startAt));
        if (d >= fromISO && d <= toISO) {
          out.push(this.toOccurrence(ev, d));
        }
        continue;
      }

      // recurring: iterasi tanggal dalam rentang, cek byDay + until + start
      const startDay = ev.recurrence.until && ev.recurrence.until < toISO ? ev.recurrence.until : toISO;
      let cursor = fromISO > formatDateInTz(new Date(ev.startAt)) ? fromISO : formatDateInTz(new Date(ev.startAt));
      while (cursor <= startDay) {
        const weekday = new Date(zonedDateTime(cursor, '12:00')).getDay();
        if (ev.recurrence.byDay.includes(weekday)) {
          out.push(this.toOccurrence(ev, cursor));
        }
        cursor = addDaysISO(cursor, 1);
      }
    }
    return out.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  }

  /** Agenda yang jatuh di tanggal tertentu (dipakai generator jadwal harian). */
  async forDate(userId: string, dateISO: string): Promise<AgendaOccurrence[]> {
    return this.occurrencesInRange(userId, dateISO, dateISO);
  }

  private toOccurrence(ev: AgendaEvent, dateISO: string): AgendaOccurrence {
    // terapkan jam dari startAt ke tanggal target — jam dibaca di ZONA WAKTU
    // APLIKASI (bukan jam lokal kontainer! di Docker default UTC, les 19:30
    // WIB tersimpan 12:30Z akan terbaca 12:30 dan merusak seluruh jadwal)
    const sHm = formatTimeInTz(new Date(ev.startAt), env.timezone);
    const eHm = formatTimeInTz(new Date(ev.endAt), env.timezone);
    const startAt = zonedDateTime(dateISO, sHm);
    let endAt = zonedDateTime(dateISO, eHm);
    if (endAt <= startAt) {
      // lintas tengah malam — geser ke besok
      endAt = new Date(endAt.getTime() + 24 * 60 * 60 * 1000);
    }
    return {
      eventId: String(ev._id),
      title: ev.title,
      category: ev.category,
      description: ev.description,
      date: dateISO,
      startAt,
      endAt,
      fixed: ev.fixed,
      tentative: ev.tentative || false,
      recurring: Boolean(ev.recurrence),
    };
  }

  // ================= Konteks prompt =================

  /** Ringkasan agenda mendatang utk konteks agent (di luar hari ini). */
  async formatUpcomingContext(userId: string, days = 14): Promise<string> {
    const todayISO = formatDateInTz();
    const toISO = addDaysISO(todayISO, days);
    const occ = await this.occurrencesInRange(userId, todayISO, toISO);
    const future = occ.filter((o) => o.date > todayISO && !o.tentative);
    const tentative = occ.filter((o) => o.date > todayISO && o.tentative);
    const selfState = await this.getSelfState(userId);

    const lines: string[] = ['Agenda kehidupanmu sendiri (bukan milik user):'];
    if (future.length) {
      lines.push('Terkonfirmasi mendatang:');
      for (const o of future.slice(0, 12)) {
        lines.push(
          `- ${o.date} ${formatTimeInTz(new Date(o.startAt), env.timezone)} ${o.title} (${o.category}${o.recurring ? ', berulang' : ''}${o.fixed ? ', PENTING' : ''})`
        );
      }
    }
    if (tentative.length) {
      lines.push('Belum pasti (menunggu kepastian):');
      for (const o of tentative.slice(0, 6)) {
        lines.push(`- ~${o.date} ${o.title} (${o.category}) — belum fix, jangan dianggap pasti`);
      }
    }
    if (selfState) {
      lines.push(
        `Sisa cuti kerja tahun ini: ${selfState.cutiDaysLeft} hari (dari ${selfState.cutiTotal})${selfState.cutiDaysLeft === 0 ? ' — HABIS, tidak bisa ambil cuti lagi tahun ini' : ''}`
      );
    }
    if (!future.length && !tentative.length && !selfState) return '';
    return lines.join('\n');
  }

  // ================= Self-state (kuota cuti dll) =================

  async getSelfState(userId: string): Promise<SelfState | null> {
    return this.db.selfStates.findOne({ userId });
  }

  async ensureSelfState(userId: string): Promise<SelfState> {
    const existing = await this.getSelfState(userId);
    if (existing) return existing;
    const year = new Date().getFullYear();
    const state: SelfState = {
      userId,
      cutiDaysLeft: 12,
      cutiTotal: 12,
      cutiYear: year,
      updatedAt: new Date(),
    };
    await this.db.selfStates.updateOne({ userId }, { $set: state }, { upsert: true });
    return state;
  }

  async useCuti(userId: string, days: number): Promise<SelfState> {
    const state = await this.ensureSelfState(userId);
    const left = Math.max(0, state.cutiDaysLeft - days);
    await this.db.selfStates.updateOne(
      { userId },
      { $set: { cutiDaysLeft: left, updatedAt: new Date() } }
    );
    return { ...state, cutiDaysLeft: left };
  }

  async addCuti(userId: string, days: number): Promise<SelfState> {
    const state = await this.ensureSelfState(userId);
    const left = state.cutiDaysLeft + days;
    await this.db.selfStates.updateOne(
      { userId },
      { $set: { cutiDaysLeft: left, updatedAt: new Date() } }
    );
    return { ...state, cutiDaysLeft: left };
  }

  // ================= Parser tanggal natural (Indonesia) =================

  /**
   * Parse tanggal natural: "sabtu depan", "12 desember", "3 hari lagi",
   * "besok", "minggu depan", "tanggal 20", "20-12-2026".
   * Mengembalikan null bila tidak dikenali (agent diminta format ulang).
   */
  parseNaturalDate(text: string | undefined, base = new Date()): Date | null {
    if (!text) return null;
    const t = text.toLowerCase().trim();
    if (!t) return null;

    // ISO langsung
    const iso = t.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12, 0, 0);

    const dayNum: Record<string, number> = {
      minggu: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4,
      jumat: 5, "jum'at": 5, sabtu: 6,
    };
    const months = [
      'januari', 'februari', 'maret', 'april', 'mei', 'juni',
      'juli', 'agustus', 'september', 'oktober', 'november', 'desember',
    ];

    // hari ini / besok / lusa / N hari lagi
    if (/hari ini/.test(t)) return dayShift(base, 0);
    if (/^besok\b|besok$/.test(t)) return dayShift(base, 1);
    if (/lusa/.test(t)) return dayShift(base, 2);
    const nDays = t.match(/(\d+)\s*hari (?:lagi|ke depan|kedepan)/);
    if (nDays) return dayShift(base, parseInt(nDays[1], 10));

    // "N minggu lagi"
    const nWeeks = t.match(/(\d+)\s*minggu (?:lagi|ke depan|kedepan)/);
    if (nWeeks) return dayShift(base, parseInt(nWeeks[1], 10) * 7);

    // nama hari (+ "depan"/"ini") — "sabtu depan" = Sabtu TERDEKAT berikutnya
    const dayMatch = t.match(/(minggu|senin|selasa|rabu|kamis|jumat|jum'at|sabtu)/);
    if (dayMatch) {
      const target = dayNum[dayMatch[1]];
      let diff = (target - base.getDay() + 7) % 7;
      if (diff === 0) diff = 7; // hari ini nama harinya → minggu depan
      return dayShift(base, diff);
    }

    // "tanggal N" / "N <bulan>" / "N <bulan> <tahun>" / "DD-MM" / "DD/MM"
    const dateNum = t.match(/tanggal\s*(\d{1,2})/);
    const monthDay = t.match(/(\d{1,2})\s+(?:januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember)\s*(\d{4})?/);
    const dm = t.match(/(\d{1,2})[-/](\d{1,2})(?:[-/](\d{4}))?/);

    let day: number | null = null;
    let month: number | null = null;
    let year = base.getFullYear();
    if (dateNum) day = parseInt(dateNum[1], 10);
    if (monthDay) {
      day = parseInt(monthDay[1], 10);
      month = months.findIndex((m) => monthDay[0].includes(m)) + 1;
      if (monthDay[2]) year = parseInt(monthDay[2], 10);
    } else if (dm) {
      day = parseInt(dm[1], 10);
      month = parseInt(dm[2], 10);
      if (dm[3]) year = parseInt(dm[3], 10);
    }
    if (day !== null && month !== null && month >= 1 && month <= 12) {
      const d = new Date(year, month - 1, day, 12, 0, 0);
      // jika sudah lewat tahun ini → tahun depan (kecuali tahun eksplisit)
      if (!monthDay?.[2] && !dm?.[3] && d < base) d.setFullYear(year + 1);
      return d;
    }
    if (day !== null) {
      // tanggal bulan ini/bulan depan
      let d = new Date(year, base.getMonth(), day, 12, 0, 0);
      if (d < base) d = new Date(year, base.getMonth() + 1, day, 12, 0, 0);
      return d;
    }

    // "bulan depan" (tanggal N bulan depan ditangkas di atas)
    if (/bulan depan/.test(t)) {
      const d = new Date(base.getFullYear(), base.getMonth() + 1, 1, 12, 0, 0);
      return d;
    }
    return null;
  }

  /** Parse durasi natural → menit: "2 jam", "90 menit", "1,5 jam". */
  parseDurationMinutes(text: string | undefined, fallback = 120): number {
    if (!text) return fallback;
    const t = text.toLowerCase();
    const hours = t.match(/(\d+(?:[.,]\d+)?)\s*(?:jam|j)/);
    if (hours) return Math.round(parseFloat(hours[1].replace(',', '.')) * 60);
    const mins = t.match(/(\d+)\s*(?:menit|mnt)/);
    if (mins) return parseInt(mins[1], 10);
    return fallback;
  }

  /** Parse rentang berulang: "tiap rabu", "setiap selasa" → byDay. */
  parseRecurrence(
    text: string | undefined,
    fallbackDay: number,
    base = new Date()
  ): { frequency: 'weekly'; byDay: number[]; until?: string } | undefined {
    if (!text) return undefined;
    const t = text.toLowerCase();
    if (!/tiap|setiap|tiap minggu|weekly|berulang/.test(t)) return undefined;
    const dayNum: Record<string, number> = {
      minggu: 0, senin: 1, selasa: 2, rabu: 3, kamis: 4,
      jumat: 5, "jum'at": 5, sabtu: 6,
    };
    // Cek nama hari via regex; buang 'minggu' yang cuma satuan waktu
    // ("selama 8 minggu") supaya tidak salah deteksi sebagai hari Minggu.
    const dayMatches = t.match(/minggu|senin|selasa|rabu|kamis|jumat|jum'at|sabtu/g) || [];
    const meaningful = dayMatches.filter(
      (dm) => !(dm === 'minggu' && /\d+\s*minggu/.test(t))
    );
    const byDay: number[] = meaningful.map((dm) => dayNum[dm]);
    if (!byDay.length) byDay.push(fallbackDay);

    // "selama N bulan/minggu" / "sampai tanggal"
    let until: string | undefined;
    const nMonths = t.match(/(\d+)\s*bulan/);
    const nWeeks = t.match(/(\d+)\s*minggu(?! ke)/);
    if (nMonths) {
      const d = new Date(base.getFullYear(), base.getMonth() + parseInt(nMonths[1], 10), base.getDate());
      until = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    } else if (nWeeks) {
      const d = dayShift(base, parseInt(nWeeks[1], 10) * 7);
      until = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    } else {
      const isoIn = t.match(/(\d{4}-\d{2}-\d{2})/);
      if (isoIn) until = isoIn[1];
    }
    return { frequency: 'weekly', byDay: [...new Set(byDay)].sort(), until };
  }
}

// ================= helpers =================

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function dayShift(base: Date, days: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  d.setHours(12, 0, 0, 0);
  return d;
}

function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days, 12, 0, 0);
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}
