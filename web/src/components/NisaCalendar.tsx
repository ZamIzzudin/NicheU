'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import {
  BookOpen,
  Music,
  Sun,
  Briefcase,
  TrainFront,
  Palmtree,
  Coffee,
  Laptop,
  Pin,
  Drama,
  Activity,
  Users,
  Moon,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

interface CalActivity {
  id: string;
  title: string;
  description?: string;
  startAt: string;
  endAt: string;
  status: string;
  note?: string;
  flexible?: boolean;
}
interface CalSchedule {
  date: string;
  activities: CalActivity[];
  summary?: string;
  moodLabel?: string;
}
interface CalMood {
  date: string;
  label: string;
  emoji: string;
  color: string;
  note: string;
}
interface CalOccurrence {
  eventId: string;
  title: string;
  category: string;
  description?: string;
  date: string;
  startAt: string;
  endAt: string;
  fixed: boolean;
  tentative: boolean;
  recurring: boolean;
}
interface SelfState {
  cutiDaysLeft: number;
  cutiTotal: number;
}
interface ArcMilestone {
  id: string;
  title: string;
  date: string;
  kind: 'deadline' | 'target' | 'anniversary';
  description?: string;
  daysLeft: number;
}
interface ArcEvent {
  _id: string;
  title: string;
  description?: string;
  category: string;
  intensity: string;
  status: string;
}
interface ArcData {
  les: { sessionsDone: number; totalSessions: number; nextBeat: string | null };
  milestones: ArcMilestone[];
  activeEvents: ArcEvent[];
}

interface StatsData {
  proactiveToday: number;
  proactiveWeek: number;
  byType: Record<string, number>;
  lifeWeekCreated: number;
  lifeDiscussed: number;
  lifeBerlalu: number;
  lifeActive: number;
  memories: number;
  moodTrend: Array<{ date: string; label?: string; valence?: number; emoji?: string }>;
  friends?: Array<{
    name: string;
    nickname?: string;
    relationship?: string;
    background?: string;
    origin?: string;
    generated?: boolean;
    birthday?: string;
  }>;
}

interface AvailabilityData {
  status: 'free' | 'busy_soft' | 'busy_hard' | 'asleep';
  reason: string;
  activity?: { title: string; endsAt: string; flexible: boolean };
  freeAt?: string;
  queued: { count: number; dueAt?: string } | null;
}

const STATUS_STYLE: Record<string, string> = {
  planned: 'bg-sage-pale text-sage-deep',
  ongoing: 'bg-coral-pale text-coral',
  done: 'bg-mustard-pale text-mustard-ink',
  skipped: 'bg-cream-deep text-ink-soft',
};

const CATEGORY_META: Record<string, { label: string; icon: typeof BookOpen }> = {
  les: { label: 'Les', icon: BookOpen },
  konser: { label: 'Konser', icon: Music },
  liburan: { label: 'Liburan', icon: Sun },
  lembur: { label: 'Lembur', icon: Briefcase },
  pulang_kampung: { label: 'Pulang kampung', icon: TrainFront },
  cuti: { label: 'Cuti', icon: Palmtree },
  sosial: { label: 'Sosial', icon: Coffee },
  kerja: { label: 'Kerja', icon: Laptop },
  lainnya: { label: 'Lainnya', icon: Pin },
};

function CatIcon({ category, size = 13 }: { category?: string; size?: number }) {
  const I = (CATEGORY_META[category || ''] || CATEGORY_META.lainnya).icon;
  return <I size={size} strokeWidth={2} className="mr-1 inline shrink-0 align-[-2px]" />;
}

const DAY_NAMES = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
const MONTH_NAMES = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

function hhmm(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function NisaCalendar() {
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  const [schedules, setSchedules] = useState<CalSchedule[]>([]);
  const [moods, setMoods] = useState<CalMood[]>([]);
  const [occurrences, setOccurrences] = useState<CalOccurrence[]>([]);
  const [selected, setSelected] = useState<string>(todayISO());
  const [loading, setLoading] = useState(true);

  // Agenda sidebar
  const [selfState, setSelfState] = useState<SelfState | null>(null);
  const [upcoming, setUpcoming] = useState<CalOccurrence[]>([]);
  const [arc, setArc] = useState<ArcData | null>(null);
  const [avail, setAvail] = useState<AvailabilityData | null>(null);
  const [stats, setStats] = useState<StatsData | null>(null);
  const [form, setForm] = useState({
    title: '',
    category: 'sosial',
    date: '',
    start_time: '19:30',
    duration: '2 jam',
    repeat: '',
    fixed: true,
    tentative: false,
    note: '',
  });
  const [saving, setSaving] = useState(false);
  const [formMsg, setFormMsg] = useState('');

  const load = useCallback(async (m: string) => {
    setLoading(true);
    try {
      const res = await axios.get('/api/schedule/calendar', { params: { month: m } });
      setSchedules(res.data.schedules || []);
      setMoods(res.data.moods || []);
      setOccurrences(res.data.occurrences || []);
      setSelfState(res.data.selfState || null);
    } catch (e: any) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadAgenda = useCallback(async () => {
    try {
      const res = await axios.get('/api/agenda');
      setUpcoming(res.data.upcoming || []);
      setSelfState(res.data.selfState || null);
      const arcRes = await axios.get('/api/life/arc');
      setArc(arcRes.data || null);
      const avRes = await axios.get('/api/availability').catch(() => null);
      if (avRes) setAvail(avRes.data || null);
      const stRes = await axios.get('/api/stats').catch(() => null);
      if (stRes) setStats(stRes.data || null);
    } catch (e: any) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    load(month);
  }, [month, load]);

  useEffect(() => {
    loadAgenda();
  }, [loadAgenda]);

  const byDate = useMemo(() => {
    const map = new Map<string, CalSchedule>();
    for (const s of schedules) map.set(s.date, s);
    return map;
  }, [schedules]);

  const moodByDate = useMemo(() => {
    const map = new Map<string, CalMood>();
    for (const m of moods) map.set(m.date, m);
    return map;
  }, [moods]);

  const occByDate = useMemo(() => {
    const map = new Map<string, CalOccurrence[]>();
    for (const o of occurrences) {
      const arr = map.get(o.date) || [];
      arr.push(o);
      map.set(o.date, arr);
    }
    return map;
  }, [occurrences]);

  // Grid hari bulan tsb
  const cells = useMemo(() => {
    const [y, m] = month.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const daysInMonth = new Date(y, m, 0).getDate();
    const lead = first.getDay();
    const out: Array<{ date: string | null }> = [];
    for (let i = 0; i < lead; i++) out.push({ date: null });
    for (let d = 1; d <= daysInMonth; d++) {
      out.push({ date: `${month}-${String(d).padStart(2, '0')}` });
    }
    return out;
  }, [month]);

  const selSchedule = byDate.get(selected) || null;
  const selMood = moodByDate.get(selected) || null;
  const selOcc = occByDate.get(selected) || [];

  const shiftMonth = (delta: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  };

  const addAgenda = async () => {
    if (!form.title.trim() || !form.date.trim()) {
      setFormMsg('Judul & tanggal wajib diisi.');
      return;
    }
    setSaving(true);
    setFormMsg('');
    try {
      await axios.post('/api/agenda', form);
      setFormMsg('✓ Agenda tersimpan — jadwal harian akan menghormatinya.');
      setForm({ ...form, title: '', date: '', repeat: '', note: '' });
      load(month);
      loadAgenda();
    } catch (e: any) {
      setFormMsg(e?.response?.data?.error || 'Gagal menyimpan agenda');
    } finally {
      setSaving(false);
    }
  };

  const resolveLifeEvent = async (id: string, title: string) => {
    if (!confirm(`Tandai "${title}" selesai? (mood Nisa akan terpengaruh)`)) return;
    try {
      await axios.post(`/api/life/events/${id}/resolve`, { outcome: 'Selesai — berjalan baik.' });
      load(month);
      loadAgenda();
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Gagal resolve');
    }
  };

  const cancelAgenda = async (eventId: string, title: string) => {
    if (!confirm(`Batalkan agenda "${title}"?`)) return;
    try {
      await axios.delete(`/api/agenda/${eventId}`);
      load(month);
      loadAgenda();
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Gagal membatalkan');
    }
  };

  const [y, m] = month.split('-').map(Number);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* ============ KALENDER ============ */}
        <div className="lg:col-span-2">
          <div className="card p-6">
            <div className="mb-4 flex items-center justify-between">
              <button onClick={() => shiftMonth(-1)} className="btn btn-secondary !px-3 !py-1.5 text-sm">
                ‹
              </button>
              <h2 className="font-display text-2xl font-bold text-brown">
                {MONTH_NAMES[m - 1]} {y}
              </h2>
              <button onClick={() => shiftMonth(1)} className="btn btn-secondary !px-3 !py-1.5 text-sm">
                ›
              </button>
            </div>

            <div className="mb-2 grid grid-cols-7 gap-1.5 text-center text-[11px] uppercase tracking-widest text-ink-soft">
              {DAY_NAMES.map((d) => (
                <div key={d}>{d}</div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {cells.map((c, i) => {
                if (!c.date) return <div key={`blank-${i}`} />;
                const sched = byDate.get(c.date);
                const mood = moodByDate.get(c.date);
                const occs = occByDate.get(c.date) || [];
                const isToday = c.date === todayISO();
                const isSel = c.date === selected;
                const hasData = Boolean(sched || occs.length);
                return (
                  <button
                    key={c.date}
                    onClick={() => c.date && setSelected(c.date)}
                    className={`min-h-[84px] rounded-lg border p-1.5 text-left transition ${
                      isSel
                        ? 'border-coral bg-coral-pale/50'
                        : hasData
                          ? 'border-ink/10 bg-cream/70 hover:border-sage'
                          : 'border-ink/5 bg-paper/40 hover:border-ink/20'
                    } ${isToday ? 'ring-2 ring-mustard' : ''}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-xs font-bold ${isToday ? 'text-mustard-ink' : 'text-brown'}`}>
                        {Number(c.date.slice(-2))}
                      </span>
                      {mood ? <span className="text-sm">{mood.emoji}</span> : null}
                    </div>
                    <div className="mt-1 space-y-0.5">
                      {occs.slice(0, 2).map((o, oi) => (
                        <div
                          key={oi}
                          className={`truncate rounded px-1 text-[10px] font-semibold ${
                            o.tentative
                              ? 'bg-cream-deep text-ink-soft'
                              : 'bg-lavender-pale text-lavender-ink'
                          }`}
                          title={`${o.title}${o.tentative ? ' (belum pasti)' : ''}`}
                        >
                          <CatIcon category={o.category} />{o.title}
                        </div>
                      ))}
                      {sched
                        ? sched.activities.slice(0, occs.length > 0 ? 1 : 3).map((a) => (
                            <div
                              key={a.id}
                              className={`truncate rounded px-1 text-[10px] ${
                                a.status === 'done' ? 'text-ink-soft/60 line-through' : 'text-ink-soft'
                              }`}
                            >
                              {hhmm(a.startAt)} {a.title}
                            </div>
                          ))
                        : null}
                      {sched && sched.activities.length > (occs.length > 0 ? 1 : 3) ? (
                        <div className="px-1 text-[10px] text-ink-soft/60">
                          +{sched.activities.length - (occs.length > 0 ? 1 : 3)} lagi
                        </div>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>

            {loading ? <div className="mt-3 text-xs text-ink-soft">Memuat…</div> : null}

            <div className="mt-3 flex flex-wrap gap-2 text-[10px] text-ink-soft">
              <span className="pill-tag bg-lavender-pale text-lavender-ink">agenda terkunci</span>
              <span className="pill-tag bg-cream-deep">belum pasti</span>
              <span className="pill-tag bg-mustard-pale text-mustard-ink">cincin = hari ini</span>
              <span>emoji = mood hari itu</span>
            </div>
          </div>
        </div>

        {/* ============ SIDEBAR AGENDA ============ */}
        <div className="space-y-6">
          <div className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-brown">Kehidupan Nisa</h3>
              {selfState ? (
                <span className="pill-tag bg-sage-pale text-sage-deep" title="Kuota cuti kerja tahun ini">
                  cuti {selfState.cutiDaysLeft}/{selfState.cutiTotal}
                </span>
              ) : null}
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {upcoming.length === 0 ? (
                <div className="text-sm text-ink-soft">Belum ada agenda mendatang.</div>
              ) : (
                upcoming.slice(0, 20).map((o, i) => (
                  <div key={i} className="rounded-md bg-cream px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="mr-1 inline-flex shrink-0"><CatIcon category={o.category} size={14} /></span>
                        <span className="text-sm font-semibold text-brown">{o.title}</span>
                        {o.recurring ? (
                          <span className="ml-1 pill-tag bg-lavender-pale text-lavender-ink">rutin</span>
                        ) : null}
                        {o.tentative ? (
                          <span className="ml-1 pill-tag bg-cream-deep text-ink-soft">belum pasti</span>
                        ) : null}
                        <div className="text-xs text-ink-soft">
                          {new Date(o.startAt).toLocaleDateString('id-ID', {
                            weekday: 'short',
                            day: 'numeric',
                            month: 'short',
                          })}{' '}
                          • {hhmm(o.startAt)}–{hhmm(o.endAt)}
                        </div>
                      </div>
                      <button
                        onClick={() => cancelAgenda(o.eventId, o.title)}
                        className="ml-1 shrink-0 text-xs text-ink-soft/60 hover:text-coral"
                        title="Batalkan agenda"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-brown"><Drama size={18} /> Peristiwa &amp; Arc</h3>
            {avail ? (
              <div
                className={`mb-3 flex items-center gap-2 rounded-md px-3 py-2 text-xs font-medium ${
                  avail.status === "busy_hard"
                    ? "bg-coral-pale text-coral"
                    : avail.status === "busy_soft"
                      ? "bg-mustard-pale text-mustard-ink"
                      : avail.status === "asleep"
                        ? "bg-cream-deep text-ink-soft"
                        : "bg-sage-pale text-sage-deep"
                }`}
                title={avail.reason}
              >
                <span>
                  {avail.status === "asleep" ? <Moon size={13} /> : (
                  <span className={`h-2 w-2 rounded-full ${avail.status === "busy_hard" ? "bg-coral" : avail.status === "busy_soft" ? "bg-mustard" : "bg-sage-deep"}`} />
                )}
                </span>
                <span className="flex-1">
                  {avail.status === "free"
                    ? "Nisa bebas — balasannya cepat"
                    : avail.status === "asleep"
                      ? "Nisa tidur — pesan dibalas saat bangun"
                      : avail.status === "busy_hard"
                        ? `Tidak membalas: ${avail.activity?.title || "agenda penting"}${avail.freeAt ? " — s/d ${hhmm(avail.freeAt)}" : ""}`
                        : `Lambat bales: ${avail.activity?.title || "sedang sibuk santai"}`}
                </span>
                {avail.queued && avail.queued.count > 0 ? (
                  <span
                    className="pill-tag bg-white/60"
                    title={`Pesan menunggu di antrean${avail.queued.dueAt ? " — dibalas ~${hhmm(avail.queued.dueAt)}" : ""}`}
                  >
                    {avail.queued.count} menunggu
                  </span>
                ) : null}
              </div>
            ) : null}



            {arc?.milestones?.length ? (
              <div className="mb-4 space-y-1.5">
                {arc.milestones.map((m) => (
                  <div
                    key={m.id}
                    className={`flex items-center justify-between gap-2 rounded-md px-3 py-2 text-xs ${
                      m.daysLeft <= 90
                        ? 'bg-coral-pale text-coral'
                        : m.kind === 'deadline'
                          ? 'bg-mustard-pale text-mustard-ink'
                          : 'bg-sage-pale text-sage-deep'
                    }`}
                    title={m.description}
                  >
                    <span className="font-semibold">{m.kind === 'deadline' ? '⏳' : '🎯'} {m.title}</span>
                    <span className="whitespace-nowrap font-bold">
                      {m.daysLeft > 0 ? `${m.daysLeft} hari` : 'tiba!'}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            {arc?.les ? (
              <div className="mb-4">
                <div className="mb-1 flex items-center justify-between text-xs">
                  <span className="font-semibold text-brown">Les Inggris</span>
                  <span className="text-ink-soft">
                    {arc.les.sessionsDone}/{arc.les.totalSessions} sesi
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-cream-deep">
                  <div
                    className="h-full rounded-full bg-lavender transition-all"
                    style={{
                      width: `${Math.min(100, (arc.les.sessionsDone / arc.les.totalSessions) * 100)}%`,
                    }}
                  />
                </div>
                {arc.les.nextBeat ? (
                  <div className="mt-1 text-[11px] text-ink-soft">beat berikutnya: {arc.les.nextBeat}</div>
                ) : null}
              </div>
            ) : null}

            <div className="mb-1 text-xs uppercase tracking-widest text-ink-soft">Lagi ia alami</div>
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {!arc?.activeEvents?.length ? (
                <div className="text-sm text-ink-soft">Tenang — tidak ada yang mengganjal.</div>
              ) : (
                arc.activeEvents.map((ev) => (
                  <div key={ev._id} className="rounded-md bg-cream px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span
                          className={`mr-1.5 pill-tag ${
                            ev.intensity === 'major'
                              ? 'bg-coral-pale text-coral'
                              : ev.intensity === 'medium'
                                ? 'bg-mustard-pale text-mustard-ink'
                                : 'bg-sage-pale text-sage-deep'
                          }`}
                        >
                          {ev.intensity}
                        </span>
                        <span className="text-sm font-semibold text-brown">{ev.title}</span>
                        {ev.status === 'active' ? (
                          <span className="ml-1 pill-tag bg-lavender-pale text-lavender-ink">diceritakan</span>
                        ) : null}
                        {ev.description ? (
                          <div className="mt-0.5 text-xs text-ink-soft">{ev.description}</div>
                        ) : null}
                      </div>
                      <button
                        onClick={() => resolveLifeEvent(ev._id, ev.title)}
                        className="ml-1 shrink-0 text-xs text-ink-soft/60 hover:text-sage-deep"
                        title="Tandai selesai"
                      >
                        ✓
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="card p-5">
            <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-brown"><Activity size={18} /> Denyut Nisa (7 hari)</h3>
            {stats ? (
              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-md bg-cream px-3 py-2">
                    <div className="text-ink-soft">Pesan proaktif</div>
                    <div className="text-lg font-bold text-brown">{stats.proactiveWeek}</div>
                    <div className="text-ink-soft">{stats.proactiveToday} hari ini</div>
                  </div>
                  <div className="rounded-md bg-cream px-3 py-2">
                    <div className="text-ink-soft">Peristiwa hidup</div>
                    <div className="text-lg font-bold text-brown">{stats.lifeWeekCreated}</div>
                    <div className="text-ink-soft">
                      {stats.lifeDiscussed} dibahas · {stats.lifeBerlalu} berlalu
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(stats.byType).slice(0, 6).map(([ty, n]) => (
                    <span key={ty} className="pill-tag bg-cream-deep text-ink-soft">
                      {ty.replace(/_/g, ' ')} ×{n}
                    </span>
                  ))}
                </div>
                {stats.moodTrend?.length ? (
                  <div className="flex items-center gap-1 overflow-x-auto pb-1">
                    {stats.moodTrend.map((m) => (
                      <span
                        key={m.date}
                        title={`${m.date} — ${m.label || '?'}`}
                        className="whitespace-nowrap rounded px-1 text-base"
                      >
                        {m.emoji || '😐'}
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="text-ink-soft">
                  {stats.memories} memori jangka panjang · {stats.lifeActive} peristiwa hidup
                </div>
                {stats.friends?.length ? (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center gap-1.5 text-ink-soft"><Users size={13} /> Kehidupan temannya juga berjalan:</div>
                    {stats.friends.map((f) => (
                      <div
                        key={f.name}
                        className="rounded-md bg-cream px-3 py-1.5 leading-snug"
                        title={f.birthday ? `Ultah: ${f.birthday}` : undefined}
                      >
                        <span className="font-semibold text-brown">{f.nickname || f.name}</span>
                        {f.relationship ? (
                          <span className="ml-1 text-[10px] text-ink-soft">{f.relationship}</span>
                        ) : null}
                        {f.generated ? <span className="ml-1 text-[10px] text-sage-deep">baru</span> : null}
                        {f.background ? (
                          <div className="text-ink-soft">{f.background}</div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="text-sm text-ink-soft">Memuat denyut…</div>
            )}
          </div>

          <div className="card p-5">
            <h3 className="mb-3 font-display text-lg font-bold text-brown">Tambah agenda</h3>
            <div className="space-y-2.5">
              <input
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Judul, mis. Konser Pamungkas"
                className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={form.date}
                  onChange={(e) => setForm({ ...form, date: e.target.value })}
                  placeholder="Tanggal: 2026-01-24 / sabtu depan"
                  className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
                />
                <input
                  value={form.start_time}
                  onChange={(e) => setForm({ ...form, start_time: e.target.value })}
                  placeholder="19:30"
                  className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
                >
                  {Object.entries(CATEGORY_META).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <input
                  value={form.duration}
                  onChange={(e) => setForm({ ...form, duration: e.target.value })}
                  placeholder="Durasi: 2 jam / 90 menit"
                  className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
                />
              </div>
              <input
                value={form.repeat}
                onChange={(e) => setForm({ ...form, repeat: e.target.value })}
                placeholder="Berulang (ops): tiap rabu selama 3 bulan"
                className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
              />
              <input
                value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
                placeholder="Catatan (ops): bareng Bila & Tika"
                className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none"
              />
              <div className="flex flex-wrap gap-3 text-xs text-ink-soft">
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.fixed}
                    onChange={(e) => setForm({ ...form, fixed: e.target.checked })}
                  />
                  Terkunci (tak bisa digeser — selama agenda ini Nisa TIDAK membalas chat)
                </label>
                <label className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={form.tentative}
                    onChange={(e) => setForm({ ...form, tentative: e.target.checked })}
                  />
                  Belum pasti
                </label>
              </div>
              <div className="text-[11px] leading-relaxed text-ink-soft">
                Agenda terkunci → pesanmu diantrekan &amp; dibalas setelah selesai ("baru kelar les...").
                Agenda fleksibel (bisa digeser) → dibalas 10–30 menit kemudian.
              </div>
              <button
                onClick={addAgenda}
                disabled={saving}
                className="btn btn-primary w-full !py-2 text-sm disabled:opacity-50"
              >
                {saving ? 'Menyimpan…' : 'Simpan agenda'}
              </button>
              {formMsg ? <div className="text-xs text-ink-soft">{formMsg}</div> : null}
            </div>
          </div>
        </div>
      </div>

      {/* ============ DETAIL HARI TERPILIH ============ */}
      <div className="card p-6">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-2xl font-bold text-brown">
            {new Date(`${selected}T12:00:00`).toLocaleDateString('id-ID', {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
            })}
          </h2>
          {selMood ? (
            <span className="pill-tag bg-cream-deep" title={selMood.note}>
              {selMood.emoji} {selMood.label}
            </span>
          ) : null}
        </div>

        {!selSchedule && selOcc.length === 0 ? (
          <p className="text-ink-soft">
            Belum ada jadwal ter-generate untuk tanggal ini (jadwal dibuat H-1 menjelang malam /
            pagi harinya).
          </p>
        ) : (
          <>
            {selSchedule?.summary ? (
              <p className="mb-4 text-ink-soft">{selSchedule.summary}</p>
            ) : null}
            <div className="space-y-2.5">
              {selOcc.map((o, i) => (
                <div
                  key={`occ-${i}`}
                  className="flex items-start justify-between gap-3 rounded-md border border-lavender/30 bg-lavender-pale px-4 py-3"
                >
                  <div>
                    <div className="font-semibold text-[#5b21b6]">
                      <CatIcon category={o.category} />{o.title}
                      {o.recurring ? (
                        <span className="ml-2 pill-tag bg-lavender-pale text-lavender-ink">rutin</span>
                      ) : null}
                    </div>
                    {o.description ? (
                      <div className="text-sm text-ink-soft">{o.description}</div>
                    ) : null}
                  </div>
                  <span className="text-xs whitespace-nowrap text-ink-soft">
                    {hhmm(o.startAt)} - {hhmm(o.endAt)}
                  </span>
                </div>
              ))}
              {selSchedule?.activities.map((a) => (
                <div
                  key={a.id}
                  className="flex items-start justify-between gap-3 rounded-md bg-cream px-4 py-3"
                >
                  <div>
                    <div className="font-semibold text-brown">{a.title}</div>
                    {a.description ? (
                      <div className="text-sm text-ink-soft">{a.description}</div>
                    ) : null}
                    {a.flexible === false ? (
                      <span className="mt-1 inline-block pill-tag bg-mustard-pale text-mustard-ink">
                        penting
                      </span>
                    ) : a.flexible ? (
                      <span className="mt-1 inline-block pill-tag bg-sage-pale text-sage-deep">
                        fleksibel
                      </span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <span className="text-xs whitespace-nowrap text-ink-soft">
                      {hhmm(a.startAt)} - {hhmm(a.endAt)}
                    </span>
                    <span className={`pill-tag ${STATUS_STYLE[a.status] || 'bg-cream-deep text-ink-soft'}`}>
                      {a.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
