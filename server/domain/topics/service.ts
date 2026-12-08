import { PersonaProfile, TopicEntry } from '../../../shared/types';
import { Client } from '../../core/client';
import { Database } from '../../db/mongo';
import { runCamofoxSearch } from '../../integrations/search/camofox';
import { AgendaService } from '../agenda/service';
import { DailySchedule } from '../../../shared/types';
import { formatDateInTz } from '../../utils/time';

/**
 * Pencarian topik latar untuk bahan obrolan Nisa — BERBASIS JADWAL,
 * bukan cron kaku: hanya jalan kalau hari itu dia punya ruang napas
 * (aktivitas santai/cafe/baca/nonton/weekend) dan tidak terlalu sering.
 * Hasil → koleksi `topics` → dipakai compose proaktif & tool get_topics.
 */
export class TopicService {
  constructor(
    private db: Database,
    private client: Client,
    private agendaService: AgendaService
  ) {}

  /** Dipanggil scheduler tiap tick — idempotent per hari. */
  async maybeRunToday(userId: string, persona: PersonaProfile | null, schedule: DailySchedule): Promise<boolean> {
    try {
      const interests = persona?.selfProfile?.interests || [];
      if (!interests.length) return false;

      // Hanya kalau hari ini ada ruang santai di jadwalnya
      if (!this.hasBreathingRoom(schedule)) return false;

      // Idempotent: sudah jalan hari ini?
      const today = formatDateInTz();
      const ranToday = await this.db.topics.countDocuments({
        userId,
        createdAt: { $gte: new Date(`${today}T00:00:00`) },
      });
      if (ranToday > 0) return false;

      // Ritme manusiawi: kalau kemarin sudah cari, 65% skip hari ini
      const last = await this.db.topics.find({ userId }).sort({ createdAt: -1 }).limit(1).toArray();
      if (last.length) {
        const lastDay = formatDateInTz(last[0].createdAt);
        const yesterday = formatDateInTz(new Date(Date.now() - 24 * 60 * 60 * 1000));
        if (lastDay === yesterday && Math.random() < 0.65) return false;
      }

      await this.runSearch(userId, interests, persona);
      return true;
    } catch (error) {
      console.warn('[topics] maybeRunToday failed:', (error as Error).message);
      return false;
    }
  }

  /** Hari ada ruang: weekend, atau ada aktivitas santai/fleksibel. */
  private hasBreathingRoom(schedule: DailySchedule): boolean {
    const weekday = new Date().getDay();
    if (weekday === 0 || weekday === 6) return true;
    return schedule.activities.some((a) => {
      const t = `${a.title} ${a.description || ''}`.toLowerCase();
      const relaxed = /santai|rebahan|cafe|kopi|baca|buku|nonton|drakor|musik|jalan|olahraga|waktu bebas|me time/.test(t);
      return relaxed && a.flexible !== false;
    });
  }

  private async runSearch(userId: string, interests: string[], persona: PersonaProfile | null): Promise<void> {
    // Rotasi minat dengan sedikit acak
    const count = await this.db.topics.countDocuments({ userId });
    const idx = (count + Math.floor(Math.random() * 2)) % interests.length;
    const interest = interests[idx];

    const query = `${interest} berita terbaru update`;
    console.log(`🔍 [topics] background search: "${query}"`);

    const search = await runCamofoxSearch({ query, limit: 5, userId });
    if (!search.ok || !search.results.length) {
      console.warn(`[topics] search tidak memberi hasil (engine=${search.engine})`);
      return;
    }

    // LLM pilih & rangkas 1-2 topik yang enak dibahas (bahasa chat cewek)
    const rawResults = search.results
      .slice(0, 5)
      .map((r, i) => `${i + 1}. ${r.title}\n   ${String(r.snippet || '').slice(0, 220)}\n   ${r.url}`)
      .join('\n');

    const result = await this.client.chat(
      [
        {
          role: 'system',
          content: `Pilih 1-2 topik dari hasil pencarian yang paling menarik untuk dibicarakan santai oleh seorang cewek Indonesia (musisi, suka musik & buku & drakor) dengan pacarnya lewat WhatsApp.
Return ONLY JSON:
{"topics":[{"title":"...","snippet":"1-2 kalimat ringkas gaya manusia, Indonesia, untuk dijadikan bahan obrolan","url":"..."}]}
Rules:
- snippet bukan kutipan mentah — tulis ulang dengan suara sendiri, natural, ada rasa penasaran.
- Hindari topik politik/konten berat.
- Kalau tidak ada yang menarik, topics kosong.`,
        },
        {
          role: 'user',
          content: `Minat sumber: ${interest}
Persona: ${persona?.name || 'Nisa'}
Hasil pencarian "${query}":
${rawResults}`,
        },
      ],
      { temperature: 0.7, responseFormat: { type: 'json_object' } }
    );

    try {
      const parsed = JSON.parse(this.cleanJson(result.content));
      const topics = Array.isArray(parsed.topics) ? parsed.topics : [];
      for (const t of topics.slice(0, 2)) {
        if (!t?.title) continue;
        const entry: TopicEntry = {
          userId,
          interest,
          title: String(t.title).slice(0, 160),
          snippet: String(t.snippet || '').slice(0, 500),
          url: t.url ? String(t.url).slice(0, 300) : undefined,
          createdAt: new Date(),
        };
        await this.db.topics.insertOne(entry as any);
        console.log(`📰 [topics] + "${entry.title}"`);
      }
    } catch (error) {
      console.warn('[topics] LLM summary failed:', (error as Error).message);
    }
  }

  async recent(userId: string, limit = 6): Promise<TopicEntry[]> {
    return this.db.topics.find({ userId }).sort({ createdAt: -1 }).limit(limit).toArray();
  }

  async markUsed(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const { ObjectId } = require('mongodb');
    try {
      await this.db.topics.updateMany(
        { _id: { $in: ids.map((i) => new ObjectId(i)) } },
        { $set: { usedInChatAt: new Date() } }
      );
    } catch {
      /* ignore */
    }
  }

  /** Topik segar yang belum dipakai — untuk konteks compose proaktif. */
  async freshTopic(userId: string): Promise<TopicEntry | null> {
    const cutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    return (
      (await this.db.topics.findOne({ userId, usedInChatAt: { $exists: false }, createdAt: { $gte: cutoff } })) ||
      null
    );
  }

  private cleanJson(text: string): string {
    const trimmed = text.trim();
    if (trimmed.startsWith('```')) {
      return trimmed.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    }
    return trimmed;
  }
}
