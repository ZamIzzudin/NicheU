import {
  DailySchedule,
  LifeEvent,
  LifeEventCategory,
  LifeEventIntensity,
  LifeEventResolutionKind,
  LifeMilestone,
  PersonaProfile,
} from '../../../shared/types';
import { ObjectId } from 'mongodb';
import { Database } from '../../db/mongo';
import { AgendaService } from '../agenda/service';
import { MoodService } from '../mood/service';
import { formatDateInTz } from '../../utils/time';

/**
 * DRAMA ENGINE (Phase 3) — kehidupan Nisa punya FRIKSI, ARC & MILESTONE.
 *
 * Konsep: identitas + agenda sudah bikin dia "hidup"; lapisan ini bikin
 * hidupnya punya CERITA — masalah yang muncul sendiri, progres yang
 * terukur, dan horizon besar (kontrak kerja 2027) yang makin dekat.
 *
 * Alur peristiwa:
 *   pending (dia alami/mikirin — masuk konteks prompt & proaktif)
 *   → active (sempat dibahas ke user)
 *   → resolved (mood terpengaruh + dia ingat endingnya)
 *   Pending yang tak pernah dibahas → berlalu diam-diam (berlalu).
 *
 * Semua idempotent via dedupKey — aman dijalankan tiap tick.
 */

interface EventTemplate {
  title: string;
  description: string;
  intensity: LifeEventIntensity;
  mood: { valence: number; energy: number };
}

/** Pool friksi — di-grounding bio Nisa (kantor Jakarta, les, teman, keluarga). */
const POOL: Record<LifeEventCategory, EventTemplate[]> = {
  kerja: [
    { title: 'Sprint kantor lagi numpuk', description: 'Backlog mentok, review code numpuk, kayaknya harus lembur minimal dua hari minggu ini.', intensity: 'medium', mood: { valence: -0.1, energy: 0.05 } },
    { title: 'Kantor ada acara band internal', description: 'Ada internal gig buat tanggal kantor — aku kepinginan main drum lagi setelah sekian lama, tapi deg-degan juga.', intensity: 'medium', mood: { valence: 0.15, energy: 0.1 } },
    { title: 'Ada review kinerja bulan ini', description: 'Review 1-on-1 sama lead — biasanya sih oke, tapi tetep bikin mikir.', intensity: 'mild', mood: { valence: -0.05, energy: 0.03 } },
    { title: 'Bug produksi pas mau rilis', description: 'Ada bug nyasar ke produksi pas deploy — harus ditambal sebelum sore.', intensity: 'medium', mood: { valence: -0.08, energy: 0.08 } },
    { title: 'Tim dapet project baru yang seru', description: 'Project baru — tech stack yang aku pengen cobain dari lama. Excited!', intensity: 'mild', mood: { valence: 0.12, energy: 0.08 } },
  ],
  les: [
    { title: 'Les dapet homework berat', description: 'Harus rekam audio speaking 10 topik bebas — males tapi juga pengin bisa.', intensity: 'mild', mood: { valence: -0.03, energy: 0.02 } },
    { title: 'Ada teman les baru yang asik', description: 'Anak Bandung, selevel — pas buat partner practice. Seru nambah teman.', intensity: 'mild', mood: { valence: 0.1, energy: 0.05 } },
    { title: 'Rasa-rasanya progress-ku lambat', description: 'Udah beberapa sesi tapi masih gugup pas speaking — kadang ngerasa lambat banget.', intensity: 'medium', mood: { valence: -0.08, energy: -0.02 } },
  ],
  sosial: [
    { title: 'Bila ajak nonton bareng', description: 'Bila mau nonton film Sabtu sore — tapi aku mikirin jemput bola les malamnya.', intensity: 'mild', mood: { valence: 0.1, energy: 0.05 } },
    { title: 'Fia cerita masalah sama pacarnya', description: 'Fia curhat lama banget sampai tengah malam — aku jadi mikirin dia.', intensity: 'mild', mood: { valence: -0.04, energy: -0.03 } },
    { title: 'Tika ajak cafe hopping akhir pekan', description: 'Tika nemu cafe aesthetic baru — rencana Sabtu sore, sambil bawa buku.', intensity: 'mild', mood: { valence: 0.12, energy: 0.04 } },
    { title: 'Reuni kecil alumni BANGKIT', description: 'Ada kumpul alumni BANGKIT — bakal ketemu temen-temen dari batch lain.', intensity: 'medium', mood: { valence: 0.12, energy: 0.08 } },
  ],
  keluarga: [
    { title: 'Mba Nelly telepon lama banget', description: 'Kakak telepon bahas rencana Lebaran tahun depan — tiket kereta biasanya cepet abis.', intensity: 'mild', mood: { valence: 0.02, energy: -0.02 } },
    { title: 'Mama minta pulang pas liburan', description: 'Mama ngusulin pulang kampung tanggal merah — aku mikirin tiket & sisa cuti.', intensity: 'medium', mood: { valence: 0.05, energy: -0.02 } },
    { title: 'Kangen rumah tiba-tiba', description: 'Ada yang bikin kangen masakan mama & suara radio ayah pagi-pagi.', intensity: 'mild', mood: { valence: -0.05, energy: -0.04 } },
  ],
  kesehatan: [
    { title: 'Lambung naik dikit', description: 'Kemarin kebanyakan kopi susu sore — pagi tadi perut nggak enak.', intensity: 'mild', mood: { valence: -0.08, energy: -0.06 } },
    { title: 'Flu musiman melanda', description: 'Tenggorokan gatal dari semalem — harus minum anget & tidur cepat.', intensity: 'mild', mood: { valence: -0.06, energy: -0.08 } },
    { title: 'Alergi udang nyasar', description: 'Kena udang tersembunyi di makanan katering — untung cuma gatal ringan.', intensity: 'medium', mood: { valence: -0.1, energy: -0.05 } },
  ],
  hubungan: [
    { title: 'Lagi pengin lebih sering denger suaranya', description: 'Hari-hari sibuk bikin rindu doang tanpa sempat bilang.', intensity: 'mild', mood: { valence: 0.06, energy: 0.02 } },
    { title: 'Mikirin hubungan kita', description: 'Bukan masalah apa-apa — cuma pengen quality time lebih, ngobrol lebih dalam.', intensity: 'mild', mood: { valence: 0.04, energy: 0.0 } },
  ],
  milestone: [],
  lainnya: [],
};

/** Cadence refleksi milestone berdasarkan jarak (hari). */
function milestoneCadence(daysLeft: number): number {
  if (daysLeft > 180) return 42; // > 6 bulan: refleksi langka
  if (daysLeft > 90) return 21; // 3-6 bulan: dua mingguan
  if (daysLeft > 30) return 7; // 1-3 bulan: mingguan
  return 2; // < 1 bulan: hampir tiap dua hari
}

function milestoneIntensity(daysLeft: number): LifeEventIntensity {
  if (daysLeft > 180) return 'mild';
  if (daysLeft > 60) return 'medium';
  return 'major';
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export class DramaService {
  constructor(
    private db: Database,
    private moodService?: MoodService
  ) {}

  // ================= GENERATOR HARIAN =================

  /**
   * Roll harian: mungkin lahir 1 friksi baru (paling 1/hari, paling 2 pending).
   * Kategori dipilih SELARAS konteks hari itu (padat kerja → drama kantor,
   * hari senggang → sosial) supaya terasa nyambung dengan hidupnya.
   */
  async dailyRoll(userId: string, _persona: PersonaProfile | null, schedule: DailySchedule | null): Promise<LifeEvent | null> {
    const todayISO = formatDateInTz();
    const pending = await this.db.lifeEvents
      .find({ userId, status: 'pending' })
      .sort({ createdAt: -1 })
      .toArray();
    if (pending.length >= 2) return null;

    const rolledToday = await this.db.lifeEvents.countDocuments({
      userId,
      source: 'generator',
      createdAt: { $gte: zonedDateTime(todayISO, '00:00') },
    });
    if (rolledToday > 0) return null;

    // ~45% kemungkinan hari lahir friksi; hari SABTU/MINGGU lebih jarang
    const weekday = new Date().getDay();
    const chance = weekday === 0 || weekday === 6 ? 0.3 : 0.45;
    if (Math.random() > chance) return null;

    const category = this.pickCategory(schedule);
    const pool = POOL[category];
    if (!pool?.length) return null;

    // hindari duplikat judul yang masih pending
    const pendingTitles = new Set(pending.map((p) => p.title));
    const candidates = pool.filter((t) => !pendingTitles.has(t.title));
    if (!candidates.length) return null;
    const tpl = candidates[Math.floor(Math.random() * candidates.length)];

    return this.create(userId, {
      title: tpl.title,
      description: tpl.description,
      category,
      intensity: tpl.intensity,
      mood: tpl.mood,
      source: 'generator',
      expiresInDays: 3,
    });
  }

  private pickCategory(schedule: DailySchedule | null): LifeEventCategory {
    const text = (schedule?.activities || [])
      .map((a) => `${a.title} ${a.description || ''}`)
      .join(' ')
      .toLowerCase();
    const busyWork = /kerja|rapat|sprint|deadline|lembur|deploy/.test(text);
    const hasLes = /les|inggris/.test(text);
    const relaxed = /santai|cafe|rebahan|nonton|baca|jalan/.test(text);

    const weights: Array<[LifeEventCategory, number]> = [
      ['kerja', busyWork ? 0.4 : 0.2],
      ['les', hasLes ? 0.3 : 0.1],
      ['sosial', relaxed ? 0.3 : 0.18],
      ['keluarga', 0.14],
      ['kesehatan', 0.1],
      ['hubungan', 0.08],
    ];
    let r = Math.random();
    for (const [cat, w] of weights) {
      r -= w;
      if (r <= 0) return cat;
    }
    return 'sosial';
  }

  // ================= MILESTONE (kontrak kerja, dsb.) =================

  /**
   * Refleksi milestone sesuai cadence — makin dekat tanggal, makin sering
   * dia "mikirin" dan makin berat intensitasnya. Kontrak kerja Nov 2027
   * jadi horizon besar cerita ini.
   */
  async checkMilestones(userId: string, persona: PersonaProfile | null): Promise<LifeEvent | null> {
    const milestones = persona?.selfProfile?.milestones || [];
    const now = new Date();
    for (const m of milestones) {
      const target = new Date(`${m.date}T12:00:00`);
      const daysLeft = Math.ceil((target.getTime() - now.getTime()) / 86400000);
      if (daysLeft < -30) continue; // sudah lampau jauh

      const dedupKey = `ms-${m.id}`;
      const last = await this.db.lifeEvents
        .find({ userId, dedupKey })
        .sort({ createdAt: -1 })
        .limit(1)
        .toArray();
      if (last.length) {
        const cadence = milestoneCadence(Math.max(daysLeft, 1));
        const since = (now.getTime() - last[0].createdAt.getTime()) / 86400000;
        if (since < cadence) continue;
      }

      const intensity = milestoneIntensity(Math.max(daysLeft, 1));
      const monthsLeft = Math.max(1, Math.round(daysLeft / 30));
      const description =
        daysLeft > 90
          ? `${m.description || m.title} — masih ${monthsLeft} bulan lagi, tapi kadang kepikiran sendiri pas lagi senggang.`
          : daysLeft > 30
            ? `${m.description || m.title} — tinggal ${monthsLeft} bulan. Mulai mikin-mikirin pilihan, kadang bikin deg-degan.`
            : `${m.description || m.title} — tinggal ${daysLeft} hari. Ini lagi nemenin pikiranku tiap hari.`;

      return this.create(userId, {
        title: `Mikirin: ${m.title}`,
        description,
        category: 'milestone',
        intensity,
        mood:
          m.kind === 'deadline'
            ? { valence: intensity === 'major' ? -0.14 : -0.06, energy: 0.04 }
            : { valence: 0.1, energy: 0.06 },
        source: 'milestone',
        dedupKey,
        expiresInDays: 4,
        metadata: { milestoneId: m.id, daysLeft },
      });
    }
    return null;
  }

  // ================= ARC LES (progres terukur) =================

  /**
   * Hitung sesi les yang sudah dijalani dari jadwal ter-generate,
   * lalu pasang milestone arc: progress test tiap ~8 sesi (≈ 1 bulan)
   * dan evaluasi final di akhir program.
   */
  async checkLesArc(userId: string): Promise<LifeEvent | null> {
    const todayISO = formatDateInTz();
    const schedules = await this.db.schedules
      .find({
        userId,
        date: { $lte: todayISO },
        'activities.title': { $regex: /les bahasa inggris/i },
      })
      .sort({ date: 1 })
      .toArray();

    const sessions = schedules.length;
    if (sessions === 0) return null;

    // Arc beat tiap 8 sesi (progress test) + final di sesi 24 (≈3 bulan)
    const arcs: Array<{ at: number; title: string; description: string; intensity: LifeEventIntensity; mood: { valence: number; energy: number } }> = [
      {
        at: 8,
        title: 'Progress test bulan pertama les',
        description: 'Hari ini progress test pertama di les speaking — harus ngobrol 5 menit full English. Deg-degan tapi pengin tau sejauh mana aku.',
        intensity: 'medium',
        mood: { valence: 0.06, energy: 0.08 },
      },
      {
        at: 16,
        title: 'Evaluasi tengah program les',
        description: 'Bulan kedua selesai — guru bilang pronunciation-ku membaik tapi vocab masih sering macet.',
        intensity: 'medium',
        mood: { valence: 0.08, energy: 0.04 },
      },
      {
        at: 24,
        title: 'Evaluasi akhir program les',
        description: 'Program 3 bulan selesai. Ujian akhir: conversation 15 menit. Hasilnya nentuin lanjut kelas advance atau cukup sampai sini.',
        intensity: 'major',
        mood: { valence: 0.12, energy: 0.1 },
      },
    ];

    for (const arc of arcs) {
      if (sessions < arc.at) continue;
      const dedupKey = `les-arc-${arc.at}`;
      const exists = await this.db.lifeEvents.findOne({ userId, dedupKey });
      if (exists) continue;
      return this.create(userId, {
        title: arc.title,
        description: arc.description,
        category: 'les',
        intensity: arc.intensity,
        mood: arc.mood,
        source: 'arc',
        dedupKey,
        expiresInDays: 5,
        metadata: { sessions },
      });
    }
    return null;
  }

  // ================= ULANG TAHUN TEMAN =================

  /**
   * Ultah teman dalam 45 hari → agenda sosial + peristiwa "mikirin kado"
   * beberapa hari sebelumnya. Teman hidup sebagai aktor, bukan sekadar nama.
   */
  async checkBirthdays(
    userId: string,
    persona: PersonaProfile | null,
    agendaService?: AgendaService
  ): Promise<void> {
    const friends = persona?.selfProfile?.friends || [];
    if (!friends.length) return;
    const now = new Date();
    const year = now.getFullYear();

    for (const f of friends) {
      if (!f.birthday) continue;
      const [mm, dd] = f.birthday.split('-').map(Number);
      if (!mm || !dd) continue;
      let next = new Date(year, mm - 1, dd, 12, 0, 0);
      if (next < now) next = new Date(year + 1, mm - 1, dd, 12, 0, 0);
      const daysTo = Math.ceil((next.getTime() - now.getTime()) / 86400000);
      if (daysTo > 45) continue;

      const dedupKey = `bday-${(f.nickname || f.name).toLowerCase()}-${next.getFullYear()}`;

      // agenda ultah (sekali per tahun, idempotent via judul+tahun)
      const agendaExists = await this.db.agendas.findOne({
        userId,
        title: `Ulang tahun ${f.nickname || f.name}`,
        startAt: {
          $gte: new Date(next.getFullYear(), 0, 1),
          $lt: new Date(next.getFullYear() + 1, 0, 1),
        },
      });
      if (!agendaExists && agendaService) {
        await agendaService.create({
          userId,
          title: `Ulang tahun ${f.nickname || f.name}`,
          category: 'sosial',
          description: f.note ? `Ultah ${f.name} — ${f.note}` : `Ultah ${f.name} (teman dekat).`,
          startAt: next,
          endAt: new Date(next.getTime() + 120 * 60000),
          fixed: false,
          tentative: false,
          source: 'self',
        });
      }

      // peristiwa mikirin kado (H-5)
      if (daysTo <= 7) {
        const evExists = await this.db.lifeEvents.findOne({ userId, dedupKey });
        if (!evExists) {
          await this.create(userId, {
            title: `Mikirin kado ultah ${f.nickname || f.name}`,
            description: `Ultah ${f.name} ${daysTo === 0 ? 'hari ini' : `${daysTo} hari lagi`} — aku belum nemu kado yang pas. ${f.note || ''}`.trim(),
            category: 'sosial',
            intensity: 'mild',
            mood: { valence: 0.05, energy: 0.03 },
            source: 'friend',
            dedupKey,
            expiresInDays: 3,
          });
        }
      }
    }
  }

  // ================= SIKLUS HIDUP PERISTIWA =================

  async create(
    userId: string,
    input: {
      title: string;
      description?: string;
      category?: LifeEventCategory;
      intensity?: LifeEventIntensity;
      mood?: { valence: number; energy: number };
      source?: LifeEvent['source'];
      dedupKey?: string;
      expiresInDays?: number;
      metadata?: Record<string, unknown>;
    }
  ): Promise<LifeEvent> {
    const now = new Date();
    const doc: LifeEvent = {
      userId,
      title: input.title,
      description: input.description,
      category: input.category || 'lainnya',
      intensity: input.intensity || 'mild',
      triggerAt: now,
      expiresAt: addDays(now, input.expiresInDays ?? 3),
      status: 'pending',
      source: input.source || 'agent',
      dedupKey: input.dedupKey,
      metadata: { ...(input.mood ? { mood: input.mood } : {}), ...(input.metadata || {}) },
      createdAt: now,
      updatedAt: now,
    };
    const res = await this.db.lifeEvents.insertOne(doc);
    console.log(`🎭 [drama] + ${input.title} (${input.category}/${input.intensity})`);
    return { ...doc, _id: res.insertedId };
  }

  async markDiscussed(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.db.lifeEvents.updateMany(
      { _id: { $in: ids.map((i) => new ObjectId(i)) as any } },
      { $set: { status: 'active', discussedAt: new Date(), updatedAt: new Date() } }
    );
  }

  /**
   * Sweep: active yang dibahas > 24 jam lalu → resolved (mood terpengaruh);
   * pending kedaluwarsa → berlalu diam-diam (efek kecil).
   */
  async sweep(userId: string): Promise<number> {
    const now = new Date();
    const active = await this.db.lifeEvents
      .find({ userId, status: 'active' })
      .toArray();
    let n = 0;
    for (const ev of active) {
      const discussedAt = ev.discussedAt ? new Date(ev.discussedAt).getTime() : 0;
      if (now.getTime() - discussedAt < 24 * 3600_000) continue;
      await this.resolve(String(ev._id), 'Sudah ia ceritakan & lewat — hidup berjalan.', 'cerita_sama_user');
      n++;
    }

    const expired = await this.db.lifeEvents
      .find({ userId, status: 'pending', expiresAt: { $lt: now } })
      .toArray();
    for (const ev of expired) {
      await this.resolve(String(ev._id), 'Berlalu diam-diam tanpa sempat dibahas.', 'berlalu');
      n++;
    }
    return n;
  }

  async resolve(eventId: string, outcome: string, kind: LifeEventResolutionKind): Promise<LifeEvent | null> {
    const ev = await this.db.lifeEvents.findOne({ _id: new ObjectId(eventId) as any });
    if (!ev || ev.status === 'resolved' || ev.status === 'expired') return ev || null;

    const mood = (ev.metadata?.mood as { valence: number; energy: number } | undefined) || undefined;
    // peristiwa yang berlalu diam-diam efeknya dibuat setengah
    const scale = kind === 'berlalu' ? 0.5 : 1;
    const resolution = {
      outcome,
      kind,
      moodEffect: mood
        ? {
            valence: Math.round(mood.valence * scale * 100) / 100,
            energy: Math.round(mood.energy * scale * 100) / 100,
          }
        : undefined,
      resolvedAt: new Date(),
    };

    await this.db.lifeEvents.updateOne(
      { _id: ev._id },
      { $set: { status: kind === 'berlalu' ? 'expired' : 'resolved', resolution, updatedAt: new Date() } }
    );

    // mood terpengaruh ending cerita
    if (this.moodService && resolution.moodEffect) {
      await this.moodService
        .applyLifeEvent(ev.userId, ev.title, resolution.moodEffect, ev.intensity)
        .catch(() => null);
    }
    console.log(`🎭 [drama] ✓ ${ev.title} → ${kind}`);
    return { ...ev, status: kind === 'berlalu' ? 'expired' : 'resolved', resolution };
  }

  /** Peristiwa hidup yang LAGI ia alami — untuk prompt & proaktif. */
  async activeContext(userId: string): Promise<string> {
    const events = await this.db.lifeEvents
      .find({ userId, status: { $in: ['pending', 'active'] } })
      .sort({ intensity: -1, triggerAt: -1 })
      .limit(3)
      .toArray();
    if (!events.length) return '';

    const lines = ['Hal yang LAGI kamu alami / mikirin sendiri (bahan cerita hidupmu — angkat SECARA NATURAL kalau pas, jangan dump semuanya sekaligus, jangan sebut sebagai "event"/"sistem"):'];
    for (const ev of events) {
      lines.push(
        `- ${ev.title}${ev.description ? ` — ${ev.description}` : ''} ${ev.status === 'active' ? '(sudah sempat kamu ceritakan ke dia)' : ''}`
      );
    }
    lines.push('WAJIB: perlakukan ini sebagai pengalaman pribadimu yang nyata — boleh sedih/senang/degen karenanya.');
    return lines.join('\n');
  }

  /** ID peristiwa pending/active (untuk markDiscussed proaktif). */
  async activeIds(userId: string): Promise<string[]> {
    const events = await this.db.lifeEvents
      .find({ userId, status: { $in: ['pending', 'active'] } }, { projection: { _id: 1 } })
      .toArray();
    return events.map((e) => String(e._id));
  }

  async list(userId: string, status?: string): Promise<LifeEvent[]> {
    const query: any = { userId };
    if (status) query.status = status;
    return this.db.lifeEvents.find(query).sort({ createdAt: -1 }).limit(50).toArray();
  }

  /**
   * Ringkasan arc untuk dashboard: sesi les, beat berikutnya,
   * milestone countdown (kontrak kerja, dsb).
   */
  async arcSummary(userId: string, persona: PersonaProfile | null): Promise<{
    les: { sessionsDone: number; totalSessions: number; nextBeat: string | null };
    milestones: Array<LifeMilestone & { daysLeft: number }>;
  }> {
    const todayISO = formatDateInTz();
    const sessionsDone = await this.db.schedules.countDocuments({
      userId,
      date: { $lte: todayISO },
      'activities.title': { $regex: /les bahasa inggris/i },
    });
    const nextAt = [8, 16, 24].find((n) => n > sessionsDone) || null;
    const nextBeat =
      nextAt === 8
        ? 'Progress test bulan pertama'
        : nextAt === 16
          ? 'Evaluasi tengah program'
          : nextAt === 24
            ? 'Evaluasi akhir (lulus/lanjut?)'
            : 'Program selesai';

    const now = new Date();
    const milestones = (persona?.selfProfile?.milestones || []).map((m) => ({
      ...m,
      daysLeft: Math.ceil((new Date(`${m.date}T12:00:00`).getTime() - now.getTime()) / 86400000),
    }));

    return { les: { sessionsDone, totalSessions: 24, nextBeat }, milestones };
  }
}

function zonedDateTime(dateISO: string, time: string): Date {
  // WIB (UTC+7) — konsisten dengan agenda service
  const [y, m, d] = dateISO.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh - 7, mm, 0));
}
