'use client';

import { useEffect, useRef, useState } from 'react';
import axios from 'axios';

interface GraphNode {
  id: string;
  label: string;
  category: string;
  importance: number;
  about: 'self' | 'user';
  createdAt: string;
}
interface GraphLink {
  source: string;
  target: string;
  weight: number;
}

const CATEGORY_COLORS: Record<string, string> = {
  self: '#8b5cf6', // ungu — ingatan tentang dirinya
  friend: '#14b8a6', // teal — ingatan tentang teman-temannya
  preference: '#e6a23c',
  fact: '#5b8c5a',
  event: '#d97706',
  relationship: '#e27260',
  task: '#6b8cae',
  goal: '#b8548f',
};

function colorOf(n: GraphNode): string {
  if (n.category === 'friend') return CATEGORY_COLORS.friend;
  if (n.about === 'self' || n.category === 'self') return CATEGORY_COLORS.self;
  return CATEGORY_COLORS[n.category] || '#9c8e7e';
}

export default function MemoryGraph() {
  const containerRef = useRef<HTMLDivElement>(null);
  const [stats, setStats] = useState<{
    nodes: number;
    links: number;
    self: number;
    user: number;
    friend?: number;
  } | null>(null);
  const [error, setError] = useState('');
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!mounted || !containerRef.current) return;
    let graph: any = null;

    (async () => {
      try {
        const res = await axios.get('/api/memories/graph', { params: { limit: 300 } });
        const { nodes, links, stats: s } = res.data as {
          nodes: GraphNode[];
          links: GraphLink[];
          stats: { nodes: number; links: number; self: number; user: number };
        };
        setStats(s);
        if (!nodes.length) {
          setError('Belum ada memori untuk divisualisasikan.');
          return;
        }

        const ForceGraph3D: any = (await import('3d-force-graph')).default;
        const el = containerRef.current!;
        graph = ForceGraph3D()(el)
          .graphData({ nodes: nodes.map((n) => ({ ...n, val: n.importance })), links })
          .nodeLabel((n: any) =>
            `${n.category === 'self' ? '🧠 ' : ''}${n.label} (importance ${n.importance})`
          )
          .nodeColor((n: any) => colorOf(n))
          .nodeVal((n: any) => Math.max(1, n.importance / 2))
          .linkColor(() => 'rgba(140, 120, 100, 0.35)')
          .linkOpacity(0.5)
          .linkWidth((l: any) => Math.max(0.5, (l.weight || 0.2) * 2))
          .backgroundColor('rgba(0,0,0,0)')
          .width(el.clientWidth)
          .height(520);

        // drag ringan + auto-rotate pelan (bisa dihentikan dengan drag)
        graph.d3Force('charge').strength(-60);
        graph.controls().autoRotate = true;
        graph.controls().autoRotateSpeed = 0.4;
        (graph as any).onEngineStop?.(() => {
          graph.zoomToFit(400, 40);
        });
      } catch (err: any) {
        console.error(err);
        setError(err?.response?.data?.error || err?.message || 'Gagal memuat graf memori');
      }
    })();

    return () => {
      try {
        graph?.pauseAnimation?.();
        if (containerRef.current) containerRef.current.innerHTML = '';
      } catch {
        /* ignore */
      }
    };
  }, [mounted]);

  return (
    <div>
      {stats && !error && (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
          <span className="pill-tag bg-cream-deep">{stats.nodes} node</span>
          <span className="pill-tag bg-cream-deep">{stats.links} koneksi</span>
          <span className="pill-tag bg-lavender-pale text-lavender-ink">tentang Nisa: {stats.self}</span>
          <span className="pill-tag bg-sage-pale text-sage-deep">tentang kamu: {stats.user}</span>
          {stats.friend ? (
            <span className="pill-tag bg-[#ccfbf1] text-[#0f766e]">👥 teman Nisa: {stats.friend}</span>
          ) : null}
          <span>• drag = rotasi • scroll = zoom • hover = baca memori</span>
        </div>
      )}
      {error ? (
        <div className="rounded-md bg-cream px-4 py-3 text-ink-soft">{error}</div>
      ) : (
        <div
          ref={containerRef}
          style={{ width: '100%', height: 520, borderRadius: 12, background: 'rgba(245,240,232,0.6)' }}
        />
      )}
    </div>
  );
}
