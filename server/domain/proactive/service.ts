import { CycleContext, DailyMood, PersonaProfile, ProactiveMessage } from '../../../shared/types';
import { Client } from '../../core/client';
import { Database } from '../../db/mongo';
import { env } from '../../config/env';
import { buildClockContext, isWithinQuietHours } from '../../utils/time';
import { ScheduleService } from '../schedule/service';
import { MoodService } from '../mood/service';
import { ConversationService } from '../conversation/service';
import { MemoryService } from '../memory/service';
import { UserStateService } from '../state/service';

export type OutboundSender = (userId: string, text: string) => Promise<void>;

const LAST_SENT_META_KEY = 'proactive:lastSentAt';

export class ProactiveService {
  private lastSentAt = 0;
  private sending = false;

  constructor(
    private db: Database,
    private client: Client,
    private scheduleService: ScheduleService,
    private moodService?: MoodService,
    private conversationService?: ConversationService,
    private memoryService?: MemoryService,
    private userStateService?: UserStateService,
    private topicService?: { freshTopic: (userId: string) => Promise<any>; markUsed: (ids: string[]) => Promise<void> },
    private dramaService?: { activeContext: (userId: string) => Promise<string>; activeIds?: (userId: string) => Promise<string[]>; markDiscussed?: (ids: string[]) => Promise<void>; markDiscussedIfReferenced?: (userId: string, text: string) => Promise<number>; openLoopContext?: (userId: string) => Promise<string>; friendContext?: (userId: string, persona: PersonaProfile | null) => Promise<string> },
    private availabilityService?: { checkNow: (userId: string) => Promise<{ status: string; reason: string; freeAt?: Date; activity?: { title: string; endsAt: Date } }> },
    private weatherService?: { context: () => Promise<string> },
    private cycleService?: {
      getContext: (userId: string) => Promise<CycleContext>;
      formatContext: (ctx: CycleContext) => string;
      dayOneInstruction: () => string;
    }
  ) {}

  async init(): Promise<void> {
    try {
      const row = await this.db.meta.findOne({ _id: LAST_SENT_META_KEY } as any);
      const value = Number((row as any)?.value || 0);
      if (value > 0) this.lastSentAt = value;
    } catch {
      // ignore
    }
    // Cancel huge backlog from previous crashes/restarts
    await this.cancelStalePending();
  }

  async enqueueIdleNudge(userId: string, dueAt = new Date(Date.now() + 3 * 60 * 60 * 1000)) {
    await this.db.proactive.updateMany(
      { userId, type: 'idle_nudge', status: 'pending' },
      { $set: { status: 'cancelled' } }
    );
    await this.db.proactive.insertOne({
      userId,
      type: 'idle_nudge',
      dueAt,
      payload: { textHint: 'User lama tidak chat, kirim check-in lembut.' },
      status: 'pending',
      createdAt: new Date(),
    } as any);
  }

  /**
   * Kabar kondisi hari pertama mens — sekali per siklus (dedup topicKey).
   * Gaya pesannya bebas (samar/langsung) — diatur compose lewat
   * dayOneInstruction. Pengiriman otomatis menunggu jam bangun
   * (processDue menahan saat quiet hours).
   */
  async enqueueCycleNotice(
    userId: string,
    ctx: { lastPeriodStart: string }
  ): Promise<boolean> {
    const key = `cycle_day_one:${ctx.lastPeriodStart}`;
    const existing = await this.db.proactive.findOne({
      userId,
      type: 'cycle_notice',
      'payload.topicKey': key,
      status: { $in: ['pending', 'sending', 'sent'] },
    });
    if (existing) return false;

    await this.db.proactive.insertOne({
      userId,
      type: 'cycle_notice',
      dueAt: new Date(Date.now() + 2 * 60000 + Math.floor(Math.random() * 8 * 60000)),
      payload: {
        topicKey: key,
        textHint: 'Kondisi tubuh hari pertama — samar (keluhan fisik) atau langsung, terserah gayamu.',
      },
      status: 'pending',
      createdAt: new Date(),
    } as any);
    return true;
  }

  /** Call when user is actively chatting — pause proactive flood. */
  async suppressWhileUserActive(userId: string, minutes = 20): Promise<void> {
    const until = new Date(Date.now() + minutes * 60_000);
    // Push due times that are "now-ish" to later, keep far-future as-is
    await this.db.proactive.updateMany(
      {
        userId,
        status: 'pending',
        dueAt: { $lte: until },
        type: {
          $in: [
            'idle_nudge',
            'activity_start',
            'activity_end',
            'midday_checkin',
            'commute_leave',
            'commute_home',
          ],
        },
      },
      { $set: { dueAt: until } }
    );
  }

  /**
   * Follow-up atas permintaan user ("nanti kabarin ya kalau udah berangkat").
   * Dipanggil agent via tool create_followup. Dedup dua arah:
   * 1. topicKey sama masih pending hari ini → jangan dobel (schedule sudah
   *    mencakup, mis. commute) → status 'already-covered'
   * 2. user_request pending lain dengan topik sama → digantikan yang baru
   */
  async createFollowup(input: {
    userId: string;
    topic: string;
    topicKey?: string;
    when?: string;
  }): Promise<{ status: string; dueAt?: Date; reason?: string }> {
    const { userId, topic } = input;
    if (!topic.trim()) return { status: 'error', reason: 'topic kosong' };

    let dueAt: Date;
    try {
      dueAt = await this.parseWhenHint(input.when);
    } catch {
      return { status: 'error', reason: 'waktu tidak dipahami' };
    }

    const topicKey = (input.topicKey || '').trim().toLowerCase();
    const now = new Date();
    const dayEnd = new Date(now);
    dayEnd.setHours(23, 59, 59, 999);

    // Dedup 1: schedule-driven (commute dll.) sudah menunggu topik yang sama
    if (topicKey) {
      const covered = await this.db.proactive.findOne({
        userId,
        status: 'pending',
        'payload.topicKey': topicKey,
        dueAt: { $lte: dayEnd, $gte: now },
      });
      if (covered) {
        return {
          status: 'already-covered',
          dueAt: covered.dueAt,
          reason: `sudah ada ${covered.type} terjadwal hari ini`,
        };
      }
    }

    // Dedup 2: ganti user_request pending dengan topic serupa (bukan dobel)
    if (topicKey) {
      await this.db.proactive.updateMany(
        {
          userId,
          status: 'pending',
          type: 'user_request',
          'payload.topicKey': topicKey,
        },
        { $set: { status: 'cancelled', error: 'superseded-by-new-request' } }
      );
    }

    await this.db.proactive.insertOne({
      userId,
      type: 'user_request',
      dueAt,
      payload: {
        topic: topic.slice(0, 300),
        topicKey: topicKey || undefined,
        textHint: topic.slice(0, 120),
      },
      status: 'pending',
      createdAt: new Date(),
    } as any);

    return { status: 'created', dueAt };
  }

  /** Parse petunjuk waktu natural untuk follow-up user_request. */
  private async parseWhenHint(when?: string): Promise<Date> {
    const text = (when || '').trim().toLowerCase();
    const now = new Date();
    if (!text) return new Date(now.getTime() + 2 * 60 * 60 * 1000); // default ~2 jam

    // Relatif: "n jam lagi" / "45 menit lagi" / "nanti malam"
    const hours = text.match(/(\d+(?:[.,]\d+)?)\s*(?:jam|j)\b/);
    if (hours) return new Date(now.getTime() + Math.round(parseFloat(hours[1].replace(',', '.')) * 3600_000));
    const mins = text.match(/(\d+)\s*(?:menit|mnt|mnt)\b/);
    if (mins) return new Date(now.getTime() + parseInt(mins[1], 10) * 60_000);
    if (/nanti\s*(malam|malem)/.test(text)) {
      const d = new Date(now);
      d.setHours(20, 0, 0, 0);
      if (d <= now) d.setDate(d.getDate() + 1);
      return d;
    }
    if (/nanti\s*(siang|sore|pagi)/.test(text)) {
      const d = new Date(now);
      const hour = /siang/.test(text) ? 12 : /sore/.test(text) ? 16 : 9;
      d.setHours(hour, 0, 0, 0);
      if (d <= now) d.setDate(d.getDate() + 1);
      return d;
    }
    if (/besok/.test(text)) {
      const d = new Date(now);
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      return d;
    }

    // ===== LINTAS HARI: ISO date lebih dulu (supaya "2027-06-01" tidak
    // salah dibaca "jam 27:06"), lalu lusa, "n hari lagi", dsb. =====
    const isoDate = text.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (isoDate) {
      const d = new Date(Number(isoDate[1]), Number(isoDate[2]) - 1, Number(isoDate[3]), 9, 0, 0, 0);
      if (d.getTime() > now.getTime() && d.getTime() < now.getTime() + 60 * 86400_000) return d;
    }
    if (/lusa/.test(text)) {
      const d = new Date(now);
      d.setDate(d.getDate() + 2);
      d.setHours(9, 0, 0, 0);
      return d;
    }
    const daysLater = text.match(/(\d+)\s*hari\s*(lagi|depan|ke\s*depan)?/);
    if (daysLater) {
      const d = new Date(now);
      d.setDate(d.getDate() + Math.min(parseInt(daysLater[1], 10), 30));
      d.setHours(9, 0, 0, 0);
      return d;
    }
    if (/minggu\s*(depan|dpn|dpan)/.test(text)) {
      const d = new Date(now);
      d.setDate(d.getDate() + 7);
      d.setHours(9, 0, 0, 0);
      return d;
    }
    if (/bulan\s*depan/.test(text)) {
      const d = new Date(now);
      d.setMonth(d.getMonth() + 1);
      d.setHours(9, 0, 0, 0);
      return d;
    }
    // hari bernama: "jumat", "sabtu depan" — kemunculan berikutnya
    const DAY_WORDS: Array<[string, number]> = [
      ['minggu|ahad', 0], ['senin', 1], ['selasa', 2], ['rabu', 3], ['kamis', 4], ['jumat|jum\'at|jum', 5], ['sabtu', 6],
    ];
    for (const [pat, target] of DAY_WORDS) {
      const re = new RegExp(`\\b(${pat})(\\s*depan)?\\b`, 'i');
      if (re.test(text)) {
        const d = new Date(now);
        let diff = (target - d.getDay() + 7) % 7;
        if (diff === 0) diff = 7; // "sabtu" saat sabtu = minggu depan
        d.setDate(d.getDate() + diff);
        d.setHours(9, 0, 0, 0);
        return d;
      }
    }
    // tanggal eksplisit dengan nama bulan: "tanggal 5 januari"
    const MONTHS: Array<[string, number]> = [
      ['januari|jan', 0], ['februari|feb', 1], ['maret|mar', 2], ['april|apr', 3], ['mei', 4], ['juni|jun', 5],
      ['juli|jul', 6], ['agustus|agu|agt', 7], ['september|sep', 8], ['oktober|okt', 9], ['november|nov', 10], ['desember|des', 11],
    ];
    for (const [pat, mo] of MONTHS) {
      const re = new RegExp(`(?:tanggal\\s*|tgl\\s*)?(\\d{1,2})\\s*(${pat})\\b`, 'i');
      const mm = text.match(re);
      if (mm) {
        const day = parseInt(mm[1], 10);
        if (day >= 1 && day <= 31) {
          let yr = now.getFullYear();
          let d = new Date(yr, mo, day, 9, 0, 0, 0);
          if (d <= now) d = new Date(yr + 1, mo, day, 9, 0, 0, 0);
          if (d.getTime() < now.getTime() + 60 * 86400_000) return d;
        }
      }
    }

    // Absolut: "jam 18:00" / "18:00"
    const abs = text.match(/(?:jam\s*)?(\d{1,2})[:.](\d{2})/);
    if (abs) {
      const d = new Date(now);
      d.setHours(parseInt(abs[1], 10), parseInt(abs[2], 10), 0, 0);
      if (d <= now) d.setDate(d.getDate() + 1);
      return d;
    }
    const absHour = text.match(/(?:jam\s*)(\d{1,2})\b/);
    if (absHour) {
      const d = new Date(now);
      d.setHours(parseInt(absHour[1], 10), 0, 0, 0);
      if (d <= now) d.setDate(d.getDate() + 1);
      return d;
    }

    return new Date(now.getTime() + 2 * 60 * 60 * 1000);
  }

  async processDue(
    userId: string,
    persona: PersonaProfile | null,
    send: OutboundSender
  ): Promise<number> {
    if (this.sending) return 0;
    if (isWithinQuietHours()) return 0;

    // Drop very overdue items instead of spamming catch-up
    await this.cancelStalePending(userId);

    const sentToday = await this.db.proactive.countDocuments({
      userId,
      status: 'sent',
      sentAt: {
        $gte: new Date(new Date().setHours(0, 0, 0, 0)),
      },
    });
    if (sentToday >= env.proactiveMaxPerDay) return 0;

    if (Date.now() - this.lastSentAt < env.proactiveMinIntervalSec * 1000) return 0;

    // Atomic claim one message
    const msg = await this.db.proactive.findOneAndUpdate(
      {
        userId,
        status: 'pending',
        dueAt: { $lte: new Date() },
      },
      { $set: { status: 'sending' as any } },
      { sort: { dueAt: 1 }, returnDocument: 'after' }
    );

    // mongodb driver may return document directly or { value }
    const claimed: ProactiveMessage | null =
      (msg as any)?.value !== undefined ? (msg as any).value : ((msg as any) || null);
    if (!claimed || !(claimed as any)._id) return 0;

    // KABAR ORGANIK BARU SAJA TERJADI — chat nyata mengalahkan pesan
    // terjadwal: jangan sapa dobel (pagi 9 Des: activity_end 07:00,
    // balasan antrean 07:04, pamit 07:06, lalu sapaan pagi 08:00 — 4 kabar
    // menumpuk isi nyaris sama).
    if (['morning_greeting', 'midday_checkin', 'evening_wrap'].includes(claimed.type)) {
      const lastDoc = await this.db.meta
        .findOne({ _id: `lastoutbound:${userId}` } as any)
        .catch(() => null);
      const lastAt = lastDoc ? Number((lastDoc as any).value) || 0 : 0;
      if (lastAt > 0) {
        const ageMin = (Date.now() - lastAt) / 60_000;
        const windowMin = claimed.type === 'morning_greeting' ? 90 : 25;
        if (ageMin < windowMin) {
          await this.db.proactive.updateOne(
            { _id: (claimed as any)._id },
            { $set: { status: 'cancelled', error: 'kabar-organik-baru-terjadi' } }
          );
          console.log(
            `🤫 Checkpoint [${claimed.type}] dilewat — obrolan organik baru saja terjadi (${Math.round(ageMin)} mnt lalu)`
          );
          return 0;
        }
      }
    }

    // PAMIT BASI: aktivitas sudah lama dimulai — kabar "aku mau mulai" jam
    // kemudian lebih buruk daripada diam.
    if (claimed.type === 'activity_start') {
      const startAt = (claimed.payload as any)?.activityStart;
      if (startAt && Date.now() > new Date(startAt).getTime() + 10 * 60_000) {
        await this.db.proactive.updateOne(
          { _id: (claimed as any)._id },
          { $set: { status: 'cancelled', error: 'pamit-terlambat' } }
        );
        console.log(`🤫 Pamit [${(claimed.payload as any)?.activityTitle || ''}] basi — dilewat`);
        return 0;
      }
    }
    // KABAR "SELESAI" BASI (digeser quiet hours/busy berlama-lama).
    if (
      claimed.type === 'activity_end' &&
      Date.now() > new Date(claimed.dueAt).getTime() + 45 * 60_000
    ) {
      await this.db.proactive.updateOne(
        { _id: (claimed as any)._id },
        { $set: { status: 'cancelled', error: 'kabar-selesai-terlambat' } }
      );
      return 0;
    }

    this.sending = true;
    try {
      // Dedup: if same type already sent recently (10 min), skip
      const recentSame = await this.db.proactive.countDocuments({
        userId,
        type: claimed.type,
        status: 'sent',
        sentAt: { $gte: new Date(Date.now() - 10 * 60_000) },
      });
      if (recentSame > 0 && claimed.type !== 'activity_end') {
        await this.db.proactive.updateOne(
          { _id: (claimed as any)._id },
          { $set: { status: 'cancelled', error: 'dedup-recent-same-type' } }
        );
        return 0;
      }

      // Dedup topik (6 jam): schedule-driven dan user_request dengan topicKey
      // sama tidak boleh dobel kabar (mis. kabar berangkat).
      const topicKey = (claimed.payload as any)?.topicKey;
      if (topicKey) {
        const recentTopic = await this.db.proactive.countDocuments({
          userId,
          status: 'sent',
          'payload.topicKey': topicKey,
          sentAt: { $gte: new Date(Date.now() - 6 * 60 * 60_000) },
        });
        if (recentTopic > 0) {
          await this.db.proactive.updateOne(
            { _id: (claimed as any)._id },
            { $set: { status: 'cancelled', error: 'dedup-topic-already-sent' } }
          );
          return 0;
        }
      }

      // KEHIDUPAN NYATA: dia sedang les/meeting/tidur? Jangan kirim kabar
      // sekarang — geser sampai dia senggang (dia tidak akan sms dari kelas les).
      if (this.availabilityService) {
        const avail = await this.availabilityService.checkNow(userId).catch(() => null);
        if (avail && (avail.status === 'busy_hard' || avail.status === 'asleep')) {
          const freeAt = avail.freeAt
            ? new Date(new Date(avail.freeAt).getTime() + (2 + Math.floor(Math.random() * 4)) * 60_000)
            : new Date(Date.now() + 20 * 60_000);
          await this.db.proactive.updateOne(
            { _id: (claimed as any)._id },
            { $set: { status: 'pending' as any, dueAt: freeAt } }
          );
          console.log(
            `🕒 Proactive [${claimed.type}] digeser — Nisa ${avail.reason}`
          );
          return 0;
        }
      }

      const text = await this.compose(userId, persona, claimed);
      await send(userId, text);
      await this.db.proactive.updateOne(
        { _id: (claimed as any)._id },
        { $set: { status: 'sent', sentAt: new Date() } }
      );
      this.lastSentAt = Date.now();
      await this.db.meta.updateOne(
        { _id: LAST_SENT_META_KEY } as any,
        { $set: { value: this.lastSentAt, updatedAt: new Date() } },
        { upsert: true }
      );
      await this.db.meta
        .updateOne(
          { _id: `lastoutbound:${userId}` } as any,
          { $set: { value: Date.now(), updatedAt: new Date() } },
          { upsert: true }
        )
        .catch(() => null);
      console.log(`📤 Proactive sent [${claimed.type}]`);
      return 1;
    } catch (error: any) {
      await this.db.proactive.updateOne(
        { _id: (claimed as any)._id },
        { $set: { status: 'failed', error: error.message || String(error) } }
      );
      return 0;
    } finally {
      this.sending = false;
    }
  }

  private async cancelStalePending(userId?: string) {
    const cutoff = new Date(Date.now() - env.proactiveMaxOverdueMin * 60_000);
    const filter: any = {
      status: { $in: ['pending', 'sending'] },
      dueAt: { $lt: cutoff },
    };
    if (userId) filter.userId = userId;
    const res = await this.db.proactive.updateMany(filter, {
      $set: { status: 'cancelled', error: 'stale-overdue-skipped' },
    });
    if (res.modifiedCount > 0) {
      console.log(`🧹 Cancelled ${res.modifiedCount} stale proactive message(s)`);
    }
  }

  private async compose(
    userId: string,
    persona: PersonaProfile | null,
    msg: ProactiveMessage
  ): Promise<string> {
    const schedule = await this.scheduleService.getToday(userId);
    const scheduleContext = this.scheduleService.formatTodayContext(schedule);
    const mood = this.moodService ? await this.moodService.getToday(userId) : null;
    const moodContext = this.moodService ? this.moodService.formatContext(mood) : '';

    if (this.moodService && msg.payload.activityTitle) {
      if (msg.type === 'activity_start') {
        await this.moodService.driftFromActivity(userId, msg.payload.activityTitle, 'start');
      } else if (msg.type === 'activity_end') {
        await this.moodService.driftFromActivity(userId, msg.payload.activityTitle, 'end');
      }
    }

    const clock = buildClockContext();

    // ===== Kondisi tubuh: siklus bulanan — mewarnai nada pesan =====
    let cycleContext = '';
    if (this.cycleService && msg.type !== 'cycle_notice') {
      try {
        const cyc = await this.cycleService.getContext(userId);
        cycleContext = this.cycleService.formatContext(cyc);
      } catch { /* optional */ }
    }
    if (this.cycleService && msg.type === 'cycle_notice') {
      try {
        const cyc = await this.cycleService.getContext(userId);
        cycleContext = `${this.cycleService.formatContext(cyc)}\n\n${this.cycleService.dayOneInstruction()}`;
      } catch { /* optional */ }
    }

    // Topik segar hasil jelajah latar (dipakai kalau pas — bahan obrolan hidup)
    let topicContext = '';
    let freshTopicId: string | undefined;
    if (this.topicService && ['midday_checkin', 'evening_wrap', 'commute_home', 'idle_nudge'].includes(msg.type)) {
      try {
        const topic = await this.topicService.freshTopic(userId);
        if (topic) {
          topicContext = `Topik segar yang baru kamu temukan (bahan obrolan — pakai HANYA kalau terasa natural untuk momen ini, jangan dipaksakan; sampaikan dengan rasa penasaran sendiri, boleh sangkut-pautkan dengan pengalaman/musik/buku yang kamu suka):\n- [${topic.interest}] ${topic.title} — ${topic.snippet}`;
          freshTopicId = String(topic._id);
          // Tandai terpakai begitu dipakai compose (hindari topok sama muncul terus)
          await this.topicService.markUsed([freshTopicId]);
        }
      } catch {
        /* optional */
      }
    }

    // ===== Drama kehidupan: hal yang lagi ia alami — bahan cerita =====
    let dramaContext = '';
    let dramaInjected = false;
    if (this.dramaService && ['midday_checkin', 'evening_wrap', 'commute_home', 'idle_nudge', 'morning_greeting'].includes(msg.type)) {
      try {
        const ctx = await this.dramaService.activeContext(userId);
        if (ctx) {
          dramaContext = ctx;
          dramaInjected = true;
          // PENANDAAN DITUNDA ke setelah teks jadi: konteks = BAHAN cerita,
          // bukan jaminan diceritakan. Hanya yang benar-benar muncul di
          // teks terkirim yang dihitung "diceritakan".
        }
      } catch {
        /* optional */
      }
    }

    // ===== Benang merah untuk pagi: janji/rencana yang masih gantung =====
    let openLoopContext = '';
    let friendCtx = '';
    if (msg.type === 'morning_greeting' && this.dramaService) {
      try {
        openLoopContext = (await this.dramaService.openLoopContext?.(userId)) || '';
      } catch { /* optional */ }
    }
    if (this.dramaService?.friendContext) {
      try {
        friendCtx = (await this.dramaService.friendContext(userId, persona)) || '';
      } catch { /* optional */ }
    }

    // ===== Konteks tambahan: percakapan hari ini + memori + pesan proaktif terkirim =====
    // Tujuan: jangan menanyakan hal yang sudah dibahas/diketahui user hari ini.
    let conversationContext = '';
    let memoryContext = '';
    let sentProactiveContext = '';
    let stateContext = '';

    try {
      if (this.conversationService) {
        const day = await this.conversationService.getDayContext(userId);
        const bubbles = day.messages
          .filter((m: any) => m.role === 'user' || m.role === 'assistant')
          .slice(-14)
          .map((m: any) => {
            const c =
              typeof m.content === 'string'
                ? m.content
                : Array.isArray(m.content)
                  ? m.content
                      .map((p: any) => (typeof p === 'string' ? p : p?.text || ''))
                      .join(' ')
                  : String(m.content ?? '');
            return `${m.role}: ${c}`;
          })
          .filter((s: string) => s.trim().length > 4);
        const parts: string[] = [];
        if (day.previousDaySummary) parts.push(`Ringkasan kemarin: ${day.previousDaySummary}`);
        if (day.daySummary) parts.push(`Ringkasan hari ini: ${day.daySummary}`);
        if (bubbles.length) parts.push(`Percakapan terakhir:\n${bubbles.join('\n')}`);
        conversationContext = parts.join('\n\n');
      }
    } catch (error: any) {
      console.warn('Proactive conversation context failed:', error?.message || error);
    }

    try {
      if (this.memoryService) {
        // Gabungkan memori TERPENTING + memori TERBARU (fakta segar hari ini
        // sering importance-nya biasa saja tapi justru itu yang tidak boleh
        // ditanyakan ulang).
        const [important, fresh] = await Promise.all([
          this.memoryService.recent(userId, 5),
          this.memoryService.latest(userId, 5),
        ]);
        const seen = new Set<string>();
        const merged = [...important, ...fresh].filter((m) => {
          const key = String((m as any)._id || m.content);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        memoryContext = this.memoryService.formatContext(merged.slice(0, 8));
      }
    } catch (error: any) {
      console.warn('Proactive memory context failed:', error?.message || error);
    }

    try {
      if (this.userStateService) {
        const entry = await this.userStateService.current(userId);
        stateContext = this.userStateService.formatContext(entry);
      }
    } catch (error: any) {
      console.warn('Proactive user state context failed:', error?.message || error);
    }

    try {
      const sent = await this.db.proactive
        .find({ userId, status: 'sent' })
        .sort({ sentAt: -1 })
        .limit(8)
        .toArray();
      if (sent.length) {
        sentProactiveContext = sent
          .map((s) => `${s.type}: ${s.payload?.textHint || ''}`)
          .join('\n');
      }
    } catch {
      // ignore
    }

    // Cuaca nyata — bahan flavor cerita ("hujan, males jalan jauh")
    let weatherContext = '';
    if (this.weatherService) {
      try {
        weatherContext = (await this.weatherService.context()) || '';
      } catch { /* optional */ }
    }

    const system = `Kamu menulis pesan WhatsApp proaktif singkat (1-3 bubble dipisah baris kosong) sebagai ${persona?.name || 'Nisa'}.
WAJIB gaya chat harian:
- multipesan pendek, manja, natural
- "sayang/sayangg"
- elongasi (iyaa, sayangg, duluu), wkwk
- jangan formal / essay AI
- jangan bilang auto/scheduled
Warnai tone dari mood, tapi jangan rusak gaya chat.
WAJIB patuhi waktu: sekarang ${clock.periodLabel} jam ${clock.time}.
JANGAN menyapa dengan periode yang salah (contoh dilarang: ${clock.antiPatterns.join(', ') || '-'}).
${clock.behaviorHint}

PENTING — BACA KONTEKS DULU (URUTAN PRIORITAS):
1. Paling atas ada "KONDISI TERAKHIR USER" — itu FAKTA TERBARU tentang user dan mengalahkan semua tebakan. Contoh: kondisi "udah sampai rumah" → DILARANG TOTAL bertanya "masih di kantor?" / "udah pulang belum?"; sambungkan kabar SETELAHNYA (mis. "udah makan malam belum di rumah?").
2. Baca "Konteks percakapan" dan "Memori penting" sebelum menulis. Kalau user sudah menyebut sesuatu di situ, ANGGAP SUDAH TAHU itu.
3. JANGAN menanyakan hal yang sudah terjawab / sudah dibahas hari ini (mis. user sudah bilang "udah pulang" — jangan tanya "udah pulang belum?").
4. Kalau topik event ini sudah disinggung user, sambungkan saja secara natural (mis. "tadi katanya udah sampe rumah, gimana?"); jangan tanya ulang.
5. Perhatikan "Pesan proaktif terkirim baru-baru ini" — JANGAN ulangi pertanyaan/topik yang sama persis.
6. Kalau konteks tidak punya info terkait, baru tanya yang wajar dan variatif.
7. Kalau "Tipe event" = user_request, tulis pesan yang menepati permintaan user (lihat "Topik") — pesan dari Nisa yang menepati janji.
8. Untuk tipe commute: kabari seolah baru terjadi ("baru berangkat nih", "baru nyampe rumah") — natural, bukan laporan.
9. Untuk tipe activity_start: ini PAMIT SEBELUM mulai — aktivitasnya BELUM berjalan, baru mau. Tulis seperti orang yang mengetik duluan sebelum sibuk ("aku mau ... dulu ya, nanti kubales lagi"), sebut kira-kira sampai jam berapa.
`;

    const user = `${clock.promptBlock}

Tipe event: ${msg.type}
Topik: ${(msg.payload as any)?.topic || msg.payload.textHint || '-'}
Hint: ${msg.payload.textHint || '-'}
Aktivitas: ${msg.payload.activityTitle || '-'}
Persona: ${persona ? `${persona.name}, traits=${persona.traits.join(',')}` : 'pasangan hangat'}
${stateContext ? `KONDISI TERAKHIR USER (FAKTA TERBARU — prioritas #1):
${stateContext}
` : ''}${moodContext ? `Mood:
${moodContext}
` : ''}
${cycleContext ? `${cycleContext}
` : ''}
Jadwal hari ini:
${scheduleContext}${conversationContext ? `\n\nKonteks percakapan:\n${conversationContext}\n` : ''}
${memoryContext ? `\nMemori penting:\n${memoryContext}\n` : ''}
${topicContext ? `\n${topicContext}\n` : ''}
${dramaContext ? `\n${dramaContext}\n` : ''}
${friendCtx ? `\n${friendCtx}\n` : ''}
${openLoopContext ? `\n${openLoopContext}\n` : ''}
${weatherContext ? `\n${weatherContext}\n` : ''}
${sentProactiveContext ? `\nPesan proaktif terkirim baru-baru ini:\n${sentProactiveContext}\n` : ''}
`;

    try {
      const result = await this.client.chat(
        [
          { role: 'system', content: system },
          { role: 'user', content: 'lagi di kantor masih' },
          {
            role: 'assistant',
            content: 'masih sampe seginii?\n\nhati hati pulangnya yaa\n\nkabarin kalo udah sampe',
          },
          { role: 'user', content: user },
        ],
        { temperature: 0.95 }
      );
      const text = result.content.trim();
      if (text) {
        await this.markDramaReferenced(userId, text, dramaInjected);
        return text.slice(0, 700);
      }
    } catch (error) {
      console.warn('Proactive compose failed, using template:', (error as Error).message);
    }

    const fallback = this.template(msg, mood);
    await this.markDramaReferenced(userId, fallback, dramaInjected);
    return fallback;
  }

  /** Tandai drama yang BENAR-BENAR muncul di teks yang terkirim. */
  private async markDramaReferenced(
    userId: string,
    text: string,
    dramaInjected: boolean
  ): Promise<void> {
    if (!dramaInjected || !this.dramaService) return;
    try {
      const svc = this.dramaService as { markDiscussedIfReferenced?: (u: string, t: string) => Promise<number> };
      if (typeof svc.markDiscussedIfReferenced === 'function') {
        const n = await svc.markDiscussedIfReferenced(userId, text);
        if (n > 0) console.log(`🎭 [drama] diceritakan via proaktif: ${n} peristiwa`);
      }
    } catch {
      /* optional */
    }
  }

  private template(msg: ProactiveMessage, mood: DailyMood | null): string {
    const label = mood?.current.label || 'netral';
    const soft = ['sedih', 'lelah', 'tenang', 'cemas'].includes(label);
    const spicy = ['kesal', 'semangat', 'ceria'].includes(label);

    switch (msg.type) {
      case 'cycle_notice':
        return 'perutku sakit banget dari kemarin nih 😢\n\npengen dibelingin deh';
      case 'morning_greeting':
        if (soft) return 'pagi sayanggg\n\naku bangunya agak pelan hari ini\n\nkamu udah bangun blm';
        if (spicy) return 'pagi sayanggg\n\naku udah mulai hari\n\nkamu gimanaa';
        return 'pagi sayanggg\n\nkamu udah bangun blm';
      case 'activity_start':
        return `aku mau mulai ${msg.payload.activityTitle || 'aktivitas'} dulu yaa\n\nnanti kabari lagi`;
      case 'activity_end':
        return soft
          ? `baru selesai ${msg.payload.activityTitle || 'aktivitas'}\n\nkamu di sana baik2 aja?`
          : `baru selesai ${msg.payload.activityTitle || 'aktivitas'}\n\nkamu lagi ngapainn`;
      case 'midday_checkin':
        return 'siang ini cuma mau nanya kabar\n\nudah makan blm sayang?';
      case 'evening_wrap':
        return soft
          ? 'malem ini agak pelan di sini\n\ncerita dong harimu gimana'
          : 'malem ini lagi santaii\n\ncerita dong harimu gimana';
      case 'user_event_check':
        return `sayang, tadi katanya ${(msg.payload as any)?.topic?.replace(/Kejadian hidup dia:\s*/, '').split('—')[0] || 'ada rencana'}\n\ngimana hasilnya?`;
      case 'idle_nudge':
        return soft
          ? 'hmm lama ga denger kabar kamu\n\nlagi sibuk apa?'
          : 'hmm lama ga denger kabar kamu\n\nlagi ngapainn';
      default:
        return msg.payload.textHint || 'haii cuma mau nyapa sebentar';
    }
  }
}
