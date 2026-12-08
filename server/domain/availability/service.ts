import { Database } from '../../db/mongo';
import { env } from '../../config/env';
import { AvailabilityInfo, DailySchedule } from '../../../shared/types';
import { formatDateInTz, formatTimeInTz, zonedDateTime } from '../../utils/time';
import { classifyAttention } from '../../utils/attention';

/**
 * KEHIDUPAN NYATA — ketersediaan Nisa.
 *
 * Prinsip: Nisa bukan API yang selalu 200. Level perhatian per aktivitas
 * (field `attention`, siklus jadwal step-by-step) menentukan gaya membalas:
 *
 * - 'free' (lenggang) → status 'free': balas SEKARANG, santai (makan siang,
 *   sampai tujuan & rehat, rebahan) — obrolan mengalir penuh.
 * - 'soft' (sibuk ringan) → status 'busy_soft': obrolan TETAP mengalir
 *   seperti biasa (bukan menunggu selesai!) — hanya balasan datang dengan
 *   jeda acak "kadang cepat kadang lama" (1–20 menit). Tidak ada pamit,
 *   tidak ada jendela tutup; dia hanya sesekali lirik HP di sela aktivitas.
 * - 'hard' (fokus penuh: meeting/les/konser) → status 'busy_hard': 5 menit
 *   pertama masih sempat ack pendek ("lagi meeting nih, nanti aku bales"),
 *   lalu benar-benar tidak membalas sampai selesai + jeda realistis.
 * - jam tidur (quiet hours) → asleep: dibalas begitu bangun.
 *
 * Aktivitas lama tanpa field attention diklasifikasi dari flexible/judul
 * (server/utils/attention.ts).
 */
export class AvailabilityService {
  constructor(private db: Database) {}

  /**
   * Ketersediaan SEKARANG. `schedule` opsional (bot/scheduler sudah punya
   * jadwal hari ini — hindari query ganda); kalau tidak diberikan, ambil
   * sendiri dari koleksi schedules.
   */
  async checkNow(
    userId: string,
    schedule?: DailySchedule | null
  ): Promise<AvailabilityInfo> {
    const sched = schedule !== undefined ? schedule : await this.getTodaySchedule(userId);
    const now = Date.now();

    if (sched) {
      // Aktivitas yang sedang berlangsung menurut WAKTU (bukan status —
      // status hanya diperbarui tiap tick 30 detik).
      const ongoing = sched.activities
        .filter((a) => {
          const s = new Date(a.startAt).getTime();
          const e = new Date(a.endAt).getTime();
          return now >= s && now < e;
        })
        .sort((a, b) => {
          // Prioritas: yang attention-nya paling menuntut dulu
          // (hard > soft > free), lalu yang paling lama.
          const rank = (x: typeof a) => {
            const att = classifyAttention(x);
            return att === 'hard' ? 0 : att === 'soft' ? 1 : 2;
          };
          const ra = rank(a);
          const rb = rank(b);
          if (ra !== rb) return ra - rb;
          return new Date(b.endAt).getTime() - new Date(a.endAt).getTime();
        });

      if (ongoing.length) {
        const a = ongoing[0];
        const att = classifyAttention(a);
        const endsAt = new Date(a.endAt);
        if (att === 'free') {
          // Lenggang: dia ADA untuk user — balas langsung, obrolan penuh.
          return {
            status: 'free' as const,
            activity: {
              id: a.id,
              title: a.title,
              startsAt: new Date(a.startAt),
              endsAt,
              flexible: a.flexible !== false,
            },
            freeAt: undefined,
            reason: `lagi ${a.title} — senggang, bisa chat santai`,
          };
        }
        const hard = att === 'hard';
        return {
          status: hard ? 'busy_hard' : 'busy_soft',
          activity: {
            id: a.id,
            title: a.title,
            startsAt: new Date(a.startAt),
            endsAt,
            flexible: a.flexible !== false,
          },
          freeAt: hard ? endsAt : undefined,
          reason: hard
            ? `sedang ${a.title} (tidak bisa diganggu) sampai ${formatTimeInTz(endsAt)}`
            : `sedang ${a.title} — balesan datang dengan jeda (kadang cepat kadang lama)`,
        };
      }
    }

    // Jam tidur — lintas tengah malam (mis. 23:30–06:30).
    if (env.enableQuietHours && this.isSleepTime()) {
      const wake = this.wakeTimeToday();
      return {
        status: 'asleep',
        freeAt: wake,
        reason: `sedang tidur — bangun sekitar ${formatTimeInTz(wake)}`,
      };
    }

    // UJUNG MALAM: aktivitas terakhir hari ini sudah selesai → dia sudah
    // beristirahat. Menutup celah antara akhir jadwal (mis. "Persiapan
    // tidur" tamat 23:00) dan mulai quiet hours (23:30) yang membuat dia
    // dianggap "free" dan membalas instan larut malam.
    if (
      sched &&
      sched.activities.length &&
      this.endsAtNight(sched)
    ) {
      const lastEnd = sched.activities.reduce(
        (mx, a) => Math.max(mx, new Date(a.endAt).getTime()),
        0
      );
      if (Date.now() > lastEnd + 30_000) {
        const wake = this.wakeTimeToday();
        return {
          status: 'asleep',
          freeAt: wake,
          reason: `sudah istirahat — harinya sudah tamat (bangun sekitar ${formatTimeInTz(wake)})`,
        };
      }
    }

    return { status: 'free', reason: 'bebas' };
  }

  /**
   * Pesan user datang saat Nisa tidak tersedia → masuk antrean.
   * Satu antrean per user; pesan baru menumpuk di antrean yang sama.
   * dueAt selalu yang PALING AWAL (antrean lama vs hitungan baru).
   */
  async queueReply(
    userId: string,
    info: AvailabilityInfo,
    text: string,
    opts: { afterFarewell?: boolean } = {}
  ): Promise<void> {
    const dueAt = this.dueFor(info, new Date(), opts.afterFarewell === true);
    const now = new Date();

    const existing = await this.db.pendingReplies.findOne({
      userId,
      status: { $in: ['queued' as const, 'processing' as const] },
    });

    if (existing) {
      const keepDue = existing.dueAt < dueAt ? existing.dueAt : dueAt;
      await this.db.pendingReplies.updateOne(
        { _id: existing._id },
        {
          $push: { texts: text },
          $set: {
            lastMessageAt: now,
            dueAt: keepDue,
            updatedAt: now,
            // info terbaru (mis. agenda ganti lebih panjang) tetap dicatat
            reason: info.reason === 'bebas' ? existing.reason : info.status,
            activityTitle:
              info.activity?.title || existing.activityTitle,
            afterFarewell: opts.afterFarewell === true || existing.afterFarewell === true,
          },
        }
      );
      return;
    }

    await this.db.pendingReplies.insertOne({
      userId,
      reason: info.status,
      activityTitle: info.activity?.title,
      afterFarewell: opts.afterFarewell === true,
      texts: [text],
      queuedAt: now,
      lastMessageAt: now,
      dueAt,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    });
    console.log(
      `🕒 [availability] pesan diantrekan (${info.status}${info.activity ? `: ${info.activity.title}` : ''}) — balas ${formatTimeInTz(dueAt)}`
    );
  }

  /**
   * PRINSIP "BACA SEKALIGUS": pesan baru datang saat Nisa SUDAH senggang,
   * tapi masih ada pesan lama yang belum sempat dia baca (antrean
   * menunggu). Manusia membaca semua yang belum terbaca SEKALIGUS — jadi
   * jangan balas pesan baru duluan: gabungkan ke antrean lama dan tarik
   * waktunya ke SEKARANG.
   *
   * Return true kalau teks terserap ke antrean (pemanggal cukup return —
   * balasan menyusul lewat tick, membaca SEMUA pesan sebagai satu
   * kelompok). Return false kalau tidak ada antrean → pemanggil balas
   * normal.
   *
   * Keamanan: processDue me-re-gate saat fire — kalau sampai saatnya dia
   * ternyata makin sibuk / tidur, antrean digeser (teks lama+baru tetap
   * satu kelompok, tetap dibaca sekaligus saat benar-benar sempat).
   */
  async absorbUnread(userId: string, text: string): Promise<boolean> {
    try {
      const existing = await this.db.pendingReplies.findOne({
        userId,
        status: { $in: ['queued' as const, 'processing' as const] },
      });
      if (!existing) return false;

      const now = new Date();
      await this.db.pendingReplies.updateOne(
        { _id: existing._id },
        {
          $push: { texts: text },
          $set: {
            lastMessageAt: now,
            // senggang sekarang → semua yang belum terbaca dibaca SEKARANG
            dueAt: now,
            updatedAt: now,
          },
        }
      );
      console.log(
        `📖 [availability] senggang — ${existing.texts.length + 1} pesan belum terbaca digabung, dibaca sekaligus sekarang`
      );
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Kuras antrean yang jatuh tempo. Kalau saat jatuh tempo dia TERNYATA
   * sibuk lagi (agenda berikutnya) atau sudah tidur → antrean digeser,
   * bukan dipaksa. `fire` memicu generasi balasan (gabungan semua pesan).
   */
  async processDue(
    userId: string,
    fire: (userId: string, texts: string[], lateContext: string) => Promise<boolean>
  ): Promise<number> {
    // Recovery: klaim 'processing' yang macet (crash di tengah fire) > 10 menit
    // → kembalikan ke antrean. Tanpa ini dok itu diam selamanya (claim query
    // hanya mencari 'queued') dan pesan di dalamnya hilang.
    try {
      await this.db.pendingReplies.updateMany(
        {
          userId,
          status: 'processing' as const,
          updatedAt: { $lt: new Date(Date.now() - 10 * 60_000) },
        },
        { $set: { status: 'queued' as const, dueAt: new Date(), updatedAt: new Date() } }
      );
    } catch { /* optional */ }

    const doc = await this.db.pendingReplies.findOneAndUpdate(
      { userId, status: 'queued' as const, dueAt: { $lte: new Date() } },
      { $set: { status: 'processing' as const, updatedAt: new Date() } },
      { sort: { dueAt: 1 }, returnDocument: 'after' }
    );
    const claimed: any = (doc as any)?.value !== undefined ? (doc as any).value : doc;
    if (!claimed || !claimed._id) return 0;

    const info = await this.checkNow(userId).catch(() => null);

    // Masih ada agenda penting / sudah tidur → geser, jangan ganggu hidupnya.
    if (info && (info.status === 'busy_hard' || info.status === 'asleep')) {
      await this.db.pendingReplies.updateOne(
        { _id: claimed._id },
        {
          $set: {
            status: 'queued' as const,
            dueAt: this.dueFor(info, new Date()),
            reason: info.status,
            activityTitle: info.activity?.title || claimed.activityTitle,
            updatedAt: new Date(),
          },
        }
      );
      return 0;
    }

    const lateContext = this.lateContextFor(claimed, info);
    let ok = false;
    try {
      ok = await fire(userId, claimed.texts || [], lateContext);
    } catch (err) {
      console.warn('availability fire error:', (err as Error)?.message || err);
    }

    await this.db.pendingReplies.updateOne(
      { _id: claimed._id },
      {
        $set: ok
          ? {
              // pesan baru masuk SELAMA fire → antrean kembali queued
              // (teks itu belum dibalas — jangan ikut ditandai done)
              ...(await this.hasNewTexts(userId, claimed)
                ? { status: 'queued' as const, dueAt: new Date(Date.now() + 2 * 60_000), updatedAt: new Date() }
                : { status: 'done' as const, firedAt: new Date(), updatedAt: new Date() }),
            }
          : {
              // gagal kirim (bot mati?) → coba lagi tick berikutnya
              status: 'queued' as const,
              dueAt: new Date(Date.now() + 5 * 60_000),
              updatedAt: new Date(),
            },
      }
    );
    return ok ? 1 : 0;
  }

  /** True kalau antrean menerima pesan baru SETELAH klaim (race fire).
   *  Deteksi utama: jumlah teks bertambah (robust — dua event bisa terjadi
   *  di milidetik yang sama sehingga lastMessageAt tidak terlihat naik). */
  private async hasNewTexts(userId: string, claimed: any): Promise<boolean> {
    try {
      const cur = claimed?._id
        ? await this.db.pendingReplies.findOne({ _id: claimed._id })
        : await this.db.pendingReplies.findOne({ userId, status: 'processing' as const });
      if (!cur) return false;
      const claimedLen = (claimed.texts || []).length;
      const curLen = (cur.texts || []).length;
      if (curLen > claimedLen) return true;
      const ref = claimed.lastMessageAt || claimed.queuedAt;
      return new Date(cur.lastMessageAt || cur.queuedAt).getTime() > new Date(ref).getTime();
    } catch {
      return false;
    }
  }

  /** Status untuk UI dashboard. */
  async statusFor(userId: string): Promise<
    AvailabilityInfo & { queued: { count: number; dueAt?: Date } | null }
  > {
    const info = await this.checkNow(userId);
    const pending = await this.db.pendingReplies.findOne({
      userId,
      status: { $in: ['queued' as const, 'processing' as const] },
    });
    return {
      ...info,
      queued: pending
        ? { count: (pending.texts || []).length, dueAt: pending.dueAt }
        : null,
    };
  }

  /** Catatan sistem untuk turn balasan yang datang terlambat. */
  lateContextFor(
    claimed: { reason: string; activityTitle?: string; queuedAt: Date; texts: string[] },
    info: AvailabilityInfo | null
  ): string {
    const now = new Date();
    const jam = formatTimeInTz(now);
    const n = (claimed.texts || []).length;
    const plural = n > 1 ? `${n} pesan` : 'pesan';
    const sejak = formatTimeInTz(new Date(claimed.queuedAt));

    if (claimed.reason === 'asleep' || info?.status === 'asleep') {
      return (
        `[KONTEKS KEHIDUPAN — pesan user datang sekitar ${sejak} saat kamu sudah tidur. Sekarang jam ${jam}, kamu baru bangun dan baru buka HP. ` +
        `Ada ${plural} yang belum kamu baca. WAJIB balas seperti orang yang baru bangun: sapa dulu dengan natural (masih senja/pagi), sebut singkat kalau kamu baru bangun/lihat HP, lalu tanggapi isi ${plural} itu. Jangan minta maaf berlebihan — orang pacaran biasa begini.]`
      );
    }

    const what = claimed.activityTitle || 'aktivitasmu';
    if (claimed.reason === 'busy_soft' || claimed.reason === 'agenda_soft') {
      // Sibuk ringan: dia BARU sempat lirik HP di sela aktivitas — balasan
      // datang menit-menit kemudian, tapi obrolan tetap mengalir normal.
      // (afterFarewell untuk soft tidak dipakai lagi; guard lama diabaikan.)
      return (
        `[KONTEKS KEHIDUPAN — kamu sedang ${what} jadi HP baru kamu buka sekarang (jam ${jam}). ${plural} user datang sekitar ${sejak}. ` +
        `Balas seperti biasa — obrolan tetap mengalir, boleh langsung bales isi pesannya. Cukup sekali menyebut singkat kamu baru sempat bales karena ${what} (sebentaran aja, TANPA minta maaf berlebihan), lalu lanjut ngobrol santai. JANGAN seolah baru pulang dari agenda besar.]`
      );
    }

    // busy_hard — dua rasa: setelah ack (janji "nanti aku bales") atau tanpa ack
    if ((claimed as any).afterFarewell) {
      return (
        `[KONTEKS KEHIDUPAN — kamu sudah bilang ke dia sebelum fokus: "lagi ${what}, nanti aku bales" (${what}). Sekarang ${what} sudah kelar dan kamu baru buka HP — jam ${jam}. ` +
        `TEPATI janji itu: kabari kamu udah selesai + tanggapi ${plural} dia (sekitar ${sejak}). Cerita sedikit rasanya/kejadian kecil — seperti orang yang menepati janji, bukan asisten.]`
      );
    }
    return (
      `[KONTEKS KEHIDUPAN — kamu BARU selesai ${what} (sekitar jam ${jam} ini) dan baru buka HP. ${plural} user datang selama kamu sibuk, sejak ${sejak}. ` +
      `WAJIB balas seperti orang yang baru kelar ${what}: sampaikan singkat kamu baru selesai (cerita 1-2 kalimat maksimal, mis. rasanya, kejadian kecil), lalu tanggapi isi pesannya dengan sungguh-sungguh. Jangan minta maaf berlebihan — cukup "baru sempat bales" natural.]`
    );
  }

  // ---------- internal ----------

  /**
   * JENDELA ACK untuk agenda sungguhan (busy_hard): 5 menit pertama dia
   * masih sempat melirik HP — kirim ack pendek ("lagi meeting nih, nanti
   * aku bales ya") SEKALI per aktivitas, lalu benar-benar fokus sampai
   * selesai. Setelah jendela / sudah ack → phase 'closed' (antre diam-diam).
   *
   * (Konsep lama "jendela + pamit" untuk busy_soft DIHAPUS: sibuk ringan
   * tidak menahan obrolan — balasan hanya datang dengan jeda acak.)
   */
  async busyAckWindow(
    userId: string,
    info: AvailabilityInfo
  ): Promise<{ phase: 'open' | 'closed'; context: string }> {
    if (info.status !== 'busy_hard' || !info.activity) {
      return { phase: 'closed', context: '' };
    }
    const WINDOW_MS = 5 * 60_000; // 5 menit pertama masih sempat ack
    const metaId = `avail:ackwindow:${userId}`;
    const act = info.activity;
    const now = Date.now();

    let state: { activityId: string; ackedAt?: string } | undefined;
    try {
      const doc = await this.db.meta.findOne({ _id: metaId } as any);
      state = (doc as any)?.value;
    } catch { /* optional */ }

    if (!state || state.activityId !== act.id) {
      state = { activityId: act.id };
      try {
        await this.db.meta.updateOne(
          { _id: metaId } as any,
          { $set: { value: state } },
          { upsert: true }
        );
      } catch { /* optional */ }
    }

    // sudah ack untuk aktivitas ini → benar-benar fokus
    if (state.ackedAt) return { phase: 'closed', context: '' };

    const start = new Date(act.startsAt).getTime();
    if (now < start + WINDOW_MS) {
      return {
        phase: 'open',
        context: '',
      };
    }
    return { phase: 'closed', context: '' };
  }

  /** Tandai ack sudah terkirim untuk aktivitas ini. */
  async markFarewell(userId: string): Promise<void> {
    const metaId = `avail:ackwindow:${userId}`;
    try {
      const doc = await this.db.meta.findOne({ _id: metaId } as any);
      const state = ((doc as any)?.value || {}) as Record<string, any>;
      await this.db.meta.updateOne(
        { _id: metaId } as any,
        { $set: { value: { ...state, ackedAt: new Date().toISOString() } } },
        { upsert: true }
      );
    } catch { /* optional */ }
  }

  private dueFor(info: AvailabilityInfo, now: Date, afterFarewell = false): Date {
    if (info.status === 'busy_hard' && info.activity) {
      // selesai + jeda realistis kumpul barang / pamit guru les.
      // (Jika ack sudah dikirim, user sudah tahu dia nanti dibalas.)
      const end = new Date(info.activity.endsAt).getTime();
      return new Date(end + this.rand(2, 7) * 60_000);
    }
    if (info.status === 'busy_soft') {
      // Sibuk ringan TIDAK menahan obrolan — dia masih melirik HP di sela
      // aktivitas, hanya balasannya datang dengan jeda acak "kadang cepat
      // kadang lama" (bukan menunggu aktivitas selesai!):
      //   50% cepat (1-4 mnt) · 35% sedang (5-12 mnt) · 15% lama (12-20 mnt)
      const roll = Math.random();
      const delayMin =
        roll < 0.5 ? this.rand(1, 4) : roll < 0.85 ? this.rand(5, 12) : this.rand(12, 20);
      return new Date(now.getTime() + delayMin * 60_000);
    }
    if (info.status === 'asleep' && info.freeAt) {
      // bangun + jeda cuci muka/buka HP
      return new Date(new Date(info.freeAt).getTime() + this.rand(1, 12) * 60_000);
    }
    return new Date(now.getTime() + 60_000);
  }

  private async getTodaySchedule(userId: string): Promise<DailySchedule | null> {
    const date = formatDateInTz(new Date(), env.timezone);
    return this.db.schedules.findOne({ userId, date });
  }

  /** Hari ini sah dianggap berakhir di malam hari (jadwal normal 05:45–23:00)?
   *  Menjaga agar jadwal degenerate (berakhir siang) tidak dianggap
   *  "dia sudah tidur" sepanjang sisa hari. */
  private endsAtNight(sched: DailySchedule): boolean {
    let lastEnd = 0;
    for (const a of sched.activities) lastEnd = Math.max(lastEnd, new Date(a.endAt).getTime());
    if (!lastEnd) return false;
    const hhmm = formatTimeInTz(new Date(lastEnd), env.timezone);
    const hour = Number(hhmm.split(':')[0]);
    return hour >= 20 || hour < 5; // tamat malam / lewat tengah malam
  }

  private isSleepTime(): boolean {
    const nowMin = this.minutesNow();
    const start = this.parseHHMM(env.quietHoursStart);
    const end = this.parseHHMM(env.quietHoursEnd);
    if (start === null || end === null) return false;
    if (start === end) return false;
    if (start > end) return nowMin >= start || nowMin < end; // lintas tengah malam
    return nowMin >= start && nowMin < end;
  }

  private wakeTimeToday(): Date {
    const date = formatDateInTz(new Date(), env.timezone);
    const end = this.parseHHMM(env.quietHoursEnd);
    const hh = end === null ? 6 : Math.floor(end / 60);
    const mm = end === null ? 30 : end % 60;
    const wake = zonedDateTime(date, `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    if (wake.getTime() <= Date.now()) {
      // sudah lewat jam bangun hari ini (mis. sekarang 04:00, bangun 06:30) →
      // wake hari ini masih depan; kalau sudah lewat, berarti besok.
      const tomorrow = new Date(wake.getTime() + 24 * 60 * 60 * 1000);
      return tomorrow;
    }
    return wake;
  }

  private minutesNow(): number {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: env.timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const h = Number(parts.find((p) => p.type === 'hour')?.value || 0);
    const m = Number(parts.find((p) => p.type === 'minute')?.value || 0);
    return h * 60 + m;
  }

  private parseHHMM(s: string): number | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec((s || '').trim());
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  private rand(min: number, max: number): number {
    return min + Math.floor(Math.random() * (max - min + 1));
  }
}
