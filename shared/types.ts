// Shared types for Niche Daily

export type MemoryCategory =
  | 'preference'
  | 'fact'
  | 'event'
  | 'relationship'
  | 'task'
  | 'goal'
  | 'self'
  | 'friend';

export type ToolCategory = 'productivity' | 'information' | 'lifestyle' | 'relationship' | 'system' | 'custom' | 'life';

export type ActivityStatus = 'planned' | 'ongoing' | 'done' | 'skipped';

export type ProactiveType =
  | 'morning_greeting'
  | 'activity_start'
  | 'activity_end'
  | 'midday_checkin'
  | 'evening_wrap'
  | 'commute_leave'
  | 'commute_home'
  | 'idle_nudge'
  | 'user_request'
  | 'user_event_check'
  | 'cycle_notice'
  | 'custom';

export type ProactiveStatus = 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed';

// ===== Siklus bulanan (datang bulan) =====

export type CyclePhase = 'mens' | 'folikular' | 'ovulasi' | 'luteal' | 'pms';

export interface CycleState {
  userId: string;
  /** Tanggal mulai mens terakhir (YYYY-MM-DD, zona aplikasi). */
  lastPeriodStart: string;
  /** Panjang siklus saat ini (hari) — di-roll ulang tiap siklus (26–32). */
  cycleLength: number;
  /** Lama mens siklus ini (hari, 4–6). */
  periodLength: number;
  updatedAt: Date;
}

export interface CycleContext {
  phase: CyclePhase;
  /** Hari ke-N dalam siklus (1-based). */
  dayOfCycle: number;
  /** Hari ke-N di dalam fase saat ini. */
  daysIntoPhase: number;
  /** Estimasi hari menuju mens berikutnya (0 = hari-H). */
  daysUntilNextPeriod: number;
  /** Tanggal mulai siklus aktif (YYYY-MM-DD). */
  lastPeriodStart: string;
  /** Ngidam hari ini (stabil seharian, seeded) — null di fase netral. */
  craving: string | null;
  /** Baris ringkas fase untuk prompt mood/jadwal. */
  hint: string;
} 

/** Ephemeral timed reminders — NOT long-term memories. Drop after sent/cancel. */
export type ReminderStatus = 'pending' | 'sending' | 'sent' | 'cancelled' | 'failed';

export interface Reminder {
  _id?: string;
  id: string;
  userId: string;
  /** What to remind about (short). */
  text: string;
  /** When to fire (absolute UTC Date). */
  dueAt: Date;
  status: ReminderStatus;
  /** Original user phrasing, e.g. "15 menit lagi" / "jam 20:00". */
  rawWhen?: string;
  /** Optional source message snippet. */
  sourceText?: string;
  createdAt: Date;
  updatedAt: Date;
  sentAt?: Date;
  cancelledAt?: Date;
  error?: string;
}

export interface Memory {
  _id?: string;
  userId: string;
  content: string;
  importance: number;
  category: MemoryCategory;
  embedding?: number[];
  createdAt: Date;
  updatedAt: Date;
  lastAccessedAt?: Date;
  accessCount: number;
  metadata?: Record<string, unknown>;
}

export interface MemoryExtractionResult {
  memories: Array<{
    content: string;
    importance: number;
    category: MemoryCategory;
    metadata?: Record<string, unknown>;
  }>;
  confidence: number;
  /** Kondisi terbaru user (lokasi/aktivitas/status) — sementara, TIDAK untuk memori jangka panjang. */
  userStatus?: UserStatusObservation | null;
}

export interface UserStatusObservation {
  changed: boolean;
  /** Natural pendek bahasa Indonesia, mis. "udah sampai rumah", "masih di kantor". */
  status: string;
  kind: 'location' | 'activity' | 'status' | 'other';
  confidence: number;
}

export interface UserStateEntry {
  status: string;
  kind: string;
  rawText: string;
  at: Date;
}

export interface UserState {
  userId: string;
  current: UserStateEntry | null;
  history: UserStateEntry[];
  updatedAt: Date;
}

export interface ToolParameter {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required: boolean;
  default?: unknown;
}

export interface Tool {
  id: string;
  name: string;
  description: string;
  category: ToolCategory;
  functionCode: string;
  parameters: ToolParameter[];
  enabled: boolean;
  builtin: boolean;
  createdAt: Date;
  updatedAt: Date;
  source?: 'builtin' | 'self_created' | 'web_ui';
}

export interface ToolExecution {
  toolId: string;
  toolName: string;
  parameters: Record<string, unknown>;
  result: unknown;
  success: boolean;
  error?: string;
  timestamp: Date;
}

/**
 * Heavy automation "bots" — manually authored, not auto-generated tools.
 * Triggered by chat, run in background, notify WhatsApp when finished.
 */
export type BotParameterType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface BotParameter {
  name: string;
  type: BotParameterType;
  description: string;
  required: boolean;
  default?: unknown;
  /** Optional examples shown when agent asks for missing params. */
  examples?: string[];
}

export type BotRunStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export interface AutomationBot {
  _id?: string;
  /** Stable id, e.g. bot_research_report */
  id: string;
  /** Unique snake_case name for tools, e.g. research_report */
  name: string;
  /** Human title */
  title: string;
  /** Rich description for matching user intent */
  description: string;
  /** Optional trigger phrases / keywords to help matching */
  triggers?: string[];
  parameters: BotParameter[];
  /**
   * Named handler registered in code (preferred for heavy work).
   * Example: "http_fetch", "shell_job" (only if you implement handler).
   */
  handler: string;
  /** Optional static config passed to handler (URLs, defaults, etc.) */
  config?: Record<string, unknown>;
  /** Optional sandbox code (async function execute(params, ctx)) — only if no named handler needs it */
  functionCode?: string;
  enabled: boolean;
  /** Max runtime before fail (ms). Default 10 minutes. */
  timeoutMs?: number;
  /** Message template pieces (agent may rephrase in persona) */
  ackMessageHint?: string;
  successMessageHint?: string;
  failureMessageHint?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface BotRun {
  _id?: string;
  id: string;
  botId: string;
  botName: string;
  userId: string;
  status: BotRunStatus;
  parameters: Record<string, unknown>;
  triggerText?: string;
  result?: unknown;
  error?: string;
  /** True after WA/user was notified of terminal status */
  notified?: boolean;
  createdAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  updatedAt: Date;
}

export interface PersonaProfile {
  _id?: string;
  userId: string;
  name: string;
  role: string;
  speechStyle: string;
  traits: string[];
  relationshipToUser: string;
  boundaries?: string;
  timezone: string;
  userName?: string;
  rawIntro?: string;
  onboarded: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Identitas & kehidupan Nisa sendiri — bukan tentang user.
   *  Dipakai untuk grounding jadwal harian + prompt system chat. */
  selfProfile?: SelfProfile;
}

/** Kehidupan pribadi persona (self-model). */
export interface SelfProfile {
  /** Narasi inti: latar belakang, pendidikan, kerja, keluarga, agama. */
  bio?: string;
  /** Minat terstruktur — sumber material chat, jadwal & pencarian topik.
   *  Berevolusi via Interest Drift Engine (bukan seed permanen). */
  interests?: string[];
  /** Minat lama yang meredup — tidak dihapus, bisa "nyala lagi" kalau muncul di memori. */
  pastInterests?: string[];
  /** Target/rencana jangka panjang — ditulis ulang di tiap finale bab. */
  longTermGoals?: string[];
  /** Target yang SUDAH dicapai — riwayat pencapaian (keluar dari daftar aktif). */
  achievedGoals?: Array<{ goal: string; at: string; note?: string }>;
  /** Teman dekat & keluarga — aktor pendukung kehidupan (ultah jadi agenda). */
  friends?: LifeFriend[];
  /** Milestone hidup besar (deadline kontrak, target, anniversary). */
  milestones?: LifeMilestone[];
  /** Tanggal yang dikenang tiap tahun (konser bareng user, jadian, dsb.). */
  anniversaries?: LifeAnniversary[];
}

/** Teman/keluarga di kehidupan persona. */
export interface LifeFriend {
  name: string;
  /** Panggilan akrab, mis. "Bila". */
  nickname?: string;
  /** MM-DD (tanpa tahun) — dipakai untuk agenda ultah tahunan. */
  birthday?: string;
  /** Relasi singkat. */
  note?: string;
  /** Kondisi hubungan dengan Nisa saat ini — warnai cara dia menyebut teman. */
  relationship?: 'baik' | 'dekat' | 'renggang' | 'cekcok' | 'dekat-kembali';
  /** Dari mana mereka berkenalan — keterangan yang lahir dari cerita. */
  origin?: string;
  /** Teman yang lahir dari mesin bab (bukan seed awal). */
  generated?: boolean;
  /** Latar & situasi terkini kehidupan TEMAN (pekerjaan, kondisi,
   *  jalan cerita mereka) — ber evolusi tiap beat yang dibahas. */
  background?: string;
}

/** Tanggal bersejarah dalam setahun (MM-DD) yang Nisa kenang tiap tahun. */
export interface LifeAnniversary {
  id: string;
  /** MM-DD (tanpa tahun). */
  date: string;
  title: string;
  description?: string;
  /** Bareng siapa — mempengaruhi cara mengenangnya. */
  withUser?: boolean;
}

/** Peristiwa besar di garis waktu hidup persona. */
export interface LifeMilestone {
  id: string;
  title: string;
  /** ISO YYYY-MM-DD. */
  date: string;
  kind: 'deadline' | 'target' | 'anniversary';
  description?: string;
}

// ================= DRAMA ENGINE — peristiwa kehidupan (Phase 3) =================

export type LifeEventCategory =
  | 'kerja'
  | 'les'
  | 'sosial'
  | 'keluarga'
  | 'kesehatan'
  | 'hubungan'
  | 'milestone'
  | 'lainnya';

export type LifeEventIntensity = 'mild' | 'medium' | 'major';

export type LifeEventStatus = 'pending' | 'active' | 'resolved' | 'expired';

export type LifeEventResolutionKind =
  | 'cerita_sama_user'
  | 'sendiri'
  | 'berlalu'
  | 'manual';

export interface LifeEvent {
  _id?: string;
  userId: string;
  title: string;
  description?: string;
  category: LifeEventCategory;
  intensity: LifeEventIntensity;
  /** Mulai kapan peristiwa ini "hidup" di benaknya. */
  triggerAt: Date;
  /** Kalau tidak pernah dibahas, berlalu diam-diam. */
  expiresAt?: Date;
  status: LifeEventStatus;
  /** Peristiwa sudah sempat dibahas (proaktif menyebutnya). */
  discussedAt?: Date;
  resolution?: {
    outcome: string;
    kind: LifeEventResolutionKind;
    moodEffect?: { valence?: number; energy?: number };
    resolvedAt: Date;
  };
  source: 'generator' | 'agent' | 'milestone' | 'friend' | 'arc' | 'seasonal' | 'chapter' | 'manual' | 'drift';
  /** Peristiwa tentang SIAPA: hidup Nisa sendiri (default) atau kehidupan
   *  USER yang dia ikuti (interview, tes, rencana) — dua arah cerita. */
  subject?: 'nisa' | 'user';
  /** Kunci idempotensi (mis. les-test-8, bila-birthday-2027). */
  dedupKey?: string;
  relatedAgendaId?: string;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

export type AgendaCategory =
  | 'les'
  | 'konser'
  | 'liburan'
  | 'lembur'
  | 'pulang_kampung'
  | 'cuti'
  | 'sosial'
  | 'kerja'
  | 'lainnya';

export type AgendaSource = 'self' | 'user' | 'agent' | 'topic-search';

export interface RecurringAgendaSpec {
  frequency: 'weekly';
  /** 0=Minggu..6=Sabtu */
  byDay: number[];
  /** YYYY-MM-DD — batas akhir keberulangan (mis. les 3 bulan). */
  until?: string;
}

/** Agenda masa depan milik NISA sendiri (bukan milik user).
 *  Bisa one-off (konser, lembur, liburan) atau berulang (les tiap rabu
 *  selama 3 bulan). Event fixed WAJIB dihormati generator jadwal harian. */
/** Antrean balasan saat Nisa sedang TIDAK tersedia (agenda penting /
 *  agenda santai / tidur). Dikuras scheduler begitu dia "senggang". */
export interface PendingReply {
  _id?: string;
  userId: string;
  /** Kenapa dibuatkan antrean (status ketersediaan saat itu). */
  reason: AvailabilityStatus;
  /** Judul aktivitas yang menyibukkan (jika agenda). */
  activityTitle?: string;
  /** Antrean tercipta SETELAH pamit "udah dulu ya, nanti kubalas" —
   *  balasan jatuh tempo saat aktivitas selesai, bukan random 10-30 mnt. */
  afterFarewell?: boolean;
  /** Pesan-pesan user yang menumpuk selama dia sibuk — dibalas
   *  sekaligus (digabung) saat antrean diproses. */
  texts: string[];
  queuedAt: Date;
  lastMessageAt: Date;
  dueAt: Date;
  status: 'queued' | 'processing' | 'done' | 'cancelled';
  firedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type AvailabilityStatus = 'free' | 'busy_soft' | 'busy_hard' | 'asleep';

export interface AvailabilityInfo {
  status: AvailabilityStatus;
  /** Aktivitas yang sedang berlangsung (untuk busy_soft/busy_hard). */
  activity?: {
    id: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    flexible: boolean;
  };
  /** Kapan dia "senggang" lagi (perkiraan). */
  freeAt?: Date;
  reason: string;
}

export interface AgendaEvent {
  _id?: string;
  userId: string;
  title: string;
  category: AgendaCategory;
  description?: string;
  /** Mulai/berakhir (untuk recurring: contoh kemunculan pertama). */
  startAt: Date;
  endAt: Date;
  /** Berulang — generator jadwal harian harus memunculkannya tiap occurrence. */
  recurrence?: RecurringAgendaSpec;
  /** true = penting, jadwal harian TIDAK boleh menimpa/menggeser. */
  fixed: boolean;
  /** true = belum pasti (menunggu tanggal tiket dsb) — jangan dipaksa ke jadwal,
   *  tapi tetap diketahui Nisa & bisa dibahas. */
  tentative?: boolean;
  source: AgendaSource;
  status: 'planned' | 'done' | 'cancelled';
  createdAt: Date;
  updatedAt: Date;
}

/** Keadaan diri Nisa (self-state) — kuota & progres hidupnya. */
export interface SelfState {
  _id?: string;
  userId: string;
  cutiDaysLeft: number;
  cutiTotal: number;
  cutiYear: number;
  notes?: Record<string, string>;
  updatedAt: Date;
}

/** Topik segar hasil pencarian latar (chat material untuk Nisa). */
export interface TopicEntry {
  _id?: string;
  userId: string;
  interest: string;
  title: string;
  snippet: string;
  url?: string;
  usedInChatAt?: Date;
  agendaEventId?: string;
  createdAt: Date;
}

export interface Activity {
  id: string;
  title: string;
  description?: string;
  startAt: Date;
  endAt: Date;
  status: ActivityStatus;
  note?: string;
  /** true = agenda bisa digeser/dilewat (kumpul santai, olahraga ringan);
   *  false = penting & sulit dilewat (meeting kerja, ujian les). Dipakai
   *  untuk menjawab "kamu kosong nggak malam ini?" secara realistis. */
  flexible?: boolean;
  /** Seberapa bisa dia nge-chat SELAMA aktivitas (menentukan gaya membalas):
   * - 'free' = lenggang — balas cepat & santai (makan, sampai tujuan & rehat, rebahan)
   * - 'soft' = sibuk ringan — balas TELAT beberapa menit, sambil bilang lagi apa
   *   (commute, kerja fokus, bersih-bersih, mandi, gym, latihan)
   * - 'hard' = fokus penuh — tidak membalas sampai selesai + pamit penutup
   *   (meeting, les, konser, deadline, janji penting)
   * Aktivitas lama tanpa field ini diklasifikasi ulang dari flexible/judul. */
  attention?: 'free' | 'soft' | 'hard';
  notifiedStart?: boolean;
  notifiedEnd?: boolean;
}

export interface DailySchedule {
  _id?: string;
  userId: string;
  date: string; // YYYY-MM-DD in user timezone
  activities: Activity[];
  generatedAt: Date;
  summary?: string;
  moodLabel?: MoodLabel;
  /** Indikator quality time — menit per level perhatian (jam 06:00–23:00).
   *  freeMin = waktu dia BENAR-BENAR ada untuk user (lenggang). */
  attentionStat?: {
    freeMin: number;
    softMin: number;
    hardMin: number;
    longestSoftRun: number;
    dayKind: 'workday' | 'weekend' | 'holiday' | 'cuti';
    verdict: 'seimbang' | 'terlalu padat' | 'lega (ok)';
  };
}

export type MoodLabel =
  | 'ceria'
  | 'romantis'
  | 'tenang'
  | 'netral'
  | 'fokus'
  | 'lelah'
  | 'cemas'
  | 'sedih'
  | 'kesal'
  | 'semangat';

export type MoodSource = 'generated' | 'drift' | 'manual' | 'activity' | 'conversation' | 'schedule' | 'life';

export interface MoodSnapshot {
  label: MoodLabel;
  valence: number; // -1 .. 1
  energy: number; // 0 .. 1
  color: string; // hex
  emoji: string;
  note: string;
  speechHint: string;
}

export interface MoodHistoryEntry {
  at: Date;
  label: MoodLabel;
  valence: number;
  energy: number;
  color: string;
  emoji: string;
  note: string;
  source: MoodSource;
}

export interface DailyMood {
  _id?: string;
  userId: string;
  date: string; // YYYY-MM-DD
  current: MoodSnapshot;
  history: MoodHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ProactiveMessage {
  _id?: string;
  userId: string;
  type: ProactiveType;
  dueAt: Date;
  payload: {
    textHint?: string;
    activityId?: string;
    activityTitle?: string;
    /** Waktu mulai aktivitas terkait (untuk guard pamit basi — kabar
     *  "aku mau mulai" yang terkirim lama SETELAH mulai lebih buruk
     *  daripada diam). */
    activityStart?: string | Date;
    /** Kunci topik untuk dedup antar sumber trigger (schedule vs permintaan
     *  user), mis. "commute_leave" — cegah follow-up chat dobel. */
    topicKey?: string;
    /** Topik spesifik dari permintaan user (untuk compose kontekstual). */
    topic?: string;
  };
  status: ProactiveStatus;
  createdAt: Date;
  sentAt?: Date;
  error?: string;
}

export interface ConversationState {
  userId: string;
  /** Calendar day (YYYY-MM-DD in app timezone) this transcript belongs to. */
  conversationDate?: string;
  messages: Array<{
    role: 'system' | 'user' | 'assistant' | 'tool';
    /** Text history preferred; multimodal parts allowed for vision turns. */
    content: string | Array<Record<string, unknown>>;
    tool_call_id?: string;
    tool_calls?: unknown[];
    name?: string;
  }>;
  /** Rolling/soft summary within the same day if transcript got long. */
  summary?: string;
  /**
   * REKAP BERJALAN hari ini — catatan fakta padat DUA ARAH (peristiwa user
   * & Nisa: kegiatan, pergerakan, mood kuat, janji, topik terbuka) yang
   * terus digabung tiap giliran. Ini konteks UTAMA yang dibawa agent
   * (pengganti mem-bawa seluruh riwayat bubble); bubble mentah tetap
   * disimpan untuk retrospektif memori jangka panjang.
   */
  recap?: string;
  /** Terakhir kali rekap diperbarui. */
  recapUpdatedAt?: Date;
  /** After nightly sleep: short carry-over from previous day (not full chat). */
  previousDaySummary?: string;
  lastConsolidatedDate?: string;
  updatedAt: Date;
}

export interface ToolDefinitionOpenAI {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, unknown>;
      required?: string[];
    };
  };
}
