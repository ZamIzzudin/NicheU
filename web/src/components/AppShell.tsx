'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  MessageCircle,
  UserRound,
  Heart,
  CalendarDays,
  Brain,
  Wrench,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  Sun,
  Moon,
  Activity,
} from 'lucide-react';

export type Tab = 'whatsapp' | 'persona' | 'mood' | 'denyut' | 'schedule' | 'memori' | 'tools';

export const NAV_ITEMS: Array<{ id: Tab; label: string; icon: typeof MessageCircle }> = [
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { id: 'persona', label: 'Persona', icon: UserRound },
  { id: 'mood', label: 'Mood', icon: Heart },
  { id: 'denyut', label: 'Denyut & Arc', icon: Activity },
  { id: 'schedule', label: 'Kalender', icon: CalendarDays },
  { id: 'memori', label: 'Memori', icon: Brain },
  { id: 'tools', label: 'Tools', icon: Wrench },
];

function useTheme() {
  const [dark, setDark] = useState(true);
  useEffect(() => {
    setDark(document.documentElement.classList.contains('dark'));
  }, []);
  const toggle = useCallback(() => {
    const next = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('niche-theme', next ? 'dark' : 'light');
    } catch {}
    setDark(next);
  }, []);
  return { dark, toggle };
}

export default function AppShell({
  tab,
  onTab,
  children,
}: {
  tab: Tab;
  onTab: (t: Tab) => void;
  children: React.ReactNode;
}) {
  const { dark, toggle } = useTheme();
  const [folded, setFolded] = useState(false);
  const [drawer, setDrawer] = useState(false);

  useEffect(() => {
    try {
      setFolded(localStorage.getItem('niche-sidebar') === 'folded');
    } catch {}
  }, []);

  const toggleFold = () => {
    const next = !folded;
    setFolded(next);
    try {
      localStorage.setItem('niche-sidebar', next ? 'folded' : 'open');
    } catch {}
  };

  const go = (t: Tab) => {
    onTab(t);
    setDrawer(false);
  };

  const activeLabel = NAV_ITEMS.find((n) => n.id === tab)?.label ?? '';

  const navList = (compact: boolean) => (
    <nav className="flex flex-1 flex-col gap-1 px-2 py-4">
      {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
        const active = tab === id;
        return (
          <button
            key={id}
            onClick={() => go(id)}
            title={compact ? label : undefined}
            className={`nav-item ${active ? 'nav-item-active' : ''} ${
              compact ? 'justify-center px-2' : ''
            }`}
          >
            <Icon size={18} strokeWidth={active ? 2.2 : 1.8} className="shrink-0" />
            {!compact && <span className="truncate">{label}</span>}
          </button>
        );
      })}
    </nav>
  );

  const brand = (compact: boolean) => (
    <div
      className={`flex items-center gap-2.5 border-b border-ink/10 px-4 py-4 ${
        compact ? 'justify-center px-2' : ''
      }`}
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-brown font-display text-lg font-bold text-cream">
        N
      </div>
      {!compact && (
        <div className="min-w-0">
          <div className="font-display text-base font-bold leading-tight text-brown">Niche Daily</div>
          <div className="text-[10px] uppercase tracking-[0.14em] text-ink-soft">Nisa Console</div>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen">
      {/* ===== SIDEBAR desktop (lipat) ===== */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 hidden flex-col border-r border-ink/10 bg-paper transition-[width] duration-200 md:flex ${
          folded ? 'w-16' : 'w-60'
        }`}
      >
        {brand(folded)}
        {navList(folded)}
        <div className="border-t border-ink/10 p-2">
          <button
            onClick={toggleFold}
            className="nav-item w-full justify-center"
            title={folded ? 'Bentangkan' : 'Lipat sidebar'}
            aria-label={folded ? 'Bentangkan sidebar' : 'Lipat sidebar'}
          >
            {folded ? (
              <PanelLeftOpen size={18} strokeWidth={1.8} />
            ) : (
              <PanelLeftClose size={18} strokeWidth={1.8} />
            )}
          </button>
        </div>
      </aside>

      {/* ===== DRAWER mobile ===== */}
      {drawer && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-[2px]"
            onClick={() => setDrawer(false)}
          />
          <aside className="absolute inset-y-0 left-0 flex w-64 flex-col border-r border-ink/10 bg-paper shadow-soft">
            <div className="flex items-center justify-between pr-2">
              {brand(false)}
              <button onClick={() => setDrawer(false)} className="icon-btn" aria-label="Tutup">
                <X size={18} />
              </button>
            </div>
            {navList(false)}
          </aside>
        </div>
      )}

      {/* ===== KONTEN utama ===== */}
      <div className={`transition-[padding] duration-200 ${folded ? 'md:pl-16' : 'md:pl-60'}`}>
        {/* Topbar */}
        <header className="sticky top-0 z-30 border-b border-ink/10 bg-cream/85 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-3 md:px-8">
            <button onClick={() => setDrawer(true)} className="icon-btn md:hidden" aria-label="Menu">
              <Menu size={20} />
            </button>
            <h1 className="font-display text-lg font-bold text-brown md:text-xl">{activeLabel}</h1>
            <div className="ml-auto flex items-center gap-1.5">
              <span className="mr-1 hidden items-center gap-1.5 text-[11px] font-medium text-ink-soft sm:flex">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sage" />
                live
              </span>
              <button
                onClick={toggle}
                className="icon-btn"
                aria-label={dark ? 'Mode terang' : 'Mode gelap'}
                title={dark ? 'Mode terang' : 'Mode gelap'}
              >
                {dark ? <Sun size={18} /> : <Moon size={18} />}
              </button>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 py-6 md:px-8 md:py-8">{children}</main>

        <footer className="px-8 pb-10 pt-6 text-center text-[11px] tracking-wide text-ink-soft">
          Niche Daily — Nisa Console
        </footer>
      </div>
    </div>
  );
}
