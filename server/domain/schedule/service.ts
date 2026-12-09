import {
  Activity,
  CycleContext,
  DailySchedule,
  Memory,
  MoodLabel,
  PersonaProfile,
  ProactiveMessage,
} from '../../../shared/types';
import { AgendaOccurrence, AgendaService } from '../agenda/service';
import { MemoryService } from '../memory/service';
import { Client } from '../../core/client';
import { Database } from '../../db/mongo';
import {
  buildClockContext,
  formatDateInTz,
  formatTimeInTz,
  randomId,
  zonedDateTime,
  getTimeZone,
} from '../../utils/time';
import { classifyAttention, normalizeAttention } from '../../utils/attention';

export class ScheduleService {
  constructor(
    private db: Database,
    private client: Client,
    private agendaService?: AgendaService,
    private memoryService?: MemoryService,
    private cycleService?: { getContext: (userId: string) => Promise<CycleContext> }
  ) {}

  async getToday(userId: string, date = formatDateInTz()): Promise<DailySchedule | null> {
    return this.db.schedules.findOne({ userId, date });
  }

  async ensureToday(
    userId: string,
    persona?: PersonaProfile | null,
    moodLabel?: MoodLabel
  ): Promise<DailySchedule> {
    const date = formatDateInTz();
    const existing = await this.getToday(userId, date);
    if (existing) return existing;
    return this.generateForDate(userId, date, persona, moodLabel);
  }

  /** Guard anti-race: generateForDate bisa dipanggil hampir bersamaan dari
   *  tick scheduler, pre-generate malam, dan message handler. Dua generate
   *  paralel menghasilkan dua jadwal beda + dua set pesan proaktif yang saling
   *  meniadakan (dobel batch 22:00). Pemanggil paralel menunggu promise yang sama. */
  private inflight = new Map<string, Promise<DailySchedule>>();

  async generateForDate(
    userId: string,
    date: string,
    persona?: PersonaProfile | null,
    moodLabel?: MoodLabel
  ): Promise<DailySchedule> {
    const key = `${userId}|${date}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = this.generateForDateInner(userId, date, persona, moodLabel);
    p.finally(() => this.inflight.delete(key)).catch(() => null);
    this.inflight.set(key, p);
    return p;
  }

  private async generateForDateInner(
    userId: string,
    date: string,
    persona?: PersonaProfile | null,
    moodLabel?: MoodLabel
  ): Promise<DailySchedule> {
    // === Grounding kehidupan Nisa: bio, memori diri, agenda terkunci, cuti ===
    const selfProfile = persona?.selfProfile;
    const agenda: AgendaOccurrence[] = this.agendaService
      ? await this.agendaService.forDate(userId, date).catch(() => [])
      : [];
    const confirmed = agenda.filter((a) => !a.tentative);
    const tentative = agenda.filter((a) => a.tentative);
    const selfState = this.agendaService
      ? await this.agendaService.getSelfState(userId).catch(() => null)
      : null;
    const selfMemories: Memory[] = this.db
      ? await this.db.memories
          .find({ userId, category: 'self' })
          .sort({ createdAt: -1 })
          .limit(6)
          .toArray()
          .catch(() => [])
      : [];

    const isCutiDay = confirmed.some((a) => a.category === 'cuti');
    const isHoliday = confirmed.some(
      (a) => a.category === 'pulang_kampung' || a.category === 'liburan'
    );

    // === Siklus bulanan: warna hari & intensitas aktivitas ===
    let cycleBlock = '';
    if (this.cycleService) {
      try {
        const cyc = await this.cycleService.getContext(userId);
        cycleBlock = `\nKONDISI SIKLUS BULANAN (WAJIB tercermin di jadwal):\n${cycleScheduleRule(cyc)}\n`;
      } catch { /* optional */ }
    }

    const agendaBlock = confirmed.length
      ? `\nAGENDA TERKUNCI HARI INI (WAJIB ada di jadwal PERSIS di jam ini, jangan diubah/digeser/digabung — ini komitmen nyata, mis. les/konser/cuti/pulang kampung):\n${confirmed
          .map(
            (a) =>
              `- ${formatTimeInTz(new Date(a.startAt))}-${formatTimeInTz(
                new Date(a.endAt)
              )} ${a.title}${
                a.recurring ? ' (rutin)' : ''
              }${a.description ? ` — ${a.description}` : ''}`
          )
          .join('\n')}`
      : '';
    const tentativeBlock = tentative.length
      ? `\nAgenda belum pasti hari ini (jangan masukkan ke jadwal, hanya bisa dibicarakan): ${tentative
          .map((a) => a.title)
          .join(', ')}`
      : '';

    const bioBlock = selfProfile?.bio
      ? `\nIdentitas & latar hidupmu (jadwal HARUS lahir dari sini — kegiatan, teman, selera, agama, kota):\n${selfProfile.bio}`
      : '';
    const interestsBlock = selfProfile?.interests?.length
      ? `\nMinatmu: ${selfProfile.interests.join('; ')}`
      : '';
    const goalsBlock = selfProfile?.longTermGoals?.length
      ? `\nTarget/rencana hidupmu: ${selfProfile.longTermGoals.join('; ')}`
      : '';
    const selfMemBlock = selfMemories.length
      ? `\nPengalaman hidupmu yang masih segar di ingatan:\n${selfMemories
          .map((m) => `- ${m.content}`)
          .join('\n')}`
      : '';
    const cutiBlock =
      selfState && isCutiDay
        ? `\nHARI INI KAMU CUTI KERJA (sisa kuota ${selfState.cutiDaysLeft} hari) — tidak ada kerja/kantor/commute. Isi hari cuti: istirahat, urusan pribadi, atau agenda cuti yang tertera.`
        : selfState
          ? `\nSisa kuota cuti kerja tahun ini: ${selfState.cutiDaysLeft} hari.`
          : '';

    const system = `Generate a realistic fictional daily schedule for a partner character.
Return ONLY JSON:
{
  "summary": "short day vibe",
  "activities": [
    {
      "title": "string",
      "description": "string",
      "start": "HH:MM",
      "end": "HH:MM",
      "flexible": true|false,
      "attention": "free"|"soft"|"hard",
      "note": "optional"
    }
  ]
}
Rules:
- 12 to 18 activities between 05:45 and 23:00 — GRANULAR, langkah demi langkah, BUKAN blok besar. Durasi realistis: transisi/perjalanan 20-45 menit, makan 30-60 menit, blok kerja 60-150 menit, rehat "sampai tujuan" 10-25 menit.
- HARI KERJA — ikuti siklus transisi yang lazim step-by-step (judul boleh bervariasi):
  Bangun → Persiapan (mandi & siap-siap) → Sarapan → Berangkat kerja (perjalanan) → Sampai di kantor (rehat sejenak) → Mulai bekerja → (kadang Meeting/client call) → Makan siang → Lanjut kerja → Persiapan pulang → Pulang kerja (perjalanan) → Sampai di rumah (rehat sejenak) → Bersih-bersih/mandi → Aktivitas malam (hobi/teman/santai) → Persiapan tidur.
- SAMA untuk agenda keluar apa pun (nongkrong, konser, les, main dengan teman): Berangkat X (perjalanan) → agenda utamanya → Pulang (perjalanan) → Sampai di rumah (rehat sejenak) → Bersih-bersih/mandi. Jangan gabungkan "berangkat+sampai" jadi satu blok.
- "attention" = seberapa bisa dia nge-chat SELAMA aktivitas (WAJIB diisi setiap aktivitas):
  • "free" = lenggang — balas chat cepat & santai: bangun, sarapan/makan, sampai tujuan & rehat sejenak, rebahan, nonton, hobi ringan.
  • "soft" = sibuk ringan — masih melirik HP tapi balasannya telat 5-20 menit: perjalanan/commute, kerja coding, gym, bersih-bersih, mandi, masak, latihan drum.
  • "hard" = fokus penuh — TIDAK membalas sampai selesai: meeting, rapat penting, deadline, presentasi, les/kelas, konser, janji penting dengan orang lain.
- Distribusi attention WAJIB BERAGAM (JANGAN soft semua): transisi = soft; sampai tujuan & rehat = free; makan = free; kerja = soft; meeting = hard; bersih-bersih/mandi = soft; santai/hobi = free. Maks 1-3 aktivitas "hard" per hari.
- Total waktu "free" minimal: hari kerja ±2 jam tersebar (bangun+sarapan, sampai kantor, makan siang, sampai rumah, malam); akhir pekan/libur/cuti lebih banyak lagi. Selipkan rehat "free" 10-20 menit di antara blok "soft" panjang — JANGAN biarkan soft nyambung ber-jam-jam.
${isCutiDay || isHoliday ? '- HARI INI BUKAN HARI KERJA NORMAL: tidak ada kerja/commute kantor; hari lebih lega dengan banyak "free".\n' : '- SELALU sertakan commute: "Berangkat kerja" dan "Pulang kerja" (perjalanan, ~30-45 menit). Jam kerja inti ~09:00-17:00 tapi boleh bervariasi realistis.\n'}- Kehidupan HARUS terasa kompleks seperti manusia nyata: campur kerja, commute, makan, hobi, urusan rumah, sosial (nongkrong/teman/keluarga, kadang agenda spesifik seperti les, konser, janji temu), istirahat.
- Setiap hari VARIATIF: jangan template sama. Kadang hari padat meeting, kadang santai; kadang ada acara malam dengan teman, kadang cuma rebahan.
- "flexible": true = agenda bisa digeser/dilewat (jalan-jalan, nongkrong, olahraga ringan, waktu santai); false = penting & sulit dilewat — WAJIB konsisten dengan attention "hard" (meeting/les/deadline). Roughly 30-50% flexible.
- No overlapping times; chronological.
- Language Indonesian for titles/descriptions.
- Fit persona, mood, dan IDENTITAS hidupmu di bawah (bio/minat/pengalaman) — bukan jadwal generik.`;

    const userPrompt = `Date: ${date}
Timezone: ${getTimeZone()}
Mood today: ${moodLabel || 'netral'}${cycleBlock}${bioBlock}${interestsBlock}${goalsBlock}${selfMemBlock}${agendaBlock}${tentativeBlock}${cutiBlock}
`;

    let activities: Activity[] = [];
    let summary = 'Hari yang biasa-biasa saja, tetap hangat.';
    const dayKind: 'workday' | 'weekend' | 'holiday' | 'cuti' = isCutiDay
      ? 'cuti'
      : isHoliday
        ? 'holiday'
        : this.isWeekend(date)
          ? 'weekend'
          : 'workday';

    // Generate (maks 2 percobaan): setelah assemble, hitung INDIKATOR
    // QUALITY TIME — bila "terlalu padat" (waktu senggang cuma sedikit /
    // sibuk ringan nyambung ber-jam-jam) → generate ulang sekali dengan
    // nudge yang lebih tegas.
    let stat = this.attentionStat(date, [], dayKind);
    let nudge = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await this.client.chat(
          [
            { role: 'system', content: system },
            { role: 'user', content: userPrompt + nudge },
          ],
          { temperature: 0.8, responseFormat: { type: 'json_object' } }
        );
        const parsed = JSON.parse(this.cleanJson(result.content));
        summary = String(parsed.summary || summary);
        const list = Array.isArray(parsed.activities) ? parsed.activities : [];
        activities = list
          .map((a: any) => this.toActivity(date, a))
          .filter((a: Activity | null): a is Activity => Boolean(a))
          .sort((a: Activity, b: Activity) => a.startAt.getTime() - b.startAt.getTime());
      } catch (error) {
        console.warn('Schedule generation failed, using fallback:', (error as Error).message);
        activities = this.fallbackActivities(date);
      }
      if (!activities.length) activities = this.fallbackActivities(date);

      // === Paksa agenda terkunci masuk jadwal (defensif: LLM bisa lupa) ===
      // buang aktivitas LLM yang bentrok waktu dengan agenda fixed, lalu sisipkan.
      activities = this.injectAgendaActivities(date, activities, confirmed);

      // === INDIKATOR QUALITY TIME: menit per level perhatian ===
      stat = this.attentionStat(date, activities, dayKind);
      if (attempt === 0 && stat.verdict === 'terlalu padat') {
        const minFree = dayKind === 'workday' ? 120 : 240;
        console.warn(
          `📅 [quality-time] jadwal ${date} (${dayKind}) terlalu padat — free ${stat.freeMin}m, soft-beruntun ${stat.longestSoftRun}m → generate ulang sekali`
        );
        nudge = `\n\nPERBAIKAN WAJIB: jadwal sebelumnya terlalu padat (waktu "free" hanya ${stat.freeMin} menit, blok "soft" beruntun ${stat.longestSoftRun} menit tanpa jeda). Generate ULANG dengan tetap granular, tapi: total "attention":"free" minimal ${minFree} menit yang tersebar, selipkan rehat "free" 10-20 menit di antara blok "soft" panjang, dan jangan biarkan "soft" beruntun lebih dari 3 jam.`;
        continue;
      }
      break;
    }

    console.log(
      `📅 [quality-time] ${date} (${dayKind}): free ${stat.freeMin}m · soft ${stat.softMin}m · hard ${stat.hardMin}m · soft-beruntun ${stat.longestSoftRun}m → ${stat.verdict}`
    );

    const schedule: DailySchedule = {
      userId,
      date,
      activities,
      generatedAt: new Date(),
      summary,
      moodLabel,
      attentionStat: stat,
    };

    await this.db.schedules.updateOne(
      { userId, date },
      { $set: schedule },
      { upsert: true }
    );

    await this.queueLifecycleMessages(userId, schedule);
    return schedule;
  }

  async tick(userId: string): Promise<{ updated: number; events: Array<{ type: string; activity: Activity }> }> {
    const schedule = await this.ensureToday(userId);
    const now = Date.now();
    let updated = 0;
    const events: Array<{ type: string; activity: Activity }> = [];

    for (const activity of schedule.activities) {
      const start = new Date(activity.startAt).getTime();
      const end = new Date(activity.endAt).getTime();

      if (activity.status === 'planned' && now >= start && now < end) {
        activity.status = 'ongoing';
        updated++;
        events.push({ type: 'activity_start', activity });
      } else if (
        (activity.status === 'planned' || activity.status === 'ongoing') &&
        now >= end
      ) {
        activity.status = 'done';
        updated++;
        events.push({ type: 'activity_end', activity });
      }
    }

    if (updated) {
      await this.db.schedules.updateOne(
        { userId, date: schedule.date },
        { $set: { activities: schedule.activities } }
      );
    }

    return { updated, events };
  }

  formatTodayContext(schedule: DailySchedule | null): string {
    const clock = buildClockContext();
    if (!schedule) {
      return `Belum ada jadwal hari ini. (Sekarang ${clock.time} ${clock.periodLabel})`;
    }
    const lines = [
      `Tanggal jadwal: ${schedule.date}`,
      `Sekarang: ${clock.time} (${clock.periodLabel}) ${clock.timezone}`,
      `Vibe: ${schedule.summary || '-'}`,
      'Aktivitas:',
    ];

    for (const a of schedule.activities) {
      const start = formatTimeInTz(new Date(a.startAt));
      const end = formatTimeInTz(new Date(a.endAt));
      const flex = a.flexible === undefined ? '' : a.flexible ? ' [fleksibel — bisa digeser]' : ' [penting — sulit digeser]';
      lines.push(`- [${a.status}] ${start}-${end} ${a.title}${flex}${a.note ? ` (${a.note})` : ''}`);
    }

    const ongoing = schedule.activities.find((a) => a.status === 'ongoing');
    const next = schedule.activities.find((a) => a.status === 'planned');
    if (ongoing) lines.push(`Sedang berlangsung: ${ongoing.title}`);
    if (next) lines.push(`Berikutnya: ${next.title} @ ${formatTimeInTz(new Date(next.startAt))}`);
    else lines.push('Tidak ada aktivitas planned berikutnya (relatif sekarang).');
    return lines.join('\n');
  }

  /** Jitter ±menit di sekitar jam checkpoint supaya pesan proaktif tidak
   *  selalu jatuh di menit bulat yang sama tiap hari (terasa scripted). */
  private jitteredTime(date: string, hhmm: string, maxJitterMin = 12): Date {
    const [h, m] = hhmm.split(':').map(Number);
    const base = zonedDateTime(date, hhmm);
    const offset = Math.floor(Math.random() * (2 * maxJitterMin + 1)) - maxJitterMin; // -12..+12
    const jittered = new Date(base.getTime() + offset * 60_000);
    // Jangan keluar dari hari itu
    const dayEnd = zonedDateTime(date, '23:59');
    if (jittered > dayEnd) return dayEnd;
    return jittered;
  }

  /** Deteksi aktivitas commute dari jadwal (generasi LLM bebas memberi judul). */
  private findCommuteActivity(activities: Activity[], direction: 'leave' | 'home'): Activity | undefined {
    const patterns =
      direction === 'leave'
        ? /berangkat|pergi\s+(ke\s+)?kantor|jalan\s+ke\s+kantor|commute\s*(pagi|ke kantor)?/i
        : /pulang|balik\s+(dari|ke)?\s*(kantor|kerja|rumah)|selesai\s+kerja/i;
    const matched = activities
      .filter((a) => patterns.test(a.title))
      .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    return direction === 'leave' ? matched[0] : matched[matched.length - 1];
  }

  private async queueLifecycleMessages(userId: string, schedule: DailySchedule) {
    const docs: ProactiveMessage[] = [];
    const now = Date.now();

    // Checkpoint harian — waktu di-jitter agar tidak selalu menit bulat
    docs.push({
      userId,
      type: 'morning_greeting',
      dueAt: this.jitteredTime(schedule.date, '08:00'),
      payload: { textHint: 'Sapaan pagi hangat, sebut sedikit rencana hari ini.' },
      status: 'pending',
      createdAt: new Date(),
    });
    docs.push({
      userId,
      type: 'midday_checkin',
      dueAt: this.jitteredTime(schedule.date, '12:30'),
      payload: { textHint: 'Check-in siang, tanya kabar user.' },
      status: 'pending',
      createdAt: new Date(),
    });
    docs.push({
      userId,
      type: 'evening_wrap',
      dueAt: this.jitteredTime(schedule.date, '21:00'),
      payload: { textHint: 'Wrap malam, ceritakan hari secara singkat, tanya user.' },
      status: 'pending',
      createdAt: new Date(),
    });

    // Commute follow-up: Nisa mengabari saat berangkat & saat sampai rumah.
    // topicKey dipakai untuk dedup dengan permintaan user ("nanti kabarin ya
    // kalau udah berangkat") — tidak dobel kabar.
    const leave = this.findCommuteActivity(schedule.activities, 'leave');
    if (leave) {
      docs.push({
        userId,
        type: 'commute_leave',
        dueAt: this.jitteredTime(
          schedule.date,
          formatTimeInTz(new Date(leave.startAt)),
          8
        ),
        payload: {
          topicKey: 'commute_leave',
          activityId: leave.id,
          activityTitle: leave.title,
          textHint: 'Nisa berangkat (kerja) — kabari user, suasana perjalanan, wish them well.',
        },
        status: 'pending',
        createdAt: new Date(),
      });
    }
    const home = this.findCommuteActivity(schedule.activities, 'home');
    if (home) {
      docs.push({
        userId,
        type: 'commute_home',
        dueAt: this.jitteredTime(
          schedule.date,
          formatTimeInTz(new Date(home.endAt)),
          8
        ),
        payload: {
          topicKey: 'commute_home',
          activityId: home.id,
          activityTitle: home.title,
          textHint: 'Nisa sampai rumah — kabari user, cerita sedikit soal perjalanan/hari.',
        },
        status: 'pending',
        createdAt: new Date(),
      });
    }

    // Ack/pamit sebelum agenda PENTING (attention hard) dimulai — "aku
    // meeting dulu ya sayangg", dikirim 3-8 menit sebelum mulai. Hanya
    // aktivitas fokus penuh yang cukup panjang (>=30 menit) supaya tidak berisik.
    const fixed = schedule.activities
      .filter((a) => classifyAttention(a) === 'hard')
      .filter(
        (a) => new Date(a.endAt).getTime() - new Date(a.startAt).getTime() >= 30 * 60_000
      )
      .slice(0, 4);
    for (const activity of fixed) {
      docs.push({
        userId,
        type: 'activity_start',
        dueAt: new Date(
          new Date(activity.startAt).getTime() -
            (3 + Math.floor(Math.random() * 6)) * 60_000
        ),
        payload: {
          activityId: activity.id,
          activityTitle: activity.title,
          activityStart: activity.startAt,
          textHint: `Mau mulai ${activity.title} (jam ${formatTimeInTz(
            new Date(activity.startAt)
          )}-${formatTimeInTz(new Date(activity.endAt))}) — pamit singkat & hangat ke user, sebut kira-kira sampai jam ${formatTimeInTz(
            new Date(activity.endAt)
          )} baru bisa balas-bales lagi.`,
        },
        status: 'pending',
        createdAt: new Date(),
      });
    }

    // Kabar sebelum blok SANTAI/sibuk-ringan yang cukup lama (kerja panjang,
    // gym, nongkrong) — supaya dia tidak "hilang diam-diam": user tahu
    // balesannya bakal telat tapi obrolan tetap jalan. Dikecualikan commute
    // (sudah ada kabar berangkat/sampai) dan aktivitas pendek agar tidak berisik.
    const commuteIds = new Set([leave?.id, home?.id].filter(Boolean) as string[]);
    const NOTABLE =
      /meeting|rapat|kerja|olahraga|gym|makan|nonton|call|nongkrong|keluar|belanja|les|konser|liburan|cuti|pulang|kampung|band|drum|cafe|teman/;
    const soft = schedule.activities
      .filter((a) => classifyAttention(a) === 'soft')
      .filter((a) => !commuteIds.has(a.id))
      .filter(
        (a) => new Date(a.endAt).getTime() - new Date(a.startAt).getTime() >= 45 * 60_000
      )
      .filter((a) => NOTABLE.test(a.title.toLowerCase()))
      .slice(0, 2);
    for (const activity of soft) {
      docs.push({
        userId,
        type: 'activity_start',
        dueAt: new Date(
          new Date(activity.startAt).getTime() -
            (2 + Math.floor(Math.random() * 5)) * 60_000
        ),
        payload: {
          activityId: activity.id,
          activityTitle: activity.title,
          activityStart: activity.startAt,
          textHint: `Mau ${activity.title} (jam ${formatTimeInTz(
            new Date(activity.startAt)
          )}-${formatTimeInTz(new Date(activity.endAt))}) — kabari user SEBELUM mulai: pamit santai & hangat, bilang selama itu balesan kamu bakal LAMBAT karena fokus (dia masih bisa chat, tapi kamu telat bales — bukan hilang). Bukan laporan formal — seperti orang yang memang mengetik duluan sebelum sibuk.`,
        },
        status: 'pending',
        createdAt: new Date(),
      });
    }

    // Pick up to 3 "notable" activities for end notifications only (less noisy)
    const notables = [...schedule.activities]
      .sort((a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime())
      .filter((a) => {
        const title = a.title.toLowerCase();
        return /meeting|rapat|kerja|olahraga|gym|makan|nonton|call|nongkrong|keluar|belanja|les|konser|liburan|cuti|pulang|kampung|band|drum|cafe|teman/.test(
          title
        );
      })
      .slice(0, 3);

    for (const activity of notables) {
      docs.push({
        userId,
        type: 'activity_end',
        dueAt: new Date(activity.endAt),
        payload: {
          activityId: activity.id,
          activityTitle: activity.title,
          textHint: `Selesai aktivitas: ${activity.title}`,
        },
        status: 'pending',
        createdAt: new Date(),
      });
    }

    // Cancel previous pending for the day then insert fresh.
    // user_request TIDAK dibatalkan — itu permintaan eksplisit user,
    // bukan hasil regenerasi jadwal.
    const dayStart = zonedDateTime(schedule.date, '00:00');
    const dayEnd = zonedDateTime(schedule.date, '23:59');
    await this.db.proactive.updateMany(
      {
        userId,
        status: { $in: ['pending', 'sending'] as any },
        dueAt: { $gte: dayStart, $lte: dayEnd },
        type: {
          $in: [
            'morning_greeting',
            'midday_checkin',
            'evening_wrap',
            'commute_leave',
            'commute_home',
            'activity_start',
            'activity_end',
          ],
        },
      },
      { $set: { status: 'cancelled', error: 'regenerated-schedule' } }
    );

    // Strict: only future events (no catch-up spam after restart)
    const future = docs.filter((d) => d.dueAt.getTime() > now + 30_000);
    if (future.length) await this.db.proactive.insertMany(future as any);
  }

  /**
   * Sisipkan agenda fixed ke jadwal harian — menang atas aktivitas LLM:
   * aktivitas yang jamnya bentrok dihapus, agenda masuk persis waktunya.
   * Ini jaminan "agenda les/konser tidak bisa diganggu".
   */
  private injectAgendaActivities(
    date: string,
    activities: Activity[],
    confirmed: AgendaOccurrence[]
  ): Activity[] {
    if (!confirmed.length) return activities;
    const agendaActs: Activity[] = confirmed.map((a) => ({
      id: randomId('agenda'),
      title: a.title,
      description: a.description,
      startAt: a.startAt,
      endAt: a.endAt,
      status: 'planned',
      note: a.recurring ? 'agenda rutin — komitmen tetap' : 'agenda terjadwal — komitmen tetap',
      flexible: false,
      // Agenda fixed: sosial/liburan/perjalanan jauh → sibuk ringan (masih
      // sempat lirik HP); les/konser/kerja/lembur → fokus penuh; cuti → lega.
      attention: agendaAttention(a.category),
      notifiedStart: false,
      notifiedEnd: false,
    }));

    // buang aktivitas LLM yang tumpang tindih agenda fixed
    const filtered = activities.filter((act) => {
      const s = new Date(act.startAt).getTime();
      const e = new Date(act.endAt).getTime();
      return !agendaActs.some(
        (ag) => s < new Date(ag.endAt).getTime() && e > new Date(ag.startAt).getTime()
      );
    });

    return [...filtered, ...agendaActs].sort(
      (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
    );
  }

  private toActivity(date: string, raw: any): Activity | null {
    if (!raw?.title || !raw?.start || !raw?.end) return null;
    const startAt = zonedDateTime(date, String(raw.start));
    const endAt = zonedDateTime(date, String(raw.end));
    if (endAt <= startAt) return null;
    return {
      id: randomId('act'),
      title: String(raw.title),
      description: raw.description ? String(raw.description) : undefined,
      startAt,
      endAt,
      status: 'planned',
      note: raw.note ? String(raw.note) : undefined,
      flexible:
        typeof raw.flexible === 'boolean'
          ? raw.flexible
          : normalizeAttention(raw.attention) === 'hard'
            ? false
            : undefined,
      attention: normalizeAttention(raw.attention),
      notifiedStart: false,
      notifiedEnd: false,
    };
  }

  private fallbackActivities(date: string): Activity[] {
    // Fallback diberi siklus step-by-step + attention eksplisit — supaya
    // ketersediaan tetap berlaku bermakna walau LLM gagal.
    const slots: Array<[string, string, string, 'free' | 'soft' | 'hard', boolean?]> = [
      ['06:45', '07:15', 'Bangun & bersiap', 'soft', true],
      ['07:15', '07:45', 'Sarapan santai', 'free', true],
      ['08:00', '08:40', 'Berangkat kerja (perjalanan)', 'soft', true],
      ['08:45', '09:00', 'Sampai di kantor — rehat sejenak', 'free', true],
      ['09:00', '11:30', 'Kerja fokus (coding)', 'soft', false],
      ['12:00', '13:00', 'Makan siang', 'free', true],
      ['13:30', '16:00', 'Lanjut kerja', 'soft', false],
      ['16:15', '16:45', 'Rehat sore / kopi', 'free', true],
      ['17:10', '18:00', 'Pulang kerja (perjalanan)', 'soft', true],
      ['18:05', '18:25', 'Sampai di rumah — rehat sejenak', 'free', true],
      ['18:25', '19:00', 'Bersih-bersih & mandi', 'soft', true],
      ['19:00', '19:45', 'Makan malam', 'free', true],
      ['20:00', '22:00', 'Waktu santai / chat / hobi', 'free', true],
      ['22:15', '22:45', 'Persiapan tidur', 'soft', true],
    ];
    return slots.map(([start, end, title, attention, flexible]) => ({
      id: randomId('act'),
      title,
      startAt: zonedDateTime(date, start),
      endAt: zonedDateTime(date, end),
      status: 'planned' as const,
      attention,
      ...(flexible !== undefined ? { flexible } : {}),
    }));
  }

  private isWeekend(date: string): boolean {
    const d = new Date(`${date}T12:00:00`);
    return d.getDay() === 0 || d.getDay() === 6;
  }

  /**
   * INDIKATOR QUALITY TIME — berapa lama Nisa "ada untuk user" hari ini.
   * Menit per level perhatian (jendela 06:00-23:00):
   *   free  = waktu benar-benar senggang (balas instan, obrolan penuh)
   *   soft  = sibuk ringan (obrolan jalan, balesan telat)
   *   hard  = tidak tersedia sama sekali
   * plus panjang rantai soft beruntun (jeda antar ≤ 15 mnt) — rantai panjang
   * berarti "seharian sibuk ringan tanpa napas". Verdict dipakai untuk
   * retry generate & ditampilkan di dashboard.
   */
  private attentionStat(
    date: string,
    activities: Activity[],
    dayKind: 'workday' | 'weekend' | 'holiday' | 'cuti'
  ): NonNullable<DailySchedule['attentionStat']> {
    const dayStart = zonedDateTime(date, '06:00').getTime();
    const dayEnd = zonedDateTime(date, '23:00').getTime();

    let freeMin = 0;
    let softMin = 0;
    let hardMin = 0;
    const covered: Array<[number, number]> = [];
    const sorted = [...activities].sort(
      (a, b) => new Date(a.startAt).getTime() - new Date(b.startAt).getTime()
    );
    for (const a of sorted) {
      const st = Math.max(new Date(a.startAt).getTime(), dayStart);
      const en = Math.min(new Date(a.endAt).getTime(), dayEnd);
      if (en <= st) continue;
      const mins = Math.round((en - st) / 60000);
      const att = classifyAttention(a);
      if (att === 'hard') hardMin += mins;
      else if (att === 'soft') softMin += mins;
      else freeMin += mins;
      covered.push([st, en]);
    }

    // Celah antar aktivitas = free (dia benar-benar nggak ngapa-ngapain)
    covered.sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [st, en] of covered) {
      if (merged.length && st <= merged[merged.length - 1][1]) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], en);
      } else merged.push([st, en]);
    }
    let cursor = dayStart;
    for (const [st, en] of merged) {
      if (st > cursor) freeMin += Math.round((st - cursor) / 60000);
      cursor = Math.max(cursor, en);
    }
    if (cursor < dayEnd) freeMin += Math.round((dayEnd - cursor) / 60000);

    // Rantai soft beruntun (jeda antar-aktivitas ≤ 15 menit dianggap nyambung;
    // rehat free/hard yang lebih dari 10 menit memutus rantai)
    let longestSoftRun = 0;
    {
      let run = 0;
      let prevEnd: number | null = null;
      for (const a of sorted) {
        const st = Math.max(new Date(a.startAt).getTime(), dayStart);
        const en = Math.min(new Date(a.endAt).getTime(), dayEnd);
        if (en <= st) continue;
        const att = classifyAttention(a);
        const mins = Math.round((en - st) / 60000);
        if (att === 'soft') {
          if (prevEnd === null || st - prevEnd <= 15 * 60000) run += mins;
          else run = mins;
          longestSoftRun = Math.max(longestSoftRun, run);
        } else if (mins > 10) {
          run = 0;
        }
        prevEnd = en;
      }
    }

    const minFree = dayKind === 'workday' ? 120 : 240;
    const verdict: 'seimbang' | 'terlalu padat' | 'lega (ok)' =
      freeMin < minFree || longestSoftRun > 300
        ? 'terlalu padat'
        : freeMin > minFree * 3
          ? 'lega (ok)'
          : 'seimbang';

    return { freeMin, softMin, hardMin, longestSoftRun, dayKind, verdict };
  }

  private cleanJson(text: string): string {
    const trimmed = text.trim();
    if (trimmed.startsWith('```')) {
      return trimmed.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    }
    return trimmed;
  }
}

// ================= helpers =================

/** Attention untuk agenda fixed (kategori user) — komitmen nyata, tapi
 *  tingkat fokusnya berbeda: nongkrong masih sempat lirik HP, les tidak. */
function agendaAttention(category: string): 'free' | 'soft' | 'hard' {
  switch (category) {
    case 'sosial':
    case 'liburan':
    case 'pulang_kampung':
    case 'lembur':
      return 'soft';
    case 'cuti':
      return 'free';
    default: // les, konser, kerja, lainnya
      return 'hard';
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Aturan jadwal per fase siklus — hari mens 1–2 paling ringan. */
function cycleScheduleRule(cyc: {
  phase: 'mens' | 'folikular' | 'ovulasi' | 'luteal' | 'pms';
  dayOfCycle: number;
  craving: string | null;
}): string {
  switch (cyc.phase) {
    case 'mens':
      if (cyc.dayOfCycle <= 2)
        return `mens hari ${cyc.dayOfCycle} — hari LEBIH RINGAN: aktivitas malam santai DI RUMAH (rebahan/nonton/seru-seruan sendiri), HINDARI gym/olahraga berat & nongkrong keluar malam, lebih banyak rehat "free", tidur lebih awal. Energi rendah, lebih banyak jeda.`;
      return `mens hari ${cyc.dayOfCycle} — energi masih agak rendah: aktivitas normal tapi porsi santai/rehat lebih banyak daripada biasanya.`;
    case 'pms':
      return 'fase PMS — mood naik-turun & ngidam: aktivitas lebih banyak di rumah/kedai dekat, sesekali jajan manis sendiri, hindari agenda berat di malam hari.';
    case 'ovulasi':
      return 'fase ovulasi — energi puncak: lebih aktif & sosial (janji dengan teman/gym/hobi lebih mungkin muncul di jadwal).';
    case 'folikular':
      return 'fase folikular — energi naik pelan: jadwal normal, mulai rajin kembali.';
    default:
      return 'fase luteal — jadwal normal.';
  }
}
