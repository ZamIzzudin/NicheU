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
  Plus,
} from 'lucide-react';
import Modal from './Modal';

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

const inputCls =
  'w-full rounded-md border border-ink/15 bg-paper px-3 py-2 text-sm text-brown focus:border-sage focus:outline-none';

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

  // Agenda mendatang (sidebar)
  const [selfState, setSelfState] = useState<SelfState | null>(null);
  const [upcoming, setUpcoming] = useState<CalOccurrence[]>([]);
  const [showForm, setShowForm] = useState(false);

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

  const loadUpcoming = useCallback(async () => {
    try {
      const res = await axios.get('/api/agenda');
      setUpcoming(res.data.upcoming || []);
      setSelfState(res.data.selfState || null);
    } catch (e: any) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    load(month);
  }, [month, load]);

  useEffect(() => {
    loadUpcoming();
  }, [loadUpcoming]);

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

  const cancelAgenda = async (eventId: string, title: string) => {
    if (!confirm(`Batalkan agenda "${title}"?`)) return;
    try {
      await axios.delete(`/api/agenda/${eventId}`);
      load(month);
      loadUpcoming();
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

        {/* ============ SIDEBAR: AGENDA MENDATANG ============ */}
        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="font-display text-lg font-bold text-brown">Kehidupan Nisa</h3>
            {selfState ? (
              <span className="pill-tag bg-sage-pale text-sage-deep" title="Kuota cuti kerja tahun ini">
                cuti {selfState.cutiDaysLeft}/{selfState.cutiTotal}
              </span>
            ) : null}
          </div>
          <div className="max-h-[420px] space-y-2 overflow-y-auto pr-1">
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

      {/* ============ FAB + MODAL TAMBAH AGENDA ============ */}
      <button onClick={() => setShowForm(true)} className="fab" aria-label="Tambah agenda" title="Tambah agenda">
        <Plus size={26} strokeWidth={2.5} />
      </button>

      {showForm ? (
        <AgendaModal
          onClose={() => setShowForm(false)}
          onSaved={() => {
            setShowForm(false);
            load(month);
            loadUpcoming();
          }}
        />
      ) : null}
    </div>
  );
}

/* ============ MODAL TAMBAH AGENDA (ala form tools) ============ */

function AgendaModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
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

  const addAgenda = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.date.trim()) {
      setFormMsg('Judul & tanggal wajib diisi.');
      return;
    }
    setSaving(true);
    setFormMsg('');
    try {
      await axios.post('/api/agenda', form);
      onSaved();
    } catch (err: any) {
      setFormMsg(err?.response?.data?.error || 'Gagal menyimpan agenda');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} title="Tambah agenda">
      <form onSubmit={addAgenda} className="space-y-2.5">
        <input
          value={form.title}
          onChange={(e) => setForm({ ...form, title: e.target.value })}
          placeholder="Judul, mis. Konser Pamungkas"
          className={inputCls}
        />
        <div className="grid grid-cols-2 gap-2">
          <input
            value={form.date}
            onChange={(e) => setForm({ ...form, date: e.target.value })}
            placeholder="Tanggal: 2026-01-24 / sabtu depan"
            className={inputCls}
          />
          <input
            value={form.start_time}
            onChange={(e) => setForm({ ...form, start_time: e.target.value })}
            placeholder="19:30"
            className={inputCls}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <select
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
            className={inputCls}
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
            className={inputCls}
          />
        </div>
        <input
          value={form.repeat}
          onChange={(e) => setForm({ ...form, repeat: e.target.value })}
          placeholder="Berulang (ops): tiap rabu selama 3 bulan"
          className={inputCls}
        />
        <input
          value={form.note}
          onChange={(e) => setForm({ ...form, note: e.target.value })}
          placeholder="Catatan (ops): bareng Bila & Tika"
          className={inputCls}
        />
        <div className="flex flex-wrap gap-3 pt-1 text-xs text-ink-soft">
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
        <div className="rounded-md bg-cream px-3 py-2 text-[11px] leading-relaxed text-ink-soft">
          Agenda terkunci → pesanmu diantrekan &amp; dibalas setelah selesai (&quot;baru kelar les...&quot;).
          Agenda fleksibel (bisa digeser) → dibalas 10–30 menit kemudian.
        </div>
        <div className="flex gap-3 pt-1">
          <button type="button" onClick={onClose} className="btn btn-secondary flex-1 justify-center">
            Batal
          </button>
          <button
            type="submit"
            disabled={saving}
            className="btn btn-primary flex-1 justify-center disabled:opacity-50"
          >
            {saving ? 'Menyimpan…' : 'Simpan agenda'}
          </button>
        </div>
        {formMsg ? <div className="text-xs text-coral">{formMsg}</div> : null}
      </form>
    </Modal>
  );
}
