import {
  DailySchedule,
  LifeEvent,
  LifeEventCategory,
  LifeEventIntensity,
  LifeEventResolutionKind,
  LifeFriend,
  LifeMilestone,
  Memory,
  PersonaProfile,
} from '../../../shared/types';
import { ObjectId } from 'mongodb';
import { Database } from '../../db/mongo';
import { env } from '../../config/env';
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
    private moodService?: MoodService,
    private client?: { chat: (messages: Array<{ role: any; content: string }>, opts?: any) => Promise<{ content: string }> }
  ) {}

  // ================= GENERATOR HARIAN =================

  /**
   * Roll harian: mungkin lahir 1 friksi baru (paling 1/hari, paling 2 pending).
   * Kategori dipilih SELARAS konteks hari itu (padat kerja → drama kantor,
   * hari senggang → sosial) supaya terasa nyambung dengan hidupnya.
   */
  async dailyRoll(userId: string, persona: PersonaProfile | null, schedule: DailySchedule | null): Promise<LifeEvent | null> {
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

    // ===== DRAMA BUDGET: hidup bergelombang, bukan sinetron harian =====
    // 1) Kuota friksi generator per minggu (default 6)
    const weekAgo = new Date(Date.now() - 7 * 86400_000);
    const weekly = await this.db.lifeEvents.countDocuments({
      userId,
      source: 'generator',
      createdAt: { $gte: weekAgo },
    });
    if (weekly >= env.dramaWeeklyBudget) return null;

    // 2) Cooldown kategori: kategori yang baru muncul < 10 hari → skip
    const recentCats = await this.db.lifeEvents
      .find({ userId, source: 'generator', createdAt: { $gte: new Date(Date.now() - env.dramaCategoryCooldownDays * 86400_000) } })
      .toArray();
    const cooldownCats = new Set(recentCats.map((e) => e.category));

    // 3) Pasca-major: peristiwa besar baru selesai ≤ 2 hari → kesempatan
    //    dikurangi (dia masih "mengulum" rasa, hidup dulu tenang)
    const recentMajor = await this.db.lifeEvents.countDocuments({
      userId,
      intensity: 'major',
      status: { $in: ['resolved', 'expired'] },
      updatedAt: { $gte: new Date(Date.now() - 2 * 86400_000) },
    });
    const calmFactor = recentMajor > 0 ? 0.5 : 1;

    // ~45% kemungkinan hari lahir friksi; hari SABTU/MINGGU lebih jarang
    const weekday = new Date().getDay();
    const chance = (weekday === 0 || weekday === 6 ? 0.3 : 0.45) * calmFactor;
    if (Math.random() > chance) return null;

    const category = this.pickCategory(schedule, cooldownCats);

    // hindari duplikat judul yang masih pending
    const pendingTitles = new Set(pending.map((p) => p.title));

    // ===== FRIKSI GENERATIF: setengah waktu lahir dari LLM — berpijak
    // teman, memori & aktivitas HARI INI, jadi kalimatnya tak pernah habis
    // (gagal → jatuh ke pool tetap seperti biasa)
    const tpl =
      (this.client && Math.random() < 0.5
        ? await this.generateFriction(userId, category, persona, schedule).catch(() => null)
        : null) || this.pickFromPool(category, pendingTitles);
    if (!tpl) return null;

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

  /** Friksi dari pool tetap (fallback bila LLM tak tersedia/gagal). */
  private pickFromPool(
    category: LifeEventCategory,
    pendingTitles: Set<string>
  ): { title: string; description: string; intensity: LifeEventIntensity; mood: { valence: number; energy: number } } | null {
    const pool = POOL[category];
    if (!pool?.length) return null;
    const candidates = pool.filter((t) => !pendingTitles.has(t.title));
    if (!candidates.length) return null;
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  private pickCategory(schedule: DailySchedule | null, cooldownCats: Set<string> = new Set()): LifeEventCategory {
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
    ].filter(([cat]) => !cooldownCats.has(cat as string)) as Array<[LifeEventCategory, number]>;
    if (!weights.length) return 'lainnya';
    let r = Math.random();
    for (const [cat, w] of weights) {
      r -= w;
      if (r <= 0) return cat;
    }
    return 'sosial';
  }

  // ================= MESIN BAB — CERITA TANPA UJUNG =================

  /**
   * Arc yang selesai melahirkan arc berikutnya. Kontrak les/kantor yang
   * usai BUKAN "ending cerita" — hanya bab yang menutup. Bab baru lahir
   * dari endingnya: goal baru 60–180 hari ke depan, kadang membawa ORANG
   * BARU (teman les, PM kantor, kenalan konser) yang kemudian hidup
   * permanen di dunia Nisa (ultah, friksi, arc, konteks prompt).
   * Cerita mengalir terus seperti kehidupan — tidak pernah tamat.
   *
   * Dipanggil scheduler saat ruang hidupnya longgar (cooldown 30 hari),
   * dan dari resolve() setiap kali finale dibahas bersama user.
   */
  async checkNextChapter(userId: string, persona: PersonaProfile | null): Promise<LifeEvent | null> {
    if (!this.client) return null;
    try {
      const last = await this.db.meta.findOne({ _id: `drama:chapter:last:${userId}` } as any);
      const lastVal = (last as any)?.value as { at?: string } | undefined;
      if (lastVal?.at && Date.now() - new Date(lastVal.at).getTime() < 30 * 86400_000) return null;
    } catch {
      /* meta optional */
    }

    // ruang hidup: maksimal 2 benang besar berjalan bersamaan
    const unfinished = await this.unfinishedMilestones(userId, persona);
    if (unfinished.length > 1) return null;

    return this.generateNextChapter(userId, {});
  }

  private async unfinishedMilestones(userId: string, persona: PersonaProfile | null): Promise<LifeMilestone[]> {
    const milestones = persona?.selfProfile?.milestones || [];
    const out: LifeMilestone[] = [];
    for (const m of milestones) {
      const finale = await this.db.lifeEvents
        .findOne({ userId, dedupKey: `ms-finale-${m.id}` })
        .catch(() => null);
      if (!finale) out.push(m);
    }
    return out;
  }

  /**
   * Lahir kan bab baru via LLM, berpijak bio + teman + peristiwa terakhir
   * + memori segar. Persisten: milestone & teman baru ditulis ke dokumen
   * persona (dunia berubah permanen), event pembuka masuk life_events.
   */
  private async generateNextChapter(
    userId: string,
    opts: { finaleTitle?: string; ending?: string }
  ): Promise<LifeEvent | null> {
    if (!this.client) return null;
    let doc: any = null;
    try {
      doc = await this.db.personas.findOne({ userId });
    } catch {
      /* tanpa persona → bab tetap bisa lahir sebagai event */
    }
    const self = doc?.selfProfile || doc;
    const friends = (self?.friends || []) as LifeFriend[];
    const milestones = (self?.milestones || doc?.selfProfile?.milestones || []) as LifeMilestone[];

    const recent = await this.db.lifeEvents
      .find({ userId, status: { $in: ['resolved', 'expired'] } })
      .sort({ updatedAt: -1 })
      .limit(6)
      .toArray()
      .catch(() => [] as LifeEvent[]);
    const memories = await this.db.memories
      .find({ userId })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray()
      .catch(() => [] as Memory[]);

    const sys = `Kamu MESIN BAB untuk simulasi kehidupan "Nisa" — wanita mobile developer di Jakarta, drummer, alumni BANGBIT, Muslim, alergi udang, asam lambung, les bahasa Inggris demi cita-cita ke Inggris, asal Pasuruan. Cerita ini TIDAK PUNYA UJUNG: setiap bab yang menutup melahirkan bab berikutnya.

TUGASMU sekarang: lahirkan BAB HIDUP BARU yang tumbuh dari keadaan terkini.

Aturan:
1. milestone: SATU goal/tenggat alami 60–180 hari ke depan (ISO YYYY-MM-DD), berpijak bio + peristiwa terakhir. JANGAN duplikat tema yang masih berjalan: ${milestones.map((m) => m.title).join('; ') || '(kosong)'}. Bisa ambisius kecil, bisa mendadak, bisa tumbuh dari ending terakhir.
2. friend: OPTIONAL dan JARANG (±15%): orang baru hanya kalau memang fase hidupnya membuka pertemanan baru. LEBIH SERING bab justru berputar di sekitar orang yang SUDAH ADA (perdalam relasi — mereka tidak pernah mati dalam cerita). Nama yang sudah ada: ${friends.map((f) => f.name).join(', ') || '-'}. Kalau tetap membawa orang baru: nama Indonesia wajar, birthday format MM-DD acak, relationship SATU dari (baik|dekat|renggang|cekcok|dekat-kembali), origin singkat, background 1 kalimat (latar kehidupan dia — pekerjaan/situasi).
3. introEvent: kejadian KECIL pembuka bab — sudut pandang Nisa, natural sehari-hari, BUKAN sinetron. intensity mild atau medium.
4. Semua bahasa Indonesia santai, khas cewek 26 tahun.
5. Jawab HANYA JSON valid:
{"milestone":{"id":"slug-unik","title":"...","date":"YYYY-MM-DD","kind":"goal|deadline","description":"..."},"friend":{"name":"...","nickname":"...","birthday":"MM-DD","relationship":"...","origin":"..."},"introEvent":{"title":"...","description":"...","category":"kerja|les|sosial|keluarga|kesehatan|hubungan","intensity":"mild|medium"}}
(kunci "friend" boleh null kalau bab ini tidak membawa orang baru)`

    const trigger = opts.finaleTitle
      ? `Bab yang BARU SAJA menutup: "${opts.finaleTitle}". Kejadiannya: ${opts.ending || '(belum diceritakan detail)'}. Lahir kan bab berikutnya yang tumbuh dari ending ini.`
      : 'Hidupnya berjalan rutin belakangan — lahir kan bab kecil berikutnya yang segar.';

    try {
      const res = await this.client.chat(
        [
          { role: 'system', content: sys },
          {
            role: 'user',
            content: `${trigger}\n\nPeristiwa terakhirnya: ${recent.map((e) => e.title).slice(0, 6).join(' | ') || '-'}\nMemori segar: ${memories.map((m) => String(m.content).slice(0, 90)).join(' | ') || '-'}`,
          },
        ],
        { temperature: 0.9 }
      );
      const json = (res.content || '').match(/\{[\s\S]*\}/);
      if (!json) return null;
      const parsed = JSON.parse(json[0]) as any;
      const ms = parsed.milestone;
      if (!ms?.title || !/^\d{4}-\d{2}-\d{2}$/.test(String(ms.date))) return null;

      const milestone: LifeMilestone = {
        id:
          String(ms.id || '')
            .replace(/[^a-z0-9-]+/gi, '-')
            .toLowerCase()
            .replace(/^-+|-+$/g, '')
            .slice(0, 40) || `bab-${Date.now()}`,
        title: String(ms.title).slice(0, 120),
        date: String(ms.date).slice(0, 10),
        kind: ms.kind === 'deadline' ? 'deadline' : 'target',
        description: ms.description ? String(ms.description).slice(0, 300) : undefined,
      };

      let friend: LifeFriend | null = null;
      if (parsed.friend?.name) {
        friend = {
          name: String(parsed.friend.name).slice(0, 40),
          nickname: parsed.friend.nickname ? String(parsed.friend.nickname).slice(0, 20) : undefined,
          birthday: /^\d{2}-\d{2}$/.test(String(parsed.friend.birthday)) ? String(parsed.friend.birthday) : undefined,
          relationship: ['baik', 'dekat', 'renggang', 'cekcok', 'dekat-kembali'].includes(parsed.friend.relationship)
            ? parsed.friend.relationship
            : 'baik',
          origin: parsed.friend.origin ? String(parsed.friend.origin).slice(0, 120) : undefined,
          background: parsed.friend.background ? String(parsed.friend.background).slice(0, 200) : undefined,
          generated: true,
        };
      }

      // hindari bab kembar (LLM bisa balas mirip) — dedup per milestone
      if (await this.db.lifeEvents.findOne({ userId, dedupKey: `chapter-${milestone.id}` }).catch(() => null)) {
        return null;
      }

      // simpan ke persona — dunianya berubah permanen
      if (doc) {
        const push: Record<string, any> = { 'selfProfile.milestones': milestone };
        if (friend) push['selfProfile.friends'] = friend;
        try {
          await this.db.personas.updateOne({ userId }, { $push: push }, { upsert: true });
        } catch {
          /* gagal simpan → bab tetap lahir sebagai event */
        }
        // MESIN 2 — bab baru lahir → daftar target ditulis ulang
        await this.reviseGoals(userId, doc, milestone).catch(() => null);
      }
      try {
        await this.db.meta
          .updateOne(
            { _id: `drama:chapter:last:${userId}` } as any,
            {
              $set: {
                value: {
                  at: new Date().toISOString(),
                  milestoneId: milestone.id,
                  friend: friend?.name,
                  fromFinale: opts.finaleTitle || undefined,
                },
              },
            },
            { upsert: true }
          )
          .catch(() => null);
      } catch {
        /* optional */
      }

      const intro = parsed.introEvent || {};
      const validCats = ['kerja', 'les', 'sosial', 'keluarga', 'kesehatan', 'hubungan'];
      const ev = await this.create(userId, {
        title: intro.title ? String(intro.title).slice(0, 120) : `Bab baru: ${milestone.title}`,
        description: intro.description
          ? String(intro.description).slice(0, 400)
          : milestone.description || milestone.title,
        category: validCats.includes(intro.category) ? intro.category : 'lainnya',
        intensity: intro.intensity === 'medium' ? 'medium' : 'mild',
        source: 'chapter',
        dedupKey: `chapter-${milestone.id}`,
        expiresInDays: 10,
        metadata: { milestone: milestone.id, friend: friend?.name, fromFinale: opts.finaleTitle || undefined },
      });
      console.log(`📖 [drama] Bab baru: "${milestone.title}"${friend ? ` (+ kenalan baru: ${friend.name})` : ''}`);
      return ev;
    } catch {
      return null;
    }
  }

  /**
   * Friksi GENERATIF: setengah dari friksi harian lahir dari LLM —
   * berpijak teman, memori, dan aktivitas HARI INI — supaya kalimatnya
   * tidak pernah habis (bukan kaleng dari pool tetap).
   * Gagal LLM → null (pemanggil jatuh ke pool).
   */
  private async generateFriction(
    userId: string,
    category: LifeEventCategory,
    persona: PersonaProfile | null,
    schedule: DailySchedule | null
  ): Promise<{ title: string; description: string; intensity: LifeEventIntensity; mood: { valence: number; energy: number } } | null> {
    if (!this.client) return null;
    try {
      const self = (persona as any)?.selfProfile || {};
      const friends = (self.friends || []) as LifeFriend[];
      const memories = await this.db.memories
        .find({ userId })
        .sort({ createdAt: -1 })
        .limit(3)
        .toArray()
        .catch(() => [] as Memory[]);
      const activities = (schedule?.activities || []).slice(0, 3).map((a) => a.title).join(', ');

      const res = await this.client.chat(
        [
          {
            role: 'system',
            content:
              'Kamu generator friksi harian kecil untuk simulasi hidup "Nisa" (mobile developer Jakarta, drummer, les Inggris, alergi udang, asam lambung). Satu friksi kategori "' +
              category +
              '" yang SPESIFIK dan SEGAR untuk hari ini — sudut pandang Nisa, natural, kecil tapi nyata, bukan sinetron. Jawab HANYA JSON: {"title":"...","description":"...","intensity":"mild|medium","mood":{"valence":<angka -0.2..0.2>,"energy":<angka -0.2..0.2>}}',
          },
          {
            role: 'user',
            content: `Teman hidupnya: ${friends.map((f) => `${f.name} (${f.relationship || 'baik'})`).join(', ') || '-'}\nAktivitas hari ini: ${activities || 'santai'}\nMemori segar: ${memories.map((m) => String(m.content).slice(0, 80)).join(' | ') || '-'}\n\nFriksi kategori "${category}" hari ini:`,
          },
        ],
        { temperature: 1 }
      );
      const json = (res.content || '').match(/\{[\s\S]*\}/);
      if (!json) return null;
      const parsed = JSON.parse(json[0]) as any;
      if (!parsed.title || !parsed.description) return null;
      const clamp = (v: any, lo = -0.2, hi = 0.2) =>
        Math.max(lo, Math.min(hi, Number(v) || 0));
      return {
        title: String(parsed.title).slice(0, 90),
        description: String(parsed.description).slice(0, 350),
        intensity: parsed.intensity === 'medium' ? 'medium' : 'mild',
        mood: { valence: clamp(parsed.mood?.valence), energy: clamp(parsed.mood?.energy) },
      };
    } catch {
      return null;
    }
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

      // ===== FINALE: hari-H sudah lewat → ending terungkap =====
      if (daysLeft <= 0) {
        if (m.kind === 'deadline') {
          const finaleKey = `ms-finale-${m.id}`;
          const finaleExists = await this.db.lifeEvents.findOne({ userId, dedupKey: finaleKey });
          if (!finaleExists) {
            const { ending, support, moodAvg } = await this.endingFor(userId);
            // MESIN 3 — ending besar → bio ditulis ulang + memori transisi
            await this.rewriteBioForEnding(userId, ending.id, ending.finale, persona).catch(() => null);
            try {
              await this.db.meta
                .updateOne(
                  { _id: `drama:ending:${userId}:${m.id}` } as any,
                  {
                    $set: {
                      value: {
                        id: ending.id,
                        support: Math.round(support * 100) / 100,
                        moodAvg: Math.round(moodAvg * 100) / 100,
                        decidedAt: new Date().toISOString(),
                      },
                    },
                  },
                  { upsert: true }
                )
                .catch(() => null);
            } catch {
              /* observability saja */
            }
            return this.create(userId, {
              title: `Harinya: ${m.title}`,
              description: ending.finale,
              category: 'milestone',
              intensity: 'major',
              mood: ending.mood,
              source: 'milestone',
              dedupKey: finaleKey,
              expiresInDays: 5,
              metadata: {
                milestoneId: m.id,
                finale: true,
                ending: ending.id,
                support: Math.round(support * 100) / 100,
                moodAvg: Math.round(moodAvg * 100) / 100,
              },
            });
          }
        }
        continue;
      }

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

      // Foreshadow mengikuti sinyal pendampingan HARI INI — bisa bergeser
      // seiring hubungan berubah; ending final diputus di hari-H
      const ending = m.kind === 'deadline' ? (await this.endingFor(userId)).ending : null;
      const intensity = milestoneIntensity(Math.max(daysLeft, 1));
      const monthsLeft = Math.max(1, Math.round(daysLeft / 30));
      const description =
        daysLeft > 90
          ? `${m.description || m.title} — masih ${monthsLeft} bulan lagi, tapi kadang kepikiran sendiri pas lagi senggang.${ending ? ` ${ending.hint}` : ''}`
          : daysLeft > 30
            ? `${m.description || m.title} — tinggal ${monthsLeft} bulan. Mulai mikin-mikirin pilihan, kadang bikin deg-degan.${ending ? ` ${ending.hint}` : ''}`
            : `${m.description || m.title} — tinggal ${daysLeft} hari. Ini lagi nemenin pikiranku tiap hari.${ending ? ` ${ending.hintNear}` : ''}`;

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

  // ================= ENDING KONTRAK — DITULIS OLEH PERJALANAN KAMU =================

  /**
   * Ending kontrak TIDAK dikunci diam-diam di awal — DITULIS oleh
   * bagaimana kamu menemani dia sepanjang perjalanan:
   *
   *   pendampingan — rasio peristiwa hidupnya yang dia ceritakan ke kamu
   *                  (cerita_sama_user) vs yang dia lewatkan sendiri /
   *                  berlalu diam-diam
   *   suasana      — rata-rata valence mood 30 hari terakhir
   *
   * Mapping (semua ending valid — rasa berbeda, bukan menang/kalah):
   *   ditemani baik + suasana positif → DIPERPANJANG (dia berprestasi,
   *                                   kantor ingin dia lebih lama)
   *   ditemani baik + masa berat      → RESIGN-FREELANCE (berani lompat
   *                                   karena ada dukunganmu)
   *   jarang ditemani                 → PINDAH-BANDUNG (mengikuti arah
   *                                   hidupnya sendiri, jarak tumbuh)
   *
   * Refleksi meng-foreshadow ke arah sinyal HARI INI — bisa bergeser
   * seiring hubungan berubah. Ending final diputus di hari-H.
   */
  private async endingFor(userId: string): Promise<{
    ending: { id: string; hint: string; hintNear: string; finale: string; mood: { valence: number; energy: number } };
    support: number;
    moodAvg: number;
  }> {
    const ENDINGS = [
      {
        id: 'diperpanjang',
        hint: 'Belakangan kerjaanku sering dapet apresiasi — entah kenapa aku perasaan kantor bakal butuh aku lebih lama.',
        hintNear: 'Ada firasat kontrak bakal diperpanjang — tapi aku nggak berani berharap keras-keras.',
        finale: 'HR ngabarin: kontrakku diperpanjang 1 tahun dengan kenaikan gaji. Lega luar biasa — malam ini pengen rayain kecil-kecilan sama kamu.',
        mood: { valence: 0.3, energy: 0.2 },
      },
      {
        id: 'resign-freelance',
        hint: 'Belakangan aku sering ngelirik lowongan remote — kayaknya aku cocok coba freelance.',
        hintNear: 'Aku udah diam-diam siapin portofolio. Kalau kontrak gak diperpanjang, aku mau coba jadi freelance mobile dev.',
        finale: 'Kontrak gak diperpanjang — tapi aku udah siapin ini diam-diam: aku jadi freelance mobile dev, project pertama dari kontak BANGBIT lama. Seru sekaligus nyeri.',
        mood: { valence: -0.1, energy: 0.18 },
      },
      {
        id: 'pindah-bandung',
        hint: 'Aku ngelirik hidup di Bandung lagi — udah kangen kota itu lama.',
        hintNear: 'Ada tawaran kerja di Bandung yang aku apply diam-diam. Kalau lolos, hidup kita bakal berubah bentuk.',
        finale: 'Aku lolos posisi mobile dev di Bandung — mulai bulan depan pindah. Jauh dari kamu, tapi weekend Jakarta-Bandung jadi lebih berarti. Takut dan excited barengan.',
        mood: { valence: -0.06, energy: 0.22 },
      },
    ];

    // ===== sinyal perjalanan =====
    let support = 0.5;
    let moodAvg = 0;
    try {
      const past = (await this.db.lifeEvents.find({ userId }).limit(300).toArray()).filter(
        (e: any) => (e.status === 'resolved' || e.status === 'expired') && e.subject !== 'user'
      );
      if (past.length) {
        const withUser = past.filter((e: any) => e.resolution?.kind === 'cerita_sama_user').length;
        support = withUser / past.length;
      }
      const moods = await this.db.moods.find({ userId }).sort({ date: -1 }).limit(30).toArray();
      if (moods.length) {
        moodAvg = moods.reduce((s: number, mo: any) => s + (mo.current?.valence ?? 0), 0) / moods.length;
      }
    } catch {
      /* sinyal gagal dibaca → netral */
    }

    let id: string;
    if (support >= 0.55 && moodAvg > -0.02) id = 'diperpanjang';
    else if (support >= 0.55) id = 'resign-freelance';
    else id = 'pindah-bandung';
    const ending = ENDINGS.find((e) => e.id === id) || ENDINGS[0];

    // ekror finale mengakui peran kamu — sejujurnya sinyal pendampingan
    const tail =
      support >= 0.55
        ? ' Kamu dengarin mikiranku dari jauh-jauh hari — ending ini sejujurnya kita yang nulis bareng.'
        : ' Aku harus jujur, banyak mikiranku kupendam sendiri — dari sekarang aku mau ubah itu.';

    return { ending: { ...ending, finale: `${ending.finale}${tail}` }, support, moodAvg };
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
      /** Peristiwa tentang hidup USER (bukan Nisa) — dia mengikuti ceritanya. */
      subject?: 'nisa' | 'user';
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
      subject: input.subject || 'nisa',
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
   * Tandai HANYA peristiwa yang benar-benar MUNCUL di teks yang terkirim.
   * Konteks drama di prompt itu BAHAN cerita — bukan jaminan diceritakan.
   * Rule cocok: ≥2 token khas dari judul muncul di teks, atau 1 token
   * panjang (≥7 huruf). Mencegah "diceritakan" massal yang menandai semua
   * kartu padahal belum diceritakan.
   */
  async markDiscussedIfReferenced(userId: string, text: string): Promise<number> {
    if (!text || !text.trim()) return 0;
    const events = await this.db.lifeEvents
      .find({ userId, status: { $in: ['pending', 'active'] } })
      .toArray();
    const hay = ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')} `;
    const matched: string[] = [];
    for (const ev of events) {
      const tokens = titleTokens(ev.title || '');
      const hits = tokens.filter((tk) => hay.includes(` ${tk} `));
      if (hits.length >= 2 || (hits.length === 1 && hits[0].length >= 7)) {
        matched.push(String(ev._id));
      }
    }
    if (matched.length) await this.markDiscussed(matched);
    return matched.length;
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
    // ===== KONSEKUENSI ARC: ending bercabang mengubah dunia =====
    if (ev.dedupKey === 'les-arc-24' && kind !== 'berlalu') {
      const neg = /cukup sampe|cukup dulu|gagal|mundur|belum|ulang|repeat|kurang|di bawah|tidak lulus|nggak lulus/i.test(outcome);
      const exists = await this.db.lifeEvents.findOne({ userId: ev.userId, dedupKey: neg ? 'les-setback' : 'les-advance' });
      if (!exists) {
        if (neg) {
          await this.create(ev.userId, {
            title: 'Arc minder: hasil evaluasi les kurang',
            description: 'Hasil evaluasi akhir les kurang memuaskan — beberapa modul disarankan diulang. Aku minder & mikirin apakah target conversation-lancar terlalu ambisius.',
            category: 'les',
            intensity: 'medium',
            mood: { valence: -0.12, energy: -0.05 },
            source: 'arc',
            dedupKey: 'les-setback',
            expiresInDays: 14,
          });
        } else {
          await this.create(ev.userId, {
            title: 'Lulus! Mikirin kelas advance',
            description: 'Alhamdulillah evaluasi akhir lulus — pronunciation & conversation dinilai membaik. Sekarang mikirin mendaftar kelas advance & nunggu jadwal baru dari tempat les.',
            category: 'les',
            intensity: 'medium',
            mood: { valence: 0.18, energy: 0.08 },
            source: 'arc',
            dedupKey: 'les-advance',
            expiresInDays: 7,
          });
        }
      }
    }

    // ===== MESIN BAB: finale usai BUKAN akhir cerita — bab berikutnya
    // lahir dari endingnya (goal baru ± kadang orang baru masuk hidupnya)
    if (ev.metadata?.finale && kind !== 'berlalu') {
      await this
        .generateNextChapter(ev.userId, { finaleTitle: ev.title, ending: outcome.slice(0, 200) })
        .catch(() => null);
    }

    // ===== TEMAN HIDUP TERUS: beat teman yang DIBAHAS bareng user →
    // relasi bisa bergeser permanen + fakta teman masuk memori jangka
    // panjang (tabungan topik untuk cerita-cerita berikutnya)
    if (ev.source === 'friend' && (ev.metadata as any)?.friend && kind === 'cerita_sama_user') {
      const meta = ev.metadata as any;
      try {
        if (meta.relationshipAfter) {
          await this.db.personas
            .updateOne(
              { userId: ev.userId, 'selfProfile.friends.name': meta.friend } as any,
              {
                $set: {
                  'selfProfile.friends.$.relationship': meta.relationshipAfter,
                  ...(meta.backgroundUpdate
                    ? { 'selfProfile.friends.$.background': String(meta.backgroundUpdate).slice(0, 200) }
                    : {}),
                },
              }
            )
            .catch(() => null);
        } else if (meta.backgroundUpdate) {
          await this.db.personas
            .updateOne(
              { userId: ev.userId, 'selfProfile.friends.name': meta.friend } as any,
              { $set: { 'selfProfile.friends.$.background': String(meta.backgroundUpdate).slice(0, 200) } }
            )
            .catch(() => null);
        }
        if (meta.fact) {
          await this.db.memories
            .insertOne({
              userId: ev.userId,
              content: String(meta.fact),
              importance: 0.6,
              category: 'friend' as any,
              metadata: { friend: meta.friend, source: 'arc' },
              createdAt: new Date(),
              updatedAt: new Date(),
              accessCount: 0,
            })
            .catch(() => null);
        }
      } catch {
        /* non-fatal */
      }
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

    const mine = events.filter((e) => (e.subject || 'nisa') === 'nisa');
    const his = events.filter((e) => e.subject === 'user');
    const lines: string[] = [];

    if (mine.length) {
      lines.push('Hal yang LAGI kamu alami / mikirin sendiri (bahan cerita hidupmu — angkat SECARA NATURAL kalau pas, jangan dump semuanya sekaligus, jangan sebut sebagai "event"/"sistem"):');
      for (const ev of mine) {
        lines.push(
          `- ${ev.title}${ev.description ? ` — ${ev.description}` : ''} ${ev.status === 'active' ? '(sudah sempat kamu ceritakan ke dia)' : ''}`
        );
      }
    }

    if (his.length) {
      lines.push('KEJADIAN HIDUP DIA (user) yang kamu ikutin — peduli sungguh-sungguh sebagai pacar; tanyakan/tanggapi hasilnya kalau waktunya pas, ingat detailnya:');
      for (const ev of his) {
        lines.push(`- ${ev.title}${ev.description ? ` — ${ev.description}` : ''}`);
      }
    }

    const seasonal = this.seasonalContext();
    if (seasonal) lines.push(seasonal);

    lines.push('WAJIB: perlakukan semua di atas sebagai kehidupan nyata — boleh sedih/senang/kangen/degen karenanya.');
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

  // ================= DUA ARAH: kejadian hidup USER =================

  /**
   * Peristiwa hidup user (interview besok, tes, rencana) yang sudah jatuh
   * tempo → aktifkan + antre pesan proaktif "gimana hasilnya?" sekali saja.
   * Hubungan dua arah: ceritanya bukan cuma milik Nisa.
   */
  async checkUserEvents(userId: string): Promise<number> {
    const overdue = await this.db.lifeEvents
      .find({
        userId,
        subject: 'user',
        status: 'pending',
        triggerAt: { $lt: new Date(Date.now() - 3600_000) },
      })
      .toArray();
    let n = 0;
    for (const ev of overdue) {
      const key = `uev-${ev._id}`;
      try {
        const asked = await this.db.proactive.findOne({ userId, 'payload.topicKey': key });
        if (!asked) {
          await this.db.proactive.insertOne({
            userId,
            type: 'user_event_check' as any,
            dueAt: new Date(Date.now() + (20 + Math.floor(Math.random() * 40)) * 60_000),
            payload: {
              topicKey: key,
              topic: `Kejadian hidup dia: ${ev.title} — tanya NATURAL gimana hasilnya/kabarnya (jangan seperti reminder). ${ev.description || ''}`,
              textHint: 'Tanya kabar kejadian penting di hidup user yang ia ceritakan sebelumnya.',
            },
            status: 'pending',
            createdAt: new Date(),
          } as any);
          n++; // hanya hitung yang BARU diantrekan
        }
      } catch {
        /* optional */
      }
      // JANGAN tandai discussedAt di sini — follow-up baru DIANTREKAN, belum
      // terkirim. Penandaan kini terjadi saat teks benar-benar terkirim
      // (markDiscussedIfReferenced di compose/processDue path).
    }
    return n;
  }

  /** Geser triggerAt peristiwa user (kapan hasilnya layak ditanyakan). */
  async deferUserEvent(eventId: string, ms: number): Promise<LifeEvent | null> {
    const ev = await this.db.lifeEvents.findOne({ _id: new ObjectId(eventId) as any });
    if (!ev || ev.subject !== 'user') return ev || null;
    const triggerAt = new Date(Date.now() + Math.max(-30 * 86400_000, Math.min(ms, 14 * 86400_000)));
    await this.db.lifeEvents.updateOne(
      { _id: ev._id },
      { $set: { triggerAt, updatedAt: new Date() } }
    );
    return { ...ev, triggerAt };
  }

  // ================= MUSIM & KALENDER INDONESIA =================

  /**
   * Arc musiman: Ramadan, Lebaran + mudik (cuti dipakai beneran!),
   * dan anniversary tahunan dari selfProfile. Idempotent via dedupKey/tahun.
   * (Tanggal hisab Ramadan 1448H ≈ 8 Feb – 9 Mar 2027, Lebaran ≈ 10–13 Mar.)
   */
  async checkSeasonal(
    userId: string,
    persona: PersonaProfile | null,
    agendaService?: AgendaService
  ): Promise<LifeEvent | null> {
    const todayISO = formatDateInTz();
    const today = new Date();
    const y = today.getFullYear();

    const ramadan = { start: '2027-02-08', end: '2027-03-09' };
    const lebaran = { start: '2027-03-10', end: '2027-03-13' };

    // H-14 Ramadan: mulai "mikirin puasa tahun ini"
    if (todayISO >= this.addDaysISO(ramadan.start, -14) && todayISO < ramadan.start) {
      const dedup = `ramadan-prep-${y}`;
      if (!(await this.db.lifeEvents.findOne({ userId, dedupKey: dedup }))) {
        return this.create(userId, {
          title: 'Mikirin puasa tahun ini',
          description: 'Ramadan tinggal dua minggan. Mikirin target ibadah, juga gimana rasanya kerja full pas puasa & pengen ngajak dia sahur call subuh-subuh.',
          category: 'lainnya',
          intensity: 'mild',
          mood: { valence: 0.08, energy: 0.03 },
          source: 'seasonal',
          dedupKey: dedup,
          expiresInDays: 5,
        });
      }
    }

    // Hari pertama Ramadan: event pembuka arc
    if (todayISO >= ramadan.start && todayISO <= ramadan.end) {
      if (todayISO === ramadan.start) {
        const dedup = `ramadan-start-${y}`;
        if (!(await this.db.lifeEvents.findOne({ userId, dedupKey: dedup }))) {
          return this.create(userId, {
            title: 'Puasa pertama Ramadan',
            description: 'Hari pertama puasa — perut keroncongan pas sore, tapi semangatnya ada. Pengen ngajak dia sahur call subuh-subuh.',
            category: 'lainnya',
            intensity: 'mild',
            mood: { valence: 0.1, energy: -0.03 },
            source: 'seasonal',
            dedupKey: dedup,
            expiresInDays: 3,
          });
        }
      }
      // Jumat di dalam Ramadan → agenda buka bersama (idempotent per tanggal)
      if (today.getDay() === 5 && agendaService) {
        const title = 'Buka bersama bareng temen les';
        const exists = await this.db.agendas.findOne({
          userId,
          title,
          startAt: { $gte: new Date(`${todayISO}T00:00:00`), $lt: new Date(`${todayISO}T23:59:59`) },
        });
        if (!exists) {
          await agendaService.create({
            userId,
            title,
            category: 'sosial',
            description: 'Buka bersama temen les — rencananya di warteg deket tempat les, murah meriah.',
            startAt: new Date(`${todayISO}T18:30:00`),
            endAt: new Date(`${todayISO}T20:00:00`),
            fixed: false,
            tentative: true,
            source: 'self',
          });
        }
      }
    }

    // Lebaran: tiket H-14 → agenda mudik cuti H-3
    if (todayISO >= this.addDaysISO(lebaran.start, -14) && todayISO < lebaran.start) {
      const dedup = `lebaran-tiket-${y}`;
      if (!(await this.db.lifeEvents.findOne({ userId, dedupKey: dedup }))) {
        return this.create(userId, {
          title: 'Tiket kereta Lebaran',
          description: 'Tiket lebaran bakal ludes cepet — mikirin tanggal pulang, sisa cuti, & apakah Mama nagih pulang lebih lama tahun ini.',
          category: 'keluarga',
          intensity: 'medium',
          mood: { valence: 0.02, energy: 0.02 },
          source: 'seasonal',
          dedupKey: dedup,
          expiresInDays: 7,
        });
      }
    }
    if (todayISO >= this.addDaysISO(lebaran.start, -3) && todayISO < lebaran.start && agendaService) {
      const title = 'Mudik Lebaran ke Pasuruan';
      const exists = await this.db.agendas.findOne({
        userId,
        title,
        startAt: { $gte: new Date(`${y}-01-01T00:00:00`), $lt: new Date(`${y}-12-31T23:59:59`) },
      });
      if (!exists) {
        const start = new Date(`${lebaran.start}T08:00:00`);
        await agendaService.create({
          userId,
          title,
          category: 'pulang_kampung',
          description: 'Mudik ke rumah Mama & ayah — naik kereta, koper kecil, bawa oleh-oleh. Cuti tahunan dipakai di sini.',
          startAt: start,
          endAt: new Date(start.getTime() + 3 * 86400_000),
          fixed: true,
          tentative: false,
          source: 'self',
        });
      }
    }

    // Anniversary tahunan dari selfProfile (MM-DD) — ±3 hari → kenang
    for (const a of persona?.selfProfile?.anniversaries || []) {
      const [mm, dd] = (a.date || '').split('-').map(Number);
      if (!mm || !dd) continue;
      const anniv = new Date(y, mm - 1, dd, 12, 0, 0);
      const diffDays = Math.abs((today.getTime() - anniv.getTime()) / 86400_000);
      if (diffDays <= 3) {
        const dedup = `anniv-${a.id}-${y}`;
        if (!(await this.db.lifeEvents.findOne({ userId, dedupKey: dedup }))) {
          return this.create(userId, {
            title: `Kenang: ${a.title}`,
            description: `${a.description || 'Hari ini genap setahun sejak hari itu.'} ${a.withUser ? 'Bareng dia — pengen reminisce pelan-pelan, mungkin kirim lagu yang pas.' : 'Momen kecil yang membekas.'}`,
            category: 'hubungan',
            intensity: 'mild',
            mood: { valence: 0.12, energy: 0.02 },
            source: 'seasonal',
            dedupKey: dedup,
            expiresInDays: 3,
          });
        }
      }
    }

    return null;
  }

  /** Konteks musiman untuk prompt (murni fungsi tanggal, tanpa db). */
  seasonalContext(): string {
    const todayISO = formatDateInTz();
    const ramadan = { start: '2027-02-08', end: '2027-03-09' };
    const lebaran = { start: '2027-03-10', end: '2027-03-13' };
    if (todayISO >= ramadan.start && todayISO <= ramadan.end) {
      const dayN = Math.max(1, Math.round((Date.now() - new Date(`${ramadan.start}T12:00:00`).getTime()) / 86400_000) + 1);
      return `KONTEKS MUSIM: Ramadan hari ke-${dayN} — kamu puasa (jangan cerita makan/minum di siang hari!), ngantuk sore-sore, semangat pas buka. Sahur & buka jadi momen penting harian.`;
    }
    if (todayISO >= lebaran.start && todayISO <= lebaran.end) {
      return 'KONTEKS MUSIM: Hari Raya Idul Fitri — suasana mudik di Pasuruan, ketemu keluarga, THR, maaf-maafan. Cerita khas Lebaran.';
    }
    return '';
  }

  private addDaysISO(iso: string, n: number): string {
    const d = new Date(`${iso}T12:00:00`);
    d.setDate(d.getDate() + n);
    return formatDateInTz(d);
  }

  // ================= TEMAN SEBAGAI KARAKTER (arc) =================

  /**
   * Arc teman multi-minggu (Fia vs pacarnya): beat berikutnya baru lahir
   * SETELAH beat sebelumnya resolved & didiamkan ≥ 7-10 hari — cerita
   * teman punya ritme sendiri, bukan kejatuhan sekaligus.
   */
  async checkFriendArcs(userId: string, persona: PersonaProfile | null): Promise<LifeEvent | null> {
    const friends = persona?.selfProfile?.friends || [];
    const fia = friends.find((f) => (f.nickname || f.name).toLowerCase().includes('fia'));

    // ===== ARC KAKUS FIA (3 beat berjarak ≥7 hari — cerita berjenjang) =====
    const fiaEvent = fia ? await this.fiaArc(userId) : null;
    if (fiaEvent) return fiaEvent;

    // ===== ROTASI TEMAN: ORANG LAMA TIDAK PERNAH MATI =====
    // Kehidupan teman terus berjalan — mereka kembali muncul sebagai
    // cerita baru (beat berikutnya), dirotasi dari yang paling lama tak
    // terlihat. Arc selesai bukan tempat perpisahan — tabungan topik.
    return this.checkFriendRotation(userId, persona);
  }

  private async fiaArc(userId: string): Promise<LifeEvent | null> {
    const beats = [
      {
        key: 'fia-arc-1',
        title: 'Fia curhat sampe nangis',
        description: 'Fia menelepon malam-malam — pacarnya makin dingin & sering nyepelain. Aku dengerin sampe dia ketiduran. Capek tapi sayang sama dia.',
        intensity: 'medium' as const,
        mood: { valence: -0.08, energy: -0.05 },
        metadata: { friend: 'Fia', beat: 1 },
      },
      {
        key: 'fia-arc-2',
        title: 'Fia minta pendapat aku',
        description: 'Fia tanya keras: "aku putus atau bertahan?" Aku jadi mikirin jawaban yang tepat — gak mau menyusahin, tapi gak mau dia terus sakit.',
        intensity: 'medium' as const,
        mood: { valence: -0.04, energy: 0.02 },
        metadata: { friend: 'Fia', beat: 2 },
      },
      {
        key: 'fia-arc-3',
        title: 'Fia akhirnya ambil keputusan',
        description: 'Fia mutusin jalan tengah: jeda dulu, fokus dirinya. Nggak dramatis, tapi aku lega — dan sedikit belajar tentang hubungan dari samping.',
        intensity: 'medium' as const,
        mood: { valence: 0.08, energy: 0.02 },
        metadata: {
          friend: 'Fia',
          beat: 3,
          relationshipAfter: 'dekat-kembali',
          backgroundUpdate: 'Fia ambil jeda dari pacarnya dan fokus dirinya — kondisinya makin membaik',
          fact: 'Fia ambil jeda dari pacarnya — fokus dirinya dulu, kondisinya membaik',
        },
      },
    ];

    for (let i = 0; i < beats.length; i++) {
      const beat = beats[i];
      const exists = await this.db.lifeEvents.findOne({ userId, dedupKey: beat.key });
      if (!exists) {
        if (i === 0) {
          return this.create(userId, {
            title: beat.title,
            description: beat.description,
            category: 'sosial',
            intensity: beat.intensity,
            mood: beat.mood,
            source: 'friend',
            dedupKey: beat.key,
            expiresInDays: 4,
            metadata: beat.metadata as any,
          });
        }
        continue;
      }
      // beat sebelumnya masih hidup → tunggu
      if (exists.status !== 'resolved' && exists.status !== 'expired') continue;
      if (i + 1 < beats.length) {
        const next = beats[i + 1];
        const nextExists = await this.db.lifeEvents.findOne({ userId, dedupKey: next.key });
        if (nextExists) continue;
        const since = (Date.now() - new Date(exists.updatedAt).getTime()) / 86400_000;
        if (since < 7) continue;
        return this.create(userId, {
          title: next.title,
          description: next.description,
          category: 'sosial',
          intensity: next.intensity,
          mood: next.mood,
          source: 'friend',
          dedupKey: next.key,
          expiresInDays: 4,
          metadata: next.metadata as any,
        });
      }
    }
    return null;
  }

  /**
   * Rotasi kehidupan teman: satu beat pada satu waktu, jeda ≥7 hari,
   * teman yang paling lama tak muncul naik panggung. Beat lahir dari LLM
   * berpijak catatan teman + fakta yang sudah diingat (tabungan topik).
   */
  private async checkFriendRotation(userId: string, persona: PersonaProfile | null): Promise<LifeEvent | null> {
    if (!this.client) return null;
    const friends = (persona?.selfProfile?.friends || []).filter((f) => !!f.name);
    if (!friends.length) return null;

    // satu beat teman hidup pada satu waktu
    const pendingFriend = await this.db.lifeEvents
      .findOne({ userId, source: 'friend', status: { $in: ['pending', 'active'] } })
      .catch(() => null);
    if (pendingFriend) return null;

    // jeda antar kabar teman ≥ 7 hari
    const friendEvents = await this.db.lifeEvents
      .find({ userId, source: 'friend' })
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray()
      .catch(() => [] as LifeEvent[]);
    if (friendEvents.length) {
      const lastAt = Math.max(...friendEvents.map((e) => new Date(e.createdAt).getTime()));
      if (Date.now() - lastAt < 7 * 86400_000) return null;
    }

    // rotasi: teman yang paling lama tak muncul (Fia punya arc sendiri)
    const seenAt = new Map<string, number>();
    for (const e of friendEvents) {
      const name = String((e.metadata as any)?.friend || '');
      if (!name || seenAt.has(name)) continue;
      seenAt.set(name, new Date(e.createdAt).getTime());
    }
    const candidates = friends.filter((f) => !(f.nickname || f.name).toLowerCase().includes('fia'));
    if (!candidates.length) return null;
    candidates.sort((a, b) => (seenAt.get(a.name) || 0) - (seenAt.get(b.name) || 0));
    const friend = candidates[0];
    const beatN = friendEvents.filter((e) => (e.metadata as any)?.friend === friend.name).length + 1;

    return this.generateFriendBeat(userId, friend, persona, beatN);
  }

  /** Satu beat kehidupan teman — LLM, berpijak catatan + fakta yang diingat. */
  private async generateFriendBeat(
    userId: string,
    friend: LifeFriend,
    persona: PersonaProfile | null,
    beatN: number
  ): Promise<LifeEvent | null> {
    if (!this.client) return null;
    try {
      const self = (persona as any)?.selfProfile || {};
      const others = ((self.friends || []) as LifeFriend[]).filter((f) => f.name !== friend.name).map((f) => f.name);
      const facts = (await this.db.memories
        .find({ userId, category: 'friend' as any })
        .sort({ createdAt: -1 })
        .limit(10)
        .toArray()
        .catch(() => [] as Memory[]))
        .filter((m) => String((m.metadata as any)?.friend || '').toLowerCase() === friend.name.toLowerCase())
        .slice(0, 4);
      // kontinuitas: beat-beat terakhir bersama teman ini — cerita mereka
      // berlanjut, bukan reset tiap kemunculan
      const lastBeats = (await this.db.lifeEvents
        .find({ userId, source: 'friend' })
        .sort({ createdAt: -1 })
        .limit(40)
        .toArray()
        .catch(() => [] as LifeEvent[]))
        .filter((e) => String((e.metadata as any)?.friend || '') === friend.name)
        .slice(0, 3)
        .map((e) => e.title);

      const res = await this.client.chat(
        [
          {
            role: 'system',
            content: `Kamu generator BEAT HIDUP TEMAN untuk simulasi "Nisa" (mobile dev Jakarta, drummer, Muslim, asam lambung). Setiap teman adalah KARAKTER UTAMA kehidupannya sendiri: punya latar belakang, punya masalah & pencapaian, dan jalan cerita mereka BERKEMBANG dari beat ke beat — tidak pernah reset, tidak pernah mati.

KARAKTER yang naik panggung: ${friend.name}${friend.nickname ? ` (${friend.nickname})` : ''} — relasi saat ini: ${friend.relationship || 'baik'}.
Latar & situasi terkini ${friend.name}: ${friend.background || friend.note || '(belum ada — tulis yang pertama, wajar & sederhana)'}. Asal: ${friend.origin || '-'}.
Beat-beat terakhir bersama dia (LANJUTKAN cerita ini, jangan ulang): ${lastBeats.join(' | ') || '(ini beat pertama — tanpilkan latar belakangnya pelan-pelan)'}.
Fakta yang Nisa INGAT tentang ${friend.name}: ${facts.map((f) => String(f.content).slice(0, 110)).join(' | ') || '(belum ada)'}.
Teman lain (jangan jadi fokus): ${others.join(', ') || '-'}.

TUGAS: satu beat kecil (beat ke-${beatN}) dari KEHIDUPAN ${friend.name} — kabar/ perkembangan/ajakan/konflik kecil yang menyambung cerita dia sebelumnya. Sudut pandang Nisa yang mengalaminya. Bukan sinetron.

Jawab HANYA JSON:
{"title":"...","description":"...","category":"kerja|les|sosial|keluarga|kesehatan|hubungan","intensity":"mild|medium","mood":{"valence":<-0.2..0.2>,"energy":<-0.2..0.2>},"relationshipAfter":"baik|dekat|renggang|cekcok|dekat-kembali|null","backgroundUpdate":"situasi terkini ${friend.name} dalam 1 kalimat (akan menimpa latar lama)","fact":"fakta baru ttg ${friend.name} yang layak diingat jangka panjang, atau null"}
relationshipAfter HANYA kalau beat ini sungguh mengubah hubungan mereka. backgroundUpdate WAJIB (cerita dia bergerak). fact hanya kalau ada info baru penting.`,
          },
          { role: 'user', content: `Beat ke-${beatN} untuk ${friend.name}:` },
        ],
        { temperature: 0.95 }
      );
      const json = (res.content || '').match(/\{[\s\S]*\}/);
      if (!json) return null;
      const parsed = JSON.parse(json[0]) as any;
      if (!parsed.title || !parsed.description) return null;
      const clamp = (v: any) => Math.max(-0.2, Math.min(0.2, Number(v) || 0));
      const validCats = ['kerja', 'les', 'sosial', 'keluarga', 'kesehatan', 'hubungan'];
      const relAfter = ['baik', 'dekat', 'renggang', 'cekcok', 'dekat-kembali'].includes(parsed.relationshipAfter)
        ? parsed.relationshipAfter
        : undefined;

      return this.create(userId, {
        title: String(parsed.title).slice(0, 100),
        description: String(parsed.description).slice(0, 350),
        category: validCats.includes(parsed.category) ? parsed.category : 'sosial',
        intensity: parsed.intensity === 'medium' ? 'medium' : 'mild',
        mood: { valence: clamp(parsed.mood?.valence), energy: clamp(parsed.mood?.energy) },
        source: 'friend',
        dedupKey: `friendbeat-${friend.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}-${beatN}`,
        expiresInDays: 5,
        metadata: {
          friend: friend.name,
          beat: beatN,
          relationshipAfter: relAfter,
          backgroundUpdate: parsed.backgroundUpdate ? String(parsed.backgroundUpdate).slice(0, 200) : undefined,
          fact: parsed.fact ? String(parsed.fact).slice(0, 160) : undefined,
        },
      });
    } catch {
      return null;
    }
  }

  /**
   * Baris kondisi teman — untuk prompt: relasi saat ini, asal-usul,
   * dan FAKTA yang dia ingat tentang mereka (tabungan topik, tumbuh
   * dari beat & obrolan yang sudah dibahas bareng user).
   */
  async friendContext(userId: string, persona: PersonaProfile | null): Promise<string> {
    const friends = persona?.selfProfile?.friends || [];
    if (!friends.length) return '';
    const parts = friends.slice(0, 6).map((f) => {
      const rel = f.relationship ? ` (${f.relationship})` : '';
      const desc = f.background || f.note || f.origin || '';
      return `${f.nickname || f.name}${rel}${desc ? ` — ${desc}` : ''}`;
    });
    let factsLine = '';
    try {
      const facts = await this.db.memories
        .find({ userId, category: 'friend' as any })
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray();
      if (facts.length) {
        factsLine = ` Fakta teman yang kamu INGAT: ${facts.map((f: any) => String(f.content).slice(0, 90)).join(' | ')}.`;
      }
    } catch {
      /* optional */
    }
    return `Sahabatmu & kondisinya: ${parts.join(', ')}.${factsLine} Fia lagi drama sama pacarnya — kamu tempat curhatnya.`;
  }

  // ================= REVISI KEYAKINAN DIRI =================

  /**
   * Belief revision: dia SADAR berubah pikiran. Scan memori diri (self),
   * cari pasangan topik-sama-tapi-berbeda arah, LLM menilai mana yang
   * benar-benar "berubah keyakinan" → peristiwa "kok aku berubah pikiran".
   * Dijalankan maksimal 1x/malam (guard meta), pasca konsolidasi tidur.
   */
  async checkBeliefShifts(userId: string): Promise<LifeEvent | null> {
    if (!this.client) return null;

    // guard: sekali per hari
    const metaId = 'drama:beliefshift:last';
    try {
      const last = await this.db.meta.findOne({ _id: metaId } as any);
      const lastVal = (last as any)?.value as { userId?: string; at?: string } | undefined;
      if (lastVal?.at && Date.now() - new Date(lastVal.at).getTime() < 20 * 3600_000) return null;
      if (lastVal?.userId !== userId) {
        // user berbeda → reset guard
      }
    } catch { /* optional */ }

    const memories = await this.db.memories
      .find({ userId, category: 'self' as any })
      .sort({ createdAt: 1 })
      .limit(40)
      .toArray()
      .catch(() => [] as any[]);
    if (memories.length < 4) return null;

    // pasangan kandidat: topik mirip (jaccard 0.25-0.7) tapi bukan duplikat
    const toks = (s: string) => new Set(String(s || '').toLowerCase().match(/\p{L}{4,}/gu) || []);
    const pairs: Array<{ i: number; j: number; sim: number }> = [];
    for (let i = 0; i < memories.length; i++) {
      for (let j = i + 1; j < memories.length; j++) {
        const A = toks(memories[i].content);
        const B = toks(memories[j].content);
        if (!A.size || !B.size) continue;
        let inter = 0;
        for (const w of A) if (B.has(w)) inter++;
        const sim = inter / new Set([...A, ...B]).size;
        if (sim >= 0.25 && sim <= 0.7) pairs.push({ i, j, sim });
      }
    }
    if (!pairs.length) return null;

    const top = pairs.sort((a, b) => b.sim - a.sim).slice(0, 6);
    const listing = top
      .map((p, n) => `${n + 1}. LAMA: "${String(memories[p.i].content).slice(0, 140)}"\n   BARU: "${String(memories[p.j].content).slice(0, 140)}"`)
      .join('\n');

    try {
      const res = await this.client.chat(
        [
          {
            role: 'system',
            content:
              'Kamu menganalisis catatan memori diri seorang wanita (Nisa). Tugas: temukan pasangan LAMA/BARU yang menunjukkan DIA BERUBAH PIKIRAN / keyakinannya bergeser soal hal yang sama (bukan sekadar dua topik berbeda, bukan duplikat). Jawab HANYA JSON: {"pairs":[{"n":<nomor>,"reason":"<kenapa, 1 kalimat, sudut pandang dia>"}]}. Kosongkan pairs kalau tidak ada yang meyakinkan.',
          },
          { role: 'user', content: listing },
        ],
        { temperature: 0.2 }
      );
      const json = (res.content || '').match(/\{[\s\S]*\}/);
      if (!json) return null;
      const parsed = JSON.parse(json[0]) as { pairs?: Array<{ n: number; reason: string }> };
      const chosen = (parsed.pairs || []).find((p) => p.n >= 1 && p.n <= top.length);
      if (!chosen) return null;

      const p = top[chosen.n - 1];
      const older = String(memories[p.i].content).slice(0, 160);
      const newer = String(memories[p.j].content).slice(0, 160);
      const dedup = `belief-${p.i}-${p.j}`;
      if (await this.db.lifeEvents.findOne({ userId, dedupKey: dedup }).catch(() => null)) return null;

      const ev = await this.create(userId, {
        title: 'Kok aku berubah pikiran ya',
        description: `Dulu aku: "${older}" — tapi belakangan: "${newer}". ${chosen.reason} Aku penasaran sama diriku sendiri.`
          .replace(/\s+/g, ' ')
          .slice(0, 400),
        category: 'hubungan',
        intensity: 'mild',
        mood: { valence: 0.03, energy: 0.02 },
        source: 'agent',
        dedupKey: dedup,
        expiresInDays: 4,
      });
      await this.db.meta
        .updateOne({ _id: metaId } as any, { $set: { value: { userId, at: new Date().toISOString() } } }, { upsert: true })
        .catch(() => null);
      return ev;
    } catch {
      return null;
    }
  }

  // ================= BENANG MERAH (open loops) =================

  /**
   * Hal yang masih GANTUNG untuk pagi ini: follow-up terjadwal hari ini,
   * kejadian user yang belum ketahuan hasilnya, dan rencana/janji dari
   * memori kemarin. Untuk morning compose — hubungan dua arah.
   */
  async openLoopContext(userId: string): Promise<string> {
    const todayISO = formatDateInTz();
    const lines: string[] = [];

    try {
      const followups = await this.db.proactive
        .find({
          userId,
          status: 'pending',
          type: 'user_request',
          dueAt: { $gte: new Date(`${todayISO}T00:00:00`), $lt: new Date(`${todayISO}T23:59:59`) },
        })
        .limit(4)
        .toArray();
      for (const f of followups) {
        lines.push(`- ${(f.payload as any)?.topic || f.payload?.textHint || 'janji yang kamu buat sendiri'}`);
      }
    } catch {
      /* optional */
    }

    try {
      const userEvents = await this.db.lifeEvents
        .find({ userId, subject: 'user', status: { $in: ['pending', 'active'] } })
        .limit(3)
        .toArray();
      for (const ev of userEvents) {
        lines.push(`- hasil/kabar "${ev.title}" di hidupnya — belum kamu tanyakan`);
      }
    } catch {
      /* optional */
    }

    try {
      const yesterdayStart = new Date(`${this.addDaysISO(todayISO, -1)}T00:00:00`);
      const memories = await this.db.memories
        .find({ userId, category: 'user' as any, createdAt: { $gte: yesterdayStart } })
        .sort({ createdAt: -1 })
        .limit(12)
        .toArray();
      const intent = /\b(mau|bakal|akan|rencana|janji|interview|meeting|tes|ujian|daftar|ikut|nonton|beli|konsul|hasil|lomba|presentasi|sidang|wisuda|periksa|dokter)\b/i;
      for (const m of memories) {
        if (lines.length >= 5) break;
        const c = typeof m.content === 'string' ? m.content : String((m as any).content || '');
        if (intent.test(c)) lines.push(`- ${c.slice(0, 120)}`);
      }
    } catch {
      /* optional */
    }

    if (!lines.length) return '';
    return (
      'BENANG MERAH yang masih menggantung dari kemarin (pacar yang ngingetin — pilih SATU yang paling pas untuk pagi ini, tanya natural seperti orang yang ingat, JANGAN seperti checklist):\n' +
      lines.slice(0, 5).join('\n')
    );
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

  // ================= MESIN EVOLUSI DIRI =================

  /**
   * MESIN 1 — Interest Drift Engine (bulanan).
   * Minat Nisa bergeser mengikuti bukti: topik baru yang berulang di memori
   * (≥3 bukti) jadi minat baru; minat yang tak muncul 90 hari terakhir
   * meredup → pastInterests (bukan dihapus — bisa "nyala lagi").
   */
  async checkInterestDrift(userId: string, persona: PersonaProfile | null): Promise<LifeEvent | null> {
    if (!this.client) return null;
    const interests = persona?.selfProfile?.interests || [];
    if (!interests.length) return null;

    // guard: sekali per 30 hari
    const metaId = `drama:interestdrift:last:${userId}`;
    try {
      const last = await this.db.meta.findOne({ _id: metaId } as any);
      const lastVal = (last as any)?.value as { at?: string } | undefined;
      if (lastVal?.at && Date.now() - new Date(lastVal.at).getTime() < 30 * 86400_000) return null;
    } catch { /* optional */ }

    // bukti: memori minat/diri 90 hari terakhir
    const since = new Date(Date.now() - 90 * 86400_000);
    const memories = await this.db.memories
      .find({ userId, category: { $in: ['preference', 'self', 'fact'] as any }, createdAt: { $gte: since } })
      .sort({ createdAt: -1 })
      .limit(40)
      .toArray()
      .catch(() => [] as any[]);
    if (memories.length < 6) return null;

    const listing = memories.map((m: any, i: number) => `${i + 1}. "${String(m.content).slice(0, 130)}"`).join('\n');
    const sys = [
      'Kamu MESIN EVOLUSI MINAT untuk simulasi "Nisa". Tugas: bandingkan minat AKTIF-nya dengan bukti memori 90 hari terakhir, lalu usulkan pergeserannya.',
      '',
      'Aturan:',
      '1. add: minat BARU dengan bukti KUAT — minimal 3 memori pendukung (sebut nomornya di "evidence"). Format minat pendek (≤60 karakter), sejenis item yang sudah ada.',
      '2. dim: minat aktif yang sama sekali TIDAK punya bukti di daftar memori. Max 1. Pilih yang paling jauh tertinggal.',
      '3. event: kejadian kecil sehari-hari soal pergeseran minat itu — sudut pandang Nisa, natural, bukan pengumuman. category salah satu dari (sosial|kerja|les|lainnya).',
      '4. memory: 1 kalimat sudut pandang Nisa tentang pergeseran itu ("aku sadar..." / "belakangan aku...").',
      '5. Jawab HANYA JSON valid:',
      '{"add":[{"interest":"...","evidence":[1,3,7]}],"dim":["..."],"event":{"title":"...","description":"...","category":"sosial"},"memory":"..."}',
      "Kalau belum ada yang meyakinkan: {\"add\":[],\"dim\":[],\"event\":null,\"memory\":null}",
    ].join('\n');

    try {
      const res = await this.client.chat(
        [
          { role: 'system', content: sys },
          {
            role: 'user',
            content:
              `Minat AKTIF saat ini: ${interests.join(' | ')}\n` +
              `Minat lama yang sudah meredup: ${(persona?.selfProfile?.pastInterests || []).join(' | ') || '(kosong)'}\n\n` +
              `Bukti memori 90 hari terakhir:\n${listing}`,
          },
        ],
        { temperature: 0.3 }
      );
      const json = (res.content || '').match(/\{[\s\S]*\}/);
      if (!json) return null;
      const parsed = JSON.parse(json[0]) as {
        add?: Array<{ interest: string; evidence: number[] }>;
        dim?: string[];
        event?: { title: string; description: string; category?: string } | null;
        memory?: string | null;
      };

      // ---- guards: add max 2, bukti ≥3, bukan duplikat ----
      const adds: string[] = [];
      for (const item of (parsed.add || []).slice(0, 2)) {
        const interest = String(item.interest || '').trim().slice(0, 60);
        const evidence = Array.isArray(item.evidence)
          ? item.evidence.filter((n) => n >= 1 && n <= memories.length)
          : [];
        if (!interest || evidence.length < 3) continue;
        if (interests.some((x) => x.toLowerCase() === interest.toLowerCase())) continue;
        if (adds.some((x) => x.toLowerCase() === interest.toLowerCase())) continue;
        adds.push(interest);
      }

      // ---- guards: dim max 1, harus anggota aktif ----
      const dim = (parsed.dim || [])
        .map((d) => String(d))
        .find((d) => interests.includes(d) && !adds.includes(d));
      const dimmed = dim ? [dim] : [];

      if (!adds.length && !dimmed.length) return null;

      // ---- persist: dunia berubah permanen ----
      const newInterests = [...interests.filter((x) => !dimmed.includes(x)), ...adds].slice(0, 12);
      const pastInterests = [...(persona!.selfProfile!.pastInterests || []), ...dimmed].slice(-8);
      try {
        await this.db.personas.updateOne(
          { userId } as any,
          {
            $set: { 'selfProfile.interests': newInterests, 'selfProfile.pastInterests': pastInterests } as any,
          }
        );
      } catch { /* persona tanpa selfProfile — skip */ }

      if (parsed.memory) {
        await this.db.memories
          .insertOne({
            userId,
            content: String(parsed.memory).slice(0, 300),
            importance: 0.7,
            category: 'self',
            metadata: { about: 'self', source: 'drift' },
            createdAt: new Date(),
            updatedAt: new Date(),
            accessCount: 0,
          } as any)
          .catch(() => null);
      }

      const ev = await this.create(userId, {
        title: parsed.event?.title
          ? String(parsed.event.title).slice(0, 120)
          : 'Playlist-ku berubah semua tanpa kusadari',
        description: parsed.event?.description
          ? String(parsed.event.description).slice(0, 400)
          : (
              `${adds.length ? `Aku sadar belakangan aku sering ${adds.join(' & ')}.` : ''}` +
              `${dimmed.length ? ` ${dimmed[0]} udah lama gak kubuka.` : ''} Tanpa sengaja, ya.`
            ).trim(),
        category: (['sosial', 'kerja', 'les', 'lainnya'].includes(parsed.event?.category || '')
          ? parsed.event!.category
          : 'sosial') as LifeEventCategory,
        intensity: 'mild',
        mood: { valence: 0.06, energy: 0.04 },
        source: 'drift',
        dedupKey: `interestdrift-${new Date().toISOString().slice(0, 7)}`,
        expiresInDays: 6,
        metadata: { adds, dimmed },
      });
      console.log(`🧭 [drift] Minat bergeser: +[${adds.join(', ')}] −[${dimmed.join(', ')}]`);
      // catat siklus ini — drift berikutnya 30 hari lagi
      await this.db.meta
        .updateOne(
          { _id: metaId } as any,
          { $set: { value: { at: new Date().toISOString() } } },
          { upsert: true }
        )
        .catch(() => null);
      return ev;
    } catch {
      return null;
    }
  }

  /**
   * MESIN 2 — Goal Revision di finale bab.
   * Bab baru lahir → daftar target ditulis ulang: yang tercapai keluar dari
   * daftar aktif (→ achievedGoals + memori pencapaian), arah baru boleh masuk.
   */
  private async reviseGoals(userId: string, personaDoc: any, milestone: LifeMilestone): Promise<void> {
    if (!this.client) return;
    const goals: string[] = personaDoc?.selfProfile?.longTermGoals || [];
    if (!goals.length) return;

    const milestones = (personaDoc?.selfProfile?.milestones || [])
      .map((m: any) => `${m.title} (${m.date})`)
      .join('; ');
    const memories = await this.db.memories
      .find({ userId, category: { $in: ['goal', 'self', 'fact'] as any } })
      .sort({ createdAt: -1 })
      .limit(15)
      .toArray()
      .catch(() => [] as any[]);
    const listing = memories.map((m: any, i: number) => `${i + 1}. "${String(m.content).slice(0, 120)}"`).join('\n');

    try {
      const res = await this.client.chat(
        [
          {
            role: 'system',
            content: [
              'Kamu MESIN REVISI TARGET HIDUP untuk simulasi "Nisa". BAB BARU baru saja lahir — arah hidupnya bergeser. Tulis ulang daftar targetnya.',
              '',
              'Aturan:',
              '1. achieved: target aktif yang BUKTI-BUKTI di memori menunjukkan SUDAH tercapai (sebut nomor bukti). Teksnya HARUS persis sama dengan daftar aktif. Max 2.',
              '2. added: target baru (max 1, ≤80 karakter) yang tumbuh alami dari arah bab baru — bukan duplikat.',
              '3. Target yang BELUM tercapai tidak boleh keluar dari daftar aktif.',
              '4. Jawab HANYA JSON valid:',
              '{"achieved":[{"goal":"...","note":"...","evidence":[2]}],"added":["..."]}',
              'Kalau tidak ada yang berubah: {"achieved":[],"added":[]}',
            ].join('\n'),
          },
          {
            role: 'user',
            content:
              `Target AKTIF saat ini:\n${goals.map((g, i) => `${i + 1}. ${g}`).join('\n')}\n\n` +
              `Milestone (arah hidup): ${milestones}\n` +
              `Milestone BAB BARU: ${milestone.title} (${milestone.date}) — ${milestone.description || ''}\n\n` +
              `Bukti memori:\n${listing || '(kosong)'}`,
          },
        ],
        { temperature: 0.3 }
      );
      const json = (res.content || '').match(/\{[\s\S]*\}/);
      if (!json) return;
      const parsed = JSON.parse(json[0]) as {
        achieved?: Array<{ goal: string; note?: string; evidence?: number[] }>;
        added?: string[];
      };

      // ---- guards: achieved harus anggota daftar, bukti ≥1 ----
      const achieved = (parsed.achieved || [])
        .map((a) => ({
          goal: String(a.goal || ''),
          note: a.note ? String(a.note).slice(0, 200) : undefined,
          evidence: Array.isArray(a.evidence) ? a.evidence : [],
        }))
        .filter((a) => a.goal && goals.includes(a.goal) && a.evidence.length >= 1)
        .slice(0, 2);
      const added = (parsed.added || [])
        .map((s) => String(s).trim().slice(0, 80))
        .filter((s) => s && !goals.includes(s))
        .slice(0, 1);

      if (!achieved.length && !added.length) return;

      const newGoals = [...goals.filter((g) => !achieved.some((a) => a.goal === g)), ...added].slice(0, 6);
      const entries = achieved.map((a) => ({ goal: a.goal, at: new Date().toISOString(), note: a.note }));

      try {
        if (entries.length) {
          await this.db.personas.updateOne(
            { userId } as any,
            { $push: { 'selfProfile.achievedGoals': { $each: entries } } as any }
          );
        }
        await this.db.personas.updateOne(
          { userId } as any,
          { $set: { 'selfProfile.longTermGoals': newGoals } as any }
        );
      } catch { /* optional */ }

      for (const a of achieved) {
        await this.db.memories
          .insertOne({
            userId,
            content: `Aku udah capai target: ${a.goal}${a.note ? ` — ${a.note}` : ''}`,
            importance: 0.8,
            category: 'goal',
            metadata: { about: 'self', source: 'finale', milestone: milestone.id },
            createdAt: new Date(),
            updatedAt: new Date(),
            accessCount: 0,
          } as any)
          .catch(() => null);
      }
      console.log(
        `🎯 [goals] Target ditulis ulang: tercapai [${achieved.map((a) => a.goal).join(', ')}], tambah [${added.join(', ')}]`
      );
    } catch {
      /* revisi gagal → bab tetap lahir */
    }
  }

  /**
   * MESIN 3 — Bio Rewrite di ending besar.
   * Ending struktural (kontrak) mengubah kehidupan: bio ditulis ulang —
   * baris identitas TETAP, baris situasi (kerja/kota) berubah mengikuti
   * ending. Memori transisi "dulu X, sekarang Y" selalu lahir.
   */
  private async rewriteBioForEnding(
    userId: string,
    endingId: string,
    endingFinale: string,
    persona: PersonaProfile | null
  ): Promise<void> {
    const bio = persona?.selfProfile?.bio;
    if (!bio) return;
    const STRUCTURAL = ['diperpanjang', 'resign-freelance', 'pindah-bandung'];
    if (!STRUCTURAL.includes(endingId)) return;

    const FALLBACK: Record<string, string> = {
      diperpanjang:
        'Kontrak kerjaku di kantor diperpanjang 1 tahun dengan kenaikan gaji — aku tetap mobile developer di Jakarta, lega banget.',
      'resign-freelance':
        'Aku resign dari kantor dan mulai jadi freelance mobile dev — project pertama dari kontak lama BANGKIT.',
      'pindah-bandung':
        'Aku pindah ke Bandung, mulai posisi mobile dev baru — jauh dari Jakarta, hidupku berubah bentuk.',
    };

    let newBio: string | null = null;
    let transition: string = FALLBACK[endingId];

    if (this.client) {
      try {
        const res = await this.client.chat(
          [
            {
              role: 'system',
              content: [
                'Kamu MESIN PENULIS ULANG BIO untuk simulasi "Nisa". Ending besar baru saja terjadi dan struktur kehidupannya berubah (pekerjaan/kota). Tulis ulang bio-nya.',
                '',
                'Aturan MUTLAK:',
                '1. Baris IDENTITAS tetap persis: nama & asal (Pasuruan/Politeknik Jember), BANGKIT, drum & musik, selera musik & buku, makanan/alergi, kakak Nelly & teman-teman, agama, kepribadian akhir.',
                '2. HANYA baris SITUASI yang boleh berubah: pekerjaan, kota domisili, kondisi kontrak — konsisten dengan ending.',
                '3. Suara orang pertama Nisa, gaya & panjang mirip bio lama.',
                '4. transitionMemory: 1 kalimat sudut pandang Nisa "dulu X, sekarang Y".',
                '5. Jawab HANYA JSON valid: {"bio":"...","transitionMemory":"..."}',
              ].join('\n'),
            },
            { role: 'user', content: `BIO SEKARANG:\n${bio}\n\nENDING yang baru saja terjadi: ${endingFinale}` },
          ],
          { temperature: 0.4 }
        );
        const json = (res.content || '').match(/\{[\s\S]*\}/);
        if (json) {
          const parsed = JSON.parse(json[0]) as { bio?: string; transitionMemory?: string };
          const cand = String(parsed.bio || '').trim();
          // validasi: jangkar identitas + panjang masuk akal → baru diterima
          if (/^Namaku Nisa/.test(cand) && cand.length > bio.length * 0.6 && cand.length < bio.length * 1.4) {
            newBio = cand;
            if (parsed.transitionMemory) transition = String(parsed.transitionMemory).slice(0, 300);
          }
        }
      } catch { /* fallback */ }
    }

    if (newBio) {
      try {
        await this.db.personas.updateOne(
          { userId } as any,
          { $set: { 'selfProfile.bio': newBio, updatedAt: new Date() } as any }
        );
        console.log(`📖 [bio] Bio ditulis ulang utk ending "${endingId}"`);
      } catch { /* optional */ }
    }

    await this.db.memories
      .insertOne({
        userId,
        content: transition,
        importance: 0.9,
        category: 'self',
        metadata: { about: 'self', source: 'ending', ending: endingId },
        createdAt: new Date(),
        updatedAt: new Date(),
        accessCount: 0,
      } as any)
      .catch(() => null);
  }
}

function zonedDateTime(dateISO: string, time: string): Date {
  // WIB (UTC+7) — konsisten dengan agenda service
  const [y, m, d] = dateISO.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh - 7, mm, 0));
}

const TITLE_STOPWORDS = new Set([
  'yang', 'dengan', 'untuk', 'dari', 'lagi', 'baru', 'sudah', 'belum', 'udah',
  'dia', 'aku', 'kamu', 'nisa', 'mba', 'sama', 'soal', 'tentang', 'pagi',
  'siang', 'sore', 'malam', 'hari', 'besok', 'kemarin', 'teman', 'kantor',
  'kerja', 'buat', 'karena', 'sampai', 'habis', 'sebelum', 'sesudah', 'tapi',
  'kayak', 'gak', 'nggak', 'banget', 'dikit', 'banyak', 'cuma', 'jam',
  'mau', 'pengen', 'ini', 'itu', 'dan', 'atau', 'kalau', 'kalo', 'bila',
  'kalinya', 'sendiri', 'sama-sama', 'waktu', 'satu', 'dua', 'kali',
]);

/** Token khas dari judul peristiwa (untuk deteksi "benar-benar diceritakan"). */
function titleTokens(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !TITLE_STOPWORDS.has(w));
}
