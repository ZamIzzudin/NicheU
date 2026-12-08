import {
  Activity,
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

export class ScheduleService {
  constructor(
    private db: Database,
    private client: Client,
    private agendaService?: AgendaService,
    private memoryService?: MemoryService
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

  async generateForDate(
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

    const agendaBlock = confirmed.length
      ? `\nAGENDA TERKUNCI HARI INI (WAJIB ada di jadwal PERSIS di jam ini, jangan diubah/digeser/digabung — ini komitmen nyata, mis. les/konser/cuti/pulang kampung):\n${confirmed
          .map(
            (a) =>
              `- ${pad2(new Date(a.startAt).getHours())}:${pad2(new Date(a.startAt).getMinutes())}-${pad2(
                new Date(a.endAt).getHours()
              )}:${pad2(new Date(a.endAt).getMinutes())} ${a.title}${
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
      "note": "optional"
    }
  ]
}
Rules:
- 7 to 11 activities between 06:30 and 22:30 local time.
${isCutiDay || isHoliday ? '- HARI INI BUKAN HARI KERJA NORMAL: sesuaikan total (tidak ada kerja/commune kantor).\n' : '- SELALU sertakan aktivitas commute: "Berangkat kerja" (perjalanan ke kantor, ~30-45 menit) dan "Pulang kerja" / "Pulang dari kantor" (perjalanan pulang). Jam kerja inti kira-kira 09:00-17:00 tapi boleh bervariasi realistis (kadang mulai 08:30, kadang lembur sampai 18:00).\n'}- Kehidupan HARUS terasa kompleks seperti manusia nyata: campur kerja, commute, makan, hobi, urusan rumah, sosial (nongkrong/teman/keluarga, kadang agenda spesifik seperti les, konser, janji temu), istirahat.
- Setiap hari VARIATIF: jangan template sama. Kadang hari padat meeting, kadang santai; kadang ada acara malam dengan teman, kadang cuma rebahan.
- "flexible": true = agenda bisa digeser/dilewat (jalan-jalan, nongkrong, olahraga ringan, waktu santai); false = penting & sulit dilewat (meeting kerja, deadline, ujian/les, janji penting dengan orang lain). Roughly 30-50% flexible.
- No overlapping times; chronological.
- Language Indonesian for titles/descriptions.
- Fit persona, mood, dan IDENTITAS hidupmu di bawah (bio/minat/pengalaman) — bukan jadwal generik.`;

    const userPrompt = `Date: ${date}
Timezone: ${getTimeZone()}
Mood today: ${moodLabel || 'netral'}
Persona: ${persona ? JSON.stringify({
      name: persona.name,
      role: persona.role,
      traits: persona.traits,
      speechStyle: persona.speechStyle,
    }) : 'warm partner'}${bioBlock}${interestsBlock}${goalsBlock}${selfMemBlock}${agendaBlock}${tentativeBlock}${cutiBlock}
`;

    let activities: Activity[] = [];
    let summary = 'Hari yang biasa-biasa saja, tetap hangat.';

    try {
      const result = await this.client.chat(
        [
          { role: 'system', content: system },
          { role: 'user', content: userPrompt },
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

    const schedule: DailySchedule = {
      userId,
      date,
      activities,
      generatedAt: new Date(),
      summary,
      moodLabel,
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

    // Pamit sebelum agenda PENTING dimulai — "aku les dulu ya sayangg",
    // dikirim 3-8 menit sebelum mulai. Hanya aktivitas [penting] yang
    // cukup panjang (>=30 menit) supaya tidak berisik.
    const fixed = schedule.activities
      .filter((a) => a.flexible === false)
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

    // Pamit sebelum agenda SANTAI yang cukup lama (nongkrong, kumpul teman,
    // meeting panjang) — supaya dia tidak "hilang diam-diam": user tahu
    // balesannya bakal lambat. Dikecualikan commute (sudah ada kabar
    // berangkat/sampai) dan aktivitas pendek supaya tidak berisik.
    const commuteIds = new Set([leave?.id, home?.id].filter(Boolean) as string[]);
    const NOTABLE =
      /meeting|rapat|kerja|olahraga|gym|makan|nonton|call|nongkrong|keluar|belanja|les|konser|liburan|cuti|pulang|kampung|band|drum|cafe|teman/;
    const soft = schedule.activities
      .filter((a) => a.flexible !== false)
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
          textHint: `Mau ${activity.title} (jam ${formatTimeInTz(
            new Date(activity.startAt)
          )}-${formatTimeInTz(new Date(activity.endAt))}) — kabari user SEBELUM mulai: pamit santai & hangat, bilang selama itu balesnya bakal lambat, kira-kira selesai jam ${formatTimeInTz(
            new Date(activity.endAt)
          )} baru aktif lagi. Bukan laporan formal — seperti orang yang memang mengetik duluan sebelum sibuk.`,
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
      flexible: typeof raw.flexible === 'boolean' ? raw.flexible : undefined,
      notifiedStart: false,
      notifiedEnd: false,
    };
  }

  private fallbackActivities(date: string): Activity[] {
    const slots = [
      ['07:30', '08:00', 'Bangun & sarapan'],
      ['09:00', '11:00', 'Kerja / urusan online'],
      ['12:00', '13:00', 'Makan siang'],
      ['13:30', '15:30', 'Lanjut aktivitas harian'],
      ['16:00', '17:00', 'Olahraga ringan / jalan'],
      ['18:30', '19:30', 'Makan malam'],
      ['20:00', '21:00', 'Waktu santai / chat'],
      ['21:30', '22:00', 'Persiapan tidur'],
    ];
    return slots.map(([start, end, title]) => ({
      id: randomId('act'),
      title,
      startAt: zonedDateTime(date, start),
      endAt: zonedDateTime(date, end),
      status: 'planned' as const,
    }));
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

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}
