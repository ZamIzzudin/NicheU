'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import {
  Activity,
  Moon,
  Users,
  Drama,
  CheckCircle2,
} from 'lucide-react';

interface AvailabilityData {
  status: 'free' | 'busy_soft' | 'busy_hard' | 'asleep';
  reason: string;
  activity?: { title: string; endsAt: string; flexible: boolean };
  freeAt?: string;
  queued: { count: number; dueAt?: string } | null;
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

function hhmm(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function DenyutPanel() {
  const [avail, setAvail] = useState<AvailabilityData | null>(null);
  const [arc, setArc] = useState<ArcData | null>(null);
  const [stats, setStats] = useState<StatsData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [avRes, arcRes, stRes] = await Promise.all([
        axios.get('/api/availability').catch(() => null),
        axios.get('/api/life/arc').catch(() => null),
        axios.get('/api/stats').catch(() => null),
      ]);
      if (avRes) setAvail(avRes.data || null);
      if (arcRes) setArc(arcRes.data || null);
      if (stRes) setStats(stRes.data || null);
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load]);

  const resolveLifeEvent = async (id: string, title: string) => {
    if (!confirm(`Tandai "${title}" selesai? (mood Nisa akan terpengaruh)`)) return;
    try {
      await axios.post(`/api/life/events/${id}/resolve`, { outcome: 'Selesai — berjalan baik.' });
      load();
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Gagal resolve');
    }
  };

  if (loading && !stats) return <div className="card p-6 text-sm text-ink-soft">Memuat denyut…</div>;

  const availTone =
    avail?.status === 'busy_hard'
      ? 'bg-coral-pale text-coral'
      : avail?.status === 'busy_soft'
        ? 'bg-mustard-pale text-mustard-ink'
        : avail?.status === 'asleep'
          ? 'bg-cream-deep text-ink-soft'
          : 'bg-sage-pale text-sage-deep';

  return (
    <div className="space-y-6">
      {/* ===== STATUS KETERSEDIAAN SEKARANG ===== */}
      {avail ? (
        <div className={`card flex flex-wrap items-center gap-3 p-5 ${availTone}`} title={avail.reason}>
          {avail.status === 'asleep' ? <Moon size={20} /> : (
            <span
              className={`h-3 w-3 shrink-0 rounded-full ${
                avail.status === 'busy_hard' ? 'bg-coral' : avail.status === 'busy_soft' ? 'bg-mustard' : 'bg-sage-deep'
              }`}
            />
          )}
          <span className="flex-1 text-sm font-semibold">
            {avail.status === 'free'
              ? 'Nisa bebas — balasannya cepat'
              : avail.status === 'asleep'
                ? 'Nisa tidur — pesan dibalas saat bangun'
                : avail.status === 'busy_hard'
                  ? `Tidak membalas: ${avail.activity?.title || 'agenda penting'}${avail.freeAt ? ` — s/d ${hhmm(avail.freeAt)}` : ''}`
                  : `Lambat bales: ${avail.activity?.title || 'sedang sibuk santai'}`}
          </span>
          {avail.queued && avail.queued.count > 0 ? (
            <span
              className="pill-tag bg-white/60"
              title={`Pesan menunggu di antrean${avail.queued.dueAt ? ` — dibalas ~${hhmm(avail.queued.dueAt)}` : ''}`}
            >
              {avail.queued.count} menunggu
            </span>
          ) : null}
        </div>
      ) : null}

      {/* ===== DENYUT: ANGKA MINGGUAN ===== */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="card p-5">
          <div className="text-[11px] uppercase tracking-widest text-ink-soft">Pesan proaktif</div>
          <div className="mt-1 font-display text-3xl font-extrabold text-brown">
            {stats?.proactiveWeek ?? '–'}
          </div>
          <div className="mt-0.5 text-xs text-ink-soft">{stats?.proactiveToday ?? 0} hari ini</div>
        </div>
        <div className="card p-5">
          <div className="text-[11px] uppercase tracking-widest text-ink-soft">Peristiwa hidup</div>
          <div className="mt-1 font-display text-3xl font-extrabold text-brown">
            {stats?.lifeWeekCreated ?? '–'}
          </div>
          <div className="mt-0.5 text-xs text-ink-soft">
            {stats?.lifeDiscussed ?? 0} dibahas · {stats?.lifeBerlalu ?? 0} berlalu
          </div>
        </div>
        <div className="card p-5">
          <div className="text-[11px] uppercase tracking-widest text-ink-soft">Memori jangka panjang</div>
          <div className="mt-1 font-display text-3xl font-extrabold text-brown">{stats?.memories ?? '–'}</div>
          <div className="mt-0.5 text-xs text-ink-soft">{stats?.lifeActive ?? 0} peristiwa hidup aktif</div>
        </div>
        <div className="card p-5">
          <div className="text-[11px] uppercase tracking-widest text-ink-soft">Mood 7 hari</div>
          <div className="mt-1 flex items-center gap-1 overflow-x-auto pb-0.5">
            {stats?.moodTrend?.length ? (
              stats.moodTrend.map((m) => (
                <span
                  key={m.date}
                  title={`${m.date} — ${m.label || '?'}`}
                  className="whitespace-nowrap text-xl"
                >
                  {m.emoji || '😐'}
                </span>
              ))
            ) : (
              <span className="text-xs text-ink-soft">belum ada</span>
            )}
          </div>
        </div>
      </div>

      {/* ===== DENYUT: TIPE PESAN ===== */}
      {stats && Object.keys(stats.byType || {}).length > 0 ? (
        <div className="card p-5">
          <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-brown">
            <Activity size={18} /> Ragam inisiatif minggu ini
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(stats.byType).map(([ty, n]) => (
              <span key={ty} className="pill-tag bg-cream-deep text-ink-soft">
                {ty.replace(/_/g, ' ')} ×{n}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {/* ===== ARC & TARGET ===== */}
      <div className="card p-5">
        <h3 className="mb-4 flex items-center gap-2 font-display text-lg font-bold text-brown">
          <Drama size={18} /> Arc &amp; target — kemana cerita ini mengalir
        </h3>

        {arc?.milestones?.length ? (
          <div className="mb-5 space-y-1.5">
            {arc.milestones.map((m) => (
              <div
                key={m.id}
                className={`flex items-center justify-between gap-2 rounded-md px-3 py-2.5 text-xs ${
                  m.daysLeft <= 90
                    ? 'bg-coral-pale text-coral'
                    : m.kind === 'deadline'
                      ? 'bg-mustard-pale text-mustard-ink'
                      : 'bg-sage-pale text-sage-deep'
                }`}
                title={m.description}
              >
                <span className="font-semibold">
                  {m.kind === 'deadline' ? '⏳' : '🎯'} {m.title}
                </span>
                <span className="whitespace-nowrap font-bold">
                  {m.daysLeft > 0 ? `${m.daysLeft} hari` : 'tiba!'}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {arc?.les ? (
          <div>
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
      </div>

      {/* ===== PERISTIWA AKTIF ===== */}
      <div className="card p-5">
        <h3 className="mb-3 font-display text-lg font-bold text-brown">Lagi ia alami</h3>
        {!arc?.activeEvents?.length ? (
          <div className="text-sm text-ink-soft">Tenang — tidak ada yang mengganjal.</div>
        ) : (
          <div className="space-y-2">
            {arc.activeEvents.map((ev) => (
              <div key={ev._id} className="rounded-md bg-cream px-3 py-2.5">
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
                    <CheckCircle2 size={16} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ===== TEMAN-TEMANNYA ===== */}
      {stats?.friends?.length ? (
        <div className="card p-5">
          <h3 className="mb-3 flex items-center gap-2 font-display text-lg font-bold text-brown">
            <Users size={18} /> Kehidupan temannya juga berjalan
          </h3>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {stats.friends.map((f) => (
              <div
                key={f.name}
                className="rounded-md bg-cream px-3 py-2 leading-snug"
                title={f.birthday ? `Ultah: ${f.birthday}` : undefined}
              >
                <span className="font-semibold text-brown">{f.nickname || f.name}</span>
                {f.relationship ? (
                  <span className="ml-1 text-[10px] text-ink-soft">{f.relationship}</span>
                ) : null}
                {f.generated ? <span className="ml-1 text-[10px] text-sage-deep">baru</span> : null}
                {f.background ? <div className="text-xs text-ink-soft">{f.background}</div> : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
