'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import {
  Tool,
  ToolExecution,
  PersonaProfile,
  DailyMood,
  MoodLabel,
  MoodSnapshot,
  Memory,
  MemoryCategory,
} from '../../../shared/types';
import WhatsAppStatus from '../components/WhatsAppStatus';
import NisaCalendar from '../components/NisaCalendar';
import DenyutPanel from '../components/DenyutPanel';
import MemoryGraph from '../components/MemoryGraph';
import AppShell, { type Tab } from '../components/AppShell';
import Modal from '../components/Modal';
import { Search, Plus } from 'lucide-react';

const MOOD_LABELS: MoodLabel[] = [
  'ceria',
  'romantis',
  'tenang',
  'netral',
  'fokus',
  'semangat',
  'lelah',
  'cemas',
  'sedih',
  'kesal',
];

export default function Home() {
  const [tab, setTab] = useState<Tab>('whatsapp');

  return (
    <AppShell tab={tab} onTab={setTab}>
      {tab === 'whatsapp' && <WhatsAppStatus />}
      {tab === 'persona' && <PersonaPanel />}
      {tab === 'mood' && <MoodPanel />}
      {tab === 'denyut' && <DenyutPanel />}
      {tab === 'schedule' && <NisaCalendar />}
      {tab === 'memori' && <MemoryPanel />}
      {tab === 'tools' && <ToolsPanel />}
    </AppShell>
  );
}

/* ============================== MOOD ============================== */

/* jumlah kolom stepper riwayat — harus sinkron dengan class grid
   (grid-cols-2 md:grid-cols-3 xl:grid-cols-4) di MoodPanel */
function useGridCols(): number {
  const [cols, setCols] = useState(2);
  useEffect(() => {
    const md = window.matchMedia('(min-width: 768px)');
    const xl = window.matchMedia('(min-width: 1280px)');
    const update = () => setCols(xl.matches ? 4 : md.matches ? 3 : 2);
    update();
    md.addEventListener('change', update);
    xl.addEventListener('change', update);
    return () => {
      md.removeEventListener('change', update);
      xl.removeEventListener('change', update);
    };
  }, []);
  return cols;
}

function MoodPanel() {
  const [mood, setMood] = useState<DailyMood | null>(null);
  const [history, setHistory] = useState<DailyMood[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [label, setLabel] = useState<MoodLabel>('netral');
  const [note, setNote] = useState('');
  const [valence, setValence] = useState(0.1);
  const [energy, setEnergy] = useState(0.45);
  const gridCols = useGridCols();

  const load = async () => {
    setLoading(true);
    try {
      const [todayRes, histRes] = await Promise.all([
        axios.get('/api/mood/today'),
        axios.get('/api/mood/history?days=7'),
      ]);
      const m: DailyMood | null = todayRes.data.mood || null;
      setMood(m);
      setHistory(histRes.data.history || []);
      if (m?.current) {
        setLabel(m.current.label);
        setNote(m.current.note || '');
        setValence(m.current.valence);
        setEnergy(m.current.energy);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const res = await axios.put('/api/mood', { label, note, valence, energy });
      setMood(res.data.mood);
      await load();
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Gagal update mood');
    } finally {
      setSaving(false);
    }
  };

  const regenerate = async () => {
    setSaving(true);
    try {
      const res = await axios.post('/api/mood/regenerate');
      setMood(res.data.mood);
      await load();
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Gagal regenerate mood');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Card>Loading mood...</Card>;
  if (!mood) {
    return (
      <Card>
        <h2 className="mb-2 font-display text-2xl font-bold text-brown">Belum ada mood</h2>
        <p className="mb-4 text-ink-soft">
          Mood digenerate setelah onboarding persona, atau tekan regenerate di bawah.
        </p>
        <button onClick={regenerate} disabled={saving} className="btn btn-accent disabled:opacity-50">
          Generate mood hari ini
        </button>
      </Card>
    );
  }

  const c: MoodSnapshot = mood.current;

  return (
    <div className="space-y-6">
      {/* Mood utama */}
      <div className="card-xl flex flex-col items-center gap-6 p-6 md:flex-row">
        <div
          className="flex h-28 w-28 shrink-0 items-center justify-center rounded-full text-6xl shadow-soft-sm"
          style={{ backgroundColor: c.color }}
        >
          {c.emoji}
        </div>
        <div className="flex-1 text-center md:text-left">
          <p className="text-xs uppercase tracking-widest text-ink-soft">Mood hari ini · {mood.date}</p>
          <h2 className="mt-1 font-display text-4xl font-bold capitalize text-brown">
            {c.label}
          </h2>
          <p className="mt-1 max-w-2xl text-ink-soft">{c.note}</p>
          <p className="mt-2 text-xs text-ink-soft">{c.speechHint}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <span className="pill-tag bg-sage-pale text-sage-deep">Valence {c.valence.toFixed(2)}</span>
          <span className="pill-tag bg-mustard-pale text-mustard-ink">Energy {c.energy.toFixed(2)}</span>
          <span className="pill-tag bg-coral-pale text-coral-ink">{c.color}</span>
        </div>
      </div>

      {/* Atur mood */}
      <Card>
        <h3 className="mb-3 font-display text-xl font-bold text-brown">Atur mood (manual)</h3>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label className="text-sm text-ink-soft">Label</label>
            <select
              className="mt-1 w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-ink"
              value={label}
              onChange={(e) => setLabel(e.target.value as MoodLabel)}
            >
              {MOOD_LABELS.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-sm text-ink-soft">Catatan</label>
            <input
              className="mt-1 w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-ink"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Kenapa moodnya seperti ini..."
            />
          </div>
          <div>
            <label className="text-sm text-ink-soft">Valence ({valence.toFixed(2)})</label>
            <input
              type="range"
              min={-1}
              max={1}
              step={0.05}
              value={valence}
              onChange={(e) => setValence(Number(e.target.value))}
              className="mt-2 w-full accent-sage-deep"
            />
          </div>
          <div>
            <label className="text-sm text-ink-soft">Energy ({energy.toFixed(2)})</label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={energy}
              onChange={(e) => setEnergy(Number(e.target.value))}
              className="mt-2 w-full accent-coral"
            />
          </div>
        </div>
        <div className="mt-4 flex gap-3">
          <button onClick={save} disabled={saving} className="btn btn-primary disabled:opacity-50">
            {saving ? 'Saving...' : 'Simpan mood'}
          </button>
          <button onClick={regenerate} disabled={saving} className="btn btn-secondary disabled:opacity-50">
            Regenerate AI
          </button>
        </div>
      </Card>

      {/* Riwayat hari ini — stepper horizontal mengular: menyusur baris ke kanan,
          di ujung baris belok turun, lanjut ke baris berikutnya */}
      <Card>
        <h3 className="mb-4 font-display text-xl font-bold text-brown">Riwayat mood hari ini</h3>
        {mood.history?.length ? (
          (() => {
            // sort by timestamp — urutan dari API tidak konsisten
            const ordered = [...mood.history].sort(
              (a, b) => +new Date(a.at) - +new Date(b.at)
            ); // kronologis: pagi → sekarang
            const fmt = (at: string | Date) =>
              new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            return (
              <div className="grid grid-cols-2 gap-x-6 gap-y-8 md:grid-cols-3 xl:grid-cols-4">
                {ordered.map((h, i) => {
                  const isLast = i === ordered.length - 1;
                  const isRowEnd = (i + 1) % gridCols === 0;
                  const turnDown = isRowEnd && !isLast; // ujung baris → ular belok turun
                  return (
                    <div key={i} className="relative pt-5">
                      {/* rail horizontal — selalu menyusur ke kanan */}
                      <div
                        aria-hidden
                        className="absolute right-[-24px] left-[7px] top-[6.5px] h-px bg-ink/10"
                      />
                      {/* belokan turun di ujung baris */}
                      {turnDown ? (
                        <svg
                          aria-hidden
                          viewBox="0 0 14 14"
                          width="14"
                          height="14"
                          className="absolute right-[-38px] top-[6px]"
                        >
                          <path
                            d="M 0 0 A 6 6 0 0 1 6 6 V 10"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            className="text-ink/15"
                          />
                        </svg>
                      ) : null}
                      {/* ekor ular melingkar di item terakhir */}
                      {isLast ? (
                        <svg
                          aria-hidden
                          viewBox="0 0 14 14"
                          width="14"
                          height="14"
                          className="absolute right-[-38px] top-[6px]"
                        >
                          <path
                            d="M 0 0 A 6 6 0 0 1 6 6 C 6 10, 1 10, 1 6"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            className="text-ink/15"
                          />
                        </svg>
                      ) : null}
                      {/* titik mood di atas rail */}
                      <span className="absolute left-0 top-0 z-10 flex h-3.5 w-3.5">
                        {isLast ? (
                          <span
                            className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-40"
                            style={{ backgroundColor: h.color }}
                          />
                        ) : null}
                        <span
                          className="relative inline-flex h-3.5 w-3.5 rounded-full"
                          style={{ backgroundColor: h.color }}
                        />
                      </span>
                      {/* konten di bawah rail */}
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <span className="text-base leading-none">{h.emoji}</span>
                        <span className="text-sm font-semibold capitalize text-brown">{h.label}</span>
                        {isLast ? (
                          <span className="mini-pill bg-coral-pale text-coral">sekarang</span>
                        ) : null}
                      </div>
                      <div className="text-[11px] tabular-nums text-ink-soft/70">{fmt(h.at)}</div>
                      <p className="mt-0.5 line-clamp-2 text-xs text-ink-soft">
                        {h.note ? `${h.note} · ` : ''}
                        <span className="text-ink-soft/60">{h.source}</span>
                      </p>
                    </div>
                  );
                })}
              </div>
            );
          })()
        ) : (
          <p className="text-sm text-ink-soft">Belum ada history</p>
        )}
      </Card>

      {/* 7 hari terakhir */}
      <Card>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="font-display text-xl font-bold text-brown">7 hari terakhir</h3>
          <span className="pill-tag bg-mustard-pale text-mustard-ink">This week</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {history.map((d) => (
            <div key={d.date} className="flex flex-col items-center">
              <div
                className="flex h-14 w-14 items-center justify-center rounded-full text-2xl shadow-soft-sm"
                style={{ backgroundColor: d.current.color }}
                title={d.current.color}
              >
                {d.current.emoji}
              </div>
              <div className="mt-1 text-center text-xs font-semibold capitalize text-brown-soft">
                {d.current.label}
              </div>
              <div className="text-[10px] text-ink-soft">{d.date.slice(5)}</div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

/* ============================== PERSONA ============================== */

function PersonaPanel() {
  const [persona, setPersona] = useState<PersonaProfile | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    axios
      .get('/api/persona')
      .then((res) => setPersona(res.data.persona))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <Card>Loading persona...</Card>;
  if (!persona) {
    return (
      <Card>
        <h2 className="mb-2 font-display text-2xl font-bold text-brown">Belum onboard</h2>
        <p className="text-ink-soft">
          Kirim pesan WhatsApp ke bot. Dia akan minta kamu perkenalkan siapa dia (nama, peran,
          sifat, gaya bicara).
        </p>
      </Card>
    );
  }

  return (
    <Card className="!p-6">
      <span className="eyebrow mb-4">Persona</span>
      <h2 className="mb-5 font-display text-3xl font-bold text-brown">{persona.name}</h2>
      <div className="grid gap-4 text-sm md:grid-cols-2">
        <Info label="Role" value={persona.role} />
        <Info label="Relasi" value={persona.relationshipToUser} />
        <Info label="User" value={persona.userName || '-'} />
        <Info label="Timezone" value={persona.timezone} />
        <div className="md:col-span-2">
          <Info label="Gaya bicara" value={persona.speechStyle} />
        </div>
        <div className="md:col-span-2">
          <Info label="Traits" value={persona.traits?.join(', ') || '-'} />
        </div>
        <div className="md:col-span-2">
          <Info label="Boundaries" value={persona.boundaries || '-'} />
        </div>
      </div>

      {persona.selfProfile ? (
        <div className="mt-6 rounded-xl border border-ink/10 bg-cream p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-lg font-bold text-brown">Kehidupan & diri Nisa</h3>
            <span className="pill-tag bg-cream-deep text-ink-soft">self-profile</span>
          </div>
          <div className="grid gap-5 text-sm md:grid-cols-2">
            <div className="md:col-span-2">
              <div className="eyebrow mb-2">Bio</div>
              <p className="whitespace-pre-line text-ink-soft">{persona.selfProfile.bio}</p>
            </div>
            <div>
              <div className="eyebrow mb-2">Interests</div>
              {persona.selfProfile.interests?.length ? (
                <ul className="space-y-1.5 text-ink-soft">
                  {persona.selfProfile.interests.map((it, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-sage-deep/70" />
                      <span>{it}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink-soft">-</p>
              )}
            </div>
            <div>
              <div className="eyebrow mb-2">Long-term goals</div>
              {persona.selfProfile.longTermGoals?.length ? (
                <ul className="space-y-1.5 text-ink-soft">
                  {persona.selfProfile.longTermGoals.map((it, i) => (
                    <li key={i} className="flex items-start gap-2">
                      <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-mustard-ink/70" />
                      <span>{it}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-ink-soft">-</p>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-6 rounded-xl border border-dashed border-ink/20 bg-paper p-4 text-sm text-ink-soft">
          selfProfile belum ada — jalankan <code className="text-coral">node scripts/seed-persona.js</code> untuk mengisi kehidupan Nisa (bio, minat, target, cuti, agenda les).
        </div>
      )}
    </Card>
  );
}

/* ============================== MEMORI ============================== */

const CATEGORY_LABEL: Record<MemoryCategory, string> = {
  preference: 'Preferensi',
  fact: 'Fakta',
  event: 'Event',
  relationship: 'Relasi',
  task: 'Tugas',
  goal: 'Tujuan',
  self: '🧠 Diri Nisa',
  friend: '👥 Teman',
};

function importancePill(importance: number): string {
  if (importance >= 0.85) return 'bg-coral-pale text-coral';
  if (importance >= 0.7) return 'bg-mustard-pale text-mustard-ink';
  return 'bg-sage-pale text-sage-deep';
}

function MemoryPanel() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [view, setView] = useState<'list' | 'graph'>('list');
  const [stats, setStats] = useState<{
    total: number;
    highImportance: number;
    byCategory: Record<MemoryCategory, number>;
  } | null>(null);
  const [recaps, setRecaps] = useState<
    Array<{
      date: string;
      storedMemories: number;
      hygiene?: { removed: number; merged: number; clusters: number };
      at?: string;
    }>
  >([]);
  const [day, setDay] = useState<{
    previousDaySummary?: string | null;
    daySummary?: string | null;
    lastConsolidatedDate?: string | null;
    messageCount?: number;
  } | null>(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [hygiening, setHygiening] = useState(false);

  const load = async (q: string, p: number, ps: number) => {
    setLoading(true);
    try {
      const [memRes, statsRes, recapRes, dayRes] = await Promise.all([
        axios.get('/api/memories', {
          params: { query: q.trim() || undefined, page: p, pageSize: ps },
        }),
        axios.get('/api/memories/stats'),
        axios.get('/api/memories/consolidations'),
        axios.get('/api/conversation/day'),
      ]);
      setMemories(memRes.data.memories || []);
      setTotal(Number(memRes.data.total) || 0);
      setStats(statsRes.data);
      setRecaps(recapRes.data.recaps || []);
      setDay(dayRes.data);
      // Jika halaman melebihi total (mis. setelah hygiene menghapus data), pindah ke halaman terakhir
      const t = Number(memRes.data.total) || 0;
      if (t > 0 && p > Math.ceil(t / ps)) {
        setPage(Math.max(1, Math.ceil(t / ps)));
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  // Reset ke halaman 1 saat query berubah
  useEffect(() => {
    setPage(1);
  }, [query]);

  // Muat data saat query/page/pageSize berubah (debounce utk pencarian)
  useEffect(() => {
    const t = setTimeout(() => load(query, page, pageSize), 350);
    return () => clearTimeout(t);
  }, [query, page, pageSize]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const from = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const to = Math.min(total, safePage * pageSize);

  const runHygiene = async () => {
    setHygiening(true);
    try {
      await axios.post('/api/memories/hygiene');
      await load(query, safePage, pageSize);
    } catch (e: any) {
      alert(e?.response?.data?.error || 'Gagal menjalankan hygiene');
    } finally {
      setHygiening(false);
    }
  };

  const topCategory = stats
    ? (Object.entries(stats.byCategory || {}).sort((a, b) => b[1] - a[1])[0] as [MemoryCategory, number])
    : undefined;

  return (
    <div className="space-y-6">
      {/* Toggle tampilan: daftar vs graf 3D */}
      <div className="flex items-center justify-between">
        <div className="text-xs uppercase tracking-widest text-ink-soft">
          Peta ingatan — Nisa &amp; kamu
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setView('list')}
            className={
              view === 'list'
                ? 'btn btn-secondary !px-4 !py-1.5 text-xs'
                : 'btn !px-4 !py-1.5 text-xs !bg-cream-deep !text-ink-soft'
            }
          >
            Daftar
          </button>
          <button
            onClick={() => setView('graph')}
            className={
              view === 'graph'
                ? 'btn btn-secondary !px-4 !py-1.5 text-xs'
                : 'btn !px-4 !py-1.5 text-xs !bg-cream-deep !text-ink-soft'
            }
          >
            Graf 3D
          </button>
        </div>
      </div>

      {view === 'graph' ? (
        <Card className="!p-4">
          <MemoryGraph />
        </Card>
      ) : null}

      {view === 'list' && (
      <>
      {/* Statistik */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard tone="brown" label="Total Memori" value={stats?.total || 0} />
        <StatCard tone="sage" label="Importance ≥ 0.7" value={stats?.highImportance || 0} />
        <StatCard
          tone="mustard"
          label={topCategory ? `Kategori: ${CATEGORY_LABEL[topCategory[0]]}` : 'Kategori'}
          value={topCategory?.[1] || 0}
        />
      </div>

      {/* Recap harian */}
      <Card>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-xl font-bold text-brown">Recap Harian Memory</h3>
          <button
            onClick={runHygiene}
            disabled={hygiening}
            className="btn btn-secondary !px-5 !py-2 text-sm disabled:opacity-50"
          >
            {hygiening ? 'Running...' : 'Jalankan Hygiene'}
          </button>
        </div>

        {day?.previousDaySummary ? (
          <div className="mb-4 rounded-md bg-sage-pale/60 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-widest text-sage-deep">
              Ringkasan kemarin (setelah tidur)
            </div>
            <p className="mt-1 text-sm text-ink">{day.previousDaySummary}</p>
          </div>
        ) : null}
        {day?.daySummary ? (
          <div className="mb-4 rounded-md bg-cream-deep/60 px-4 py-3">
            <div className="text-[11px] font-semibold uppercase tracking-widest text-ink-soft">
              Ringkasan hari ini
            </div>
            <p className="mt-1 text-sm text-ink">{day.daySummary}</p>
          </div>
        ) : null}

        {recaps.length ? (
          <div className="space-y-2">
            {recaps.map((r) => (
              <div
                key={r.date}
                className="flex flex-wrap items-center gap-2 rounded-md bg-cream px-4 py-2.5"
              >
                <span className="pill-tag bg-brown text-cream">{r.date}</span>
                <span className="pill-tag bg-sage-pale text-sage-deep">
                  +{r.storedMemories} memori
                </span>
                {r.hygiene ? (
                  <span className="pill-tag bg-mustard-pale text-mustard-ink">
                    hygiene: −{r.hygiene.removed} duplikat, {r.hygiene.merged} merge
                  </span>
                ) : null}
                <span className="ml-auto text-xs text-ink-soft">
                  {r.at ? new Date(r.at).toLocaleString() : ''}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-ink-soft">Belum ada konsolidasi malam.</p>
        )}
      </Card>

      {/* Daftar memori */}
      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-xl font-bold text-brown">
            {query.trim() ? `Hasil pencarian: "${query.trim()}"` : 'Memori tersimpan'}
          </h3>
          <div className="relative">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft"><Search size={14} /></span>
            <input
              className="w-56 rounded-pill border border-ink/15 bg-paper py-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink-soft/70 focus:border-sage focus:outline-none"
              placeholder="Cari memori..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        {loading ? (
          <p className="text-sm text-ink-soft">Loading...</p>
        ) : memories.length === 0 ? (
          <p className="text-sm text-ink-soft">Tidak ada memori{query.trim() ? ' yang cocok' : ''}.</p>
        ) : (
          <div className="space-y-2">
            {memories.map((m) => (
              <div
                key={String(m._id || m.content + m.createdAt)}
                className="rounded-md bg-cream px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="pill-tag bg-paper text-brown-soft">
                    {CATEGORY_LABEL[m.category] || m.category}
                  </span>
                  <span className={`pill-tag ${importancePill(m.importance)}`}>
                    imp {m.importance.toFixed(2)}
                  </span>
                  <span className="ml-auto text-xs text-ink-soft">
                    {new Date(m.createdAt).toLocaleString()}
                    {m.accessCount > 0 ? ` · akses ${m.accessCount}x` : ''}
                  </span>
                </div>
                <p className="mt-1.5 text-sm text-ink">{m.content}</p>
                {m.metadata?.source ? (
                  <p className="mt-1 text-[11px] text-ink-soft">source: {String(m.metadata.source)}</p>
                ) : null}
              </div>
            ))}
          </div>
        )}

        {/* Pagination */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-ink/10 pt-4">
          <span className="text-xs text-ink-soft">
            Menampilkan {from}–{to} dari {total} memori
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <PageBtn disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
              ‹
            </PageBtn>
            {pageWindow(safePage, totalPages).map((n, i) =>
              n === '...' ? (
                <span key={`ellipsis-${i}`} className="px-1.5 text-sm text-ink-soft">
                  …
                </span>
              ) : (
                <PageBtn key={n} active={n === safePage} onClick={() => setPage(n)}>
                  {n}
                </PageBtn>
              )
            )}
            <PageBtn disabled={safePage >= totalPages} onClick={() => setPage(safePage + 1)}>
              ›
            </PageBtn>
          </div>
          <select
            value={pageSize}
            onChange={(e) => {
              setPageSize(Number(e.target.value));
              setPage(1);
            }}
            className="rounded-pill border border-ink/15 bg-paper px-3 py-1.5 text-xs font-semibold text-brown focus:border-sage focus:outline-none"
          >
            <option value={10}>10 / hal</option>
            <option value={25}>25 / hal</option>
            <option value={50}>50 / hal</option>
          </select>
        </div>
      </Card>
      </>
      )}
    </div>
  );
}

function PageBtn({
  children,
  active,
  disabled,
  onClick,
}: {
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex h-9 min-w-9 items-center justify-center rounded-pill px-3 text-sm font-semibold transition-colors ${
        active
          ? 'bg-brown text-cream shadow-soft-sm'
          : 'border border-ink/10 bg-paper text-brown hover:bg-cream-deep'
      } disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {children}
    </button>
  );
}

/** Jendela nomor halaman: 1 ... (sekitar halaman aktif) ... terakhir */
function pageWindow(current: number, total: number): Array<number | '...'> {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages: Array<number | '...'> = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) pages.push('...');
  for (let i = start; i <= end; i++) pages.push(i);
  if (end < total - 1) pages.push('...');
  pages.push(total);
  return pages;
}

/* ============================== TOOLS ============================== */

function ToolsPanel() {
  const [tools, setTools] = useState<Tool[]>([]);
  const [selectedTool, setSelectedTool] = useState<Tool | null>(null);
  const [executions, setExecutions] = useState<ToolExecution[]>([]);
  const [showCreate, setShowCreate] = useState(false);

  const fetchTools = async () => {
    const res = await axios.get('/api/tools');
    setTools(res.data.tools || []);
  };

  useEffect(() => {
    fetchTools().catch(console.error);
  }, []);

  const toggle = async (tool: Tool) => {
    await axios.put(`/api/tools/${tool.id}`, { enabled: !tool.enabled });
    fetchTools();
  };

  const openDetails = async (tool: Tool) => {
    setSelectedTool(tool);
    const res = await axios.get(`/api/tools/${tool.id}`);
    setExecutions(res.data.executionHistory || []);
  };

  const remove = async (id: string) => {
    if (!confirm('Hapus tool ini?')) return;
    await axios.delete(`/api/tools/${id}`);
    setSelectedTool(null);
    fetchTools();
  };

  return (
    <div>
      <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard tone="brown" label="Total Tools" value={tools.length} />
        <StatCard tone="sage" label="Aktif" value={tools.filter((t) => t.enabled).length} />
        <StatCard tone="mustard" label="Custom" value={tools.filter((t) => t.category === 'custom').length} />
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {tools.map((tool) => (
          <div key={tool.id} className="card flex flex-col p-5">
            <div className="mb-2 flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-lg font-bold text-brown">{tool.name}</h3>
                <span className="pill-tag mt-1 bg-sage-pale text-sage-deep">
                  {tool.category} · {tool.source || 'n/a'}
                </span>
              </div>
              <input
                type="checkbox"
                checked={tool.enabled}
                onChange={() => toggle(tool)}
                className="mt-1 h-5 w-5 accent-sage-deep"
              />
            </div>
            <p className="mb-4 line-clamp-3 flex-1 text-sm text-ink-soft">{tool.description}</p>
            <div className="flex gap-2">
              <button
                onClick={() => openDetails(tool)}
                className="flex-1 rounded-pill bg-sage-pale py-2 text-sm font-semibold text-sage-deep transition-colors hover:bg-sage hover:text-white"
              >
                Detail
              </button>
              {!tool.builtin && (
                <button
                  onClick={() => remove(tool.id)}
                  className="px-3 text-sm font-semibold text-coral hover:underline"
                >
                  Hapus
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <button onClick={() => setShowCreate(true)} className="fab" aria-label="Buat tool" title="Buat tool">
        <Plus size={26} strokeWidth={2.5} />
      </button>

      {selectedTool && (
        <Modal onClose={() => setSelectedTool(null)} title={selectedTool.name}>
          <p className="mb-4 text-ink-soft">{selectedTool.description}</p>
          <h4 className="mb-2 font-display text-lg font-bold text-brown">Parameters</h4>
          <pre className="mb-4 overflow-auto rounded-md bg-cream p-3 text-xs text-ink-soft">
            {JSON.stringify(selectedTool.parameters, null, 2)}
          </pre>
          <h4 className="mb-2 font-display text-lg font-bold text-brown">Recent executions</h4>
          {executions.length === 0 ? (
            <p className="text-sm text-ink-soft">Belum ada</p>
          ) : (
            <div className="max-h-64 space-y-2 overflow-auto pr-1">
              {executions.map((e, i) => (
                <div key={i} className="rounded-md bg-cream p-2.5 text-xs">
                  <div className="mb-1 flex justify-between">
                    <span
                      className={`pill-tag ${
                        e.success ? 'bg-sage-pale text-sage-deep' : 'bg-coral-pale text-coral'
                      }`}
                    >
                      {e.success ? 'success' : 'failed'}
                    </span>
                    <span className="text-ink-soft">
                      {new Date(e.timestamp).toLocaleString()}
                    </span>
                  </div>
                  <pre className="overflow-auto text-ink-soft">
                    {JSON.stringify(e.parameters, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {showCreate && (
        <CreateToolModal
          onClose={() => setShowCreate(false)}
          onCreated={() => {
            setShowCreate(false);
            fetchTools();
          }}
        />
      )}
    </div>
  );
}

function CreateToolModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [functionCode, setFunctionCode] = useState(
    `async function execute({ input }) {\n  return { ok: true, input };\n}`
  );
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await axios.post('/api/tools', {
        name,
        description,
        category: 'custom',
        functionCode,
        parameters: [],
      });
      onCreated();
    } catch (error: any) {
      alert(error?.response?.data?.error || 'Failed to create tool');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} title="Create Custom Tool">
      <form onSubmit={submit} className="space-y-3">
        <input
          className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-ink"
          placeholder="tool_name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
        <textarea
          className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-ink"
          placeholder="description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          required
        />
        <textarea
          className="w-full rounded-md border border-ink/15 bg-paper px-3 py-2 font-mono text-sm"
          rows={10}
          value={functionCode}
          onChange={(e) => setFunctionCode(e.target.value)}
          required
        />
        <div className="flex gap-3">
          <button type="button" onClick={onClose} className="btn btn-secondary flex-1 justify-center">
            Cancel
          </button>
          <button type="submit" disabled={busy} className="btn btn-primary flex-1 justify-center disabled:opacity-50">
            {busy ? 'Saving...' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ============================== SHARED ============================== */

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`card p-5 ${className}`}>{children}</div>;
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-cream px-4 py-3">
      <div className="text-[11px] uppercase tracking-widest text-ink-soft">{label}</div>
      <div className="mt-0.5 text-brown">{value}</div>
    </div>
  );
}

function StatCard({
  tone,
  label,
  value,
}: {
  tone: 'brown' | 'sage' | 'mustard';
  label: string;
  value: number;
}) {
  const tones: Record<string, string> = {
    brown: 'bg-brown text-cream',
    sage: 'bg-sage-deep text-white',
    mustard: 'bg-mustard text-brown',
  };
  return (
    <div className={`flex min-h-[150px] flex-col justify-between rounded-xl p-6 shadow-soft ${tones[tone]}`}>
      <div className="text-sm opacity-85">{label}</div>
      <div>
        <div className="font-display text-5xl font-extrabold">{value}</div>
        <div className="text-[13px] opacity-80">Niche Daily</div>
      </div>
    </div>
  );
}
