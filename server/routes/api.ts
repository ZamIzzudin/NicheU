import { Router, Request, Response, NextFunction } from 'express';
import path from 'path';
import { env } from '../config/env';
import { Database } from '../db/mongo';
import { ToolRegistry } from '../domain/tools/registry';
import { MemoryService } from '../domain/memory/service';
import { PersonaService } from '../domain/persona/service';
import { ScheduleService } from '../domain/schedule/service';
import { MoodService } from '../domain/mood/service';
import { ConversationService } from '../domain/conversation/service';
import { ReminderService } from '../domain/reminder/service';
import { UserStateService } from '../domain/state/service';
import { BotService } from '../domain/bots/service';
import { AgendaService } from '../domain/agenda/service';
import { TopicService } from '../domain/topics/service';
import { DramaService } from '../domain/drama/service';
import { AvailabilityService } from '../domain/availability/service';
import { WhatsAppBot } from '../integrations/whatsapp/bot';
import { Client } from '../core/client';
import { Memory, MoodLabel } from '../../shared/types';
import { buildClockContext, formatDateInTz, zonedDateTime } from '../utils/time';

export function createApiRouter(deps: {
  db: Database;
  tools: ToolRegistry;
  memoryService: MemoryService;
  personaService: PersonaService;
  scheduleService: ScheduleService;
  moodService: MoodService;
  conversationService: ConversationService;
  reminderService: ReminderService;
  botService: BotService;
  whatsappBot?: WhatsAppBot;
  client: Client;
  userStateService: UserStateService;
  agendaService: AgendaService;
  topicService: TopicService;
  dramaService: DramaService;
  availabilityService?: AvailabilityService;
}): Router {
  const router = Router();
  const {
    db,
    tools,
    memoryService,
    personaService,
    scheduleService,
    moodService,
    conversationService,
    reminderService,
    botService,
    whatsappBot,
    client,
    userStateService,
    agendaService,
    topicService,
    dramaService,
    availabilityService,
  } = deps;

  // Must match WhatsApp bot storage key (digits-only AUTHORIZED_PHONE)
  const userId = () => env.authorizedPhone;

  function requireToken(req: Request, res: Response, next: NextFunction) {
    if (req.method === 'GET') return next();
    const token = (req.headers['x-api-token'] as string) || (req.query.token as string);
    if (token && token === env.apiToken) return next();
    // Allow local no-token in simple personal mode if token default
    if (!req.headers['x-api-token'] && env.apiToken === 'niche-daily-local') return next();
    return res.status(401).json({ error: 'Unauthorized' });
  }

  router.use(requireToken);

  router.get('/health', async (_req, res) => {
    const mongoOk = await db.ping();
    const uid = userId();
    let personaCount = 0;
    let personaForUser = false;
    try {
      personaCount = await db.personas.countDocuments({});
      personaForUser = Boolean(await db.personas.findOne({ userId: uid }, { projection: { _id: 1 } }));
    } catch {
      // ignore
    }
    // Redact credentials; show host + db name only for debugging empty persona
    let mongoHost = '';
    let mongoDb = '';
    try {
      const u = new URL(env.mongodbUri.replace(/^mongodb(\+srv)?:\/\//, 'http://'));
      mongoHost = u.host;
      mongoDb = (u.pathname || '').replace(/^\//, '').split('?')[0] || '';
    } catch {
      mongoHost = 'unparsed';
    }
    const clock = buildClockContext();
    res.json({
      status: mongoOk && whatsappBot ? 'ok' : 'degraded',
      userId: uid,
      mongo: { ok: mongoOk, host: mongoHost, db: mongoDb },
      persona: { count: personaCount, forUser: personaForUser },
      clock: {
        timezone: clock.timezone,
        date: clock.date,
        time: clock.time,
        period: clock.periodLabel,
        longDate: clock.longDate,
        quietHours: clock.quietHours,
      },
      timestamp: new Date().toISOString(),
      gateway: {
        baseUrl: env.apiBaseUrl,
        model: env.apiModel,
        embeddingModel: env.embeddingModel,
      },
      search: {
        provider: 'camofox',
        camofoxUrl: env.camofoxUrl,
      },
      services: {
        mongodb: mongoOk ? 'connected' : 'disconnected',
        whatsapp: whatsappBot
          ? whatsappBot.isConnected()
            ? 'connected'
            : whatsappBot.getQRCode()
              ? 'connecting'
              : 'disconnected'
          : 'disabled',
        agent: client ? 'ready' : 'not ready',
      },
    });
  });

  // ===== User state (kondisi terkini user: lokasi/aktivitas/status) =====
  router.get('/state', async (_req, res) => {
    const uid = userId();
    try {
      const current = await userStateService.current(uid);
      const doc = await userStateService.getDoc(uid);
      res.json({
        current,
        history: (doc?.history || []).slice(-10).reverse(),
        contextBlock: userStateService.formatContext(current),
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || 'failed' });
    }
  });

  // Uji ekstraksi kondisi dari teks bebas (pipeline yang sama dengan chat WA).
  router.post('/state/extract', async (req, res) => {
    const uid = userId();
    const text = String(req.body?.text || '').trim();
    if (!text) {
      res.status(400).json({ error: 'text wajib diisi' });
      return;
    }
    try {
      const extracted = await memoryService.extract(uid, text);
      const entry = extracted.userStatus
        ? await userStateService.apply(uid, extracted.userStatus, text)
        : null;
      res.json({ userStatus: extracted.userStatus ?? null, applied: entry });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || 'failed' });
    }
  });

  // Tools
  router.get('/tools', (req, res) => {
    const category = req.query.category as string | undefined;
    const list = category
      ? tools.getToolsByCategory(category as any)
      : tools.getAllTools();
    res.json({ tools: list });
  });

  router.get('/tools/:id', async (req, res) => {
    const tool = tools.getById(req.params.id);
    if (!tool) return res.status(404).json({ error: 'Tool not found' });
    const executionHistory = await tools.getExecutionHistory(tool.id);
    res.json({ tool, executionHistory });
  });

  router.post('/tools', async (req, res) => {
    try {
      const { name, description, category, functionCode, parameters } = req.body;
      if (!name || !description || !functionCode) {
        return res.status(400).json({ error: 'Missing required fields' });
      }
      const tool = await tools.createTool({
        name,
        description,
        category: category || 'custom',
        functionCode,
        parameters: parameters || [],
        source: 'web_ui',
        enabled: true,
      });
      res.status(201).json({ tool });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  router.put('/tools/:id', async (req, res) => {
    try {
      const tool = await tools.updateTool(req.params.id, req.body);
      res.json({ tool });
    } catch (error: any) {
      res.status(404).json({ error: error.message });
    }
  });

  router.delete('/tools/:id', async (req, res) => {
    try {
      await tools.deleteTool(req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // Automation bots (manual, background, WA notify)
  router.get('/bots', async (_req, res) => {
    try {
      const includeDisabled = String(_req.query.include_disabled || '') === '1';
      const bots = await botService.list({ enabledOnly: !includeDisabled });
      res.json({ bots, catalog: botService.formatCatalog(bots) });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  router.post('/bots', async (req, res) => {
    try {
      const bot = await botService.upsert(req.body || {});
      res.status(201).json({ bot });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  router.put('/bots/:name', async (req, res) => {
    try {
      const existing = await botService.getByName(req.params.name);
      if (!existing) return res.status(404).json({ error: 'Bot not found' });
      const bot = await botService.upsert({
        ...existing,
        ...req.body,
        name: req.params.name,
        handler: req.body.handler || existing.handler,
        title: req.body.title || existing.title,
        description: req.body.description || existing.description,
      });
      res.json({ bot });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  router.post('/bots/:name/run', async (req, res) => {
    try {
      const uid = userId();
      const result = await botService.enqueueRun({
        userId: uid,
        botName: req.params.name,
        parameters: req.body?.parameters || req.body || {},
        triggerText: req.body?.triggerText,
      });
      res.json(result);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  router.get('/bots/runs', async (req, res) => {
    try {
      const uid = (req.query.userId as string) || userId();
      const status = (req.query.status as string) || 'all';
      const runs = await botService.listRuns(uid, { status: status as any });
      res.json({ runs });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get('/bots/runs/:id', async (req, res) => {
    try {
      const run = await botService.getRun(req.params.id);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      res.json({ run });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Reminders (ephemeral — not long-term memory)
  router.get('/reminders', async (req, res) => {
    try {
      const uid = (req.query.userId as string) || userId();
      const status = (req.query.status as string) || 'active';
      const reminders = await reminderService.list(uid, { status: status as any });
      res.json({
        reminders,
        context: reminderService.formatActiveContext(reminders),
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  router.post('/reminders', async (req, res) => {
    try {
      const uid = userId();
      const { text, when, dueAt } = req.body || {};
      if (!text) return res.status(400).json({ error: 'text required' });
      let reminder;
      if (dueAt) {
        reminder = await reminderService.create({
          userId: uid,
          text: String(text),
          dueAt: new Date(dueAt),
          rawWhen: when ? String(when) : undefined,
        });
      } else if (when) {
        reminder = await reminderService.createFromNatural({
          userId: uid,
          text: String(text),
          when: String(when),
        });
      } else {
        return res.status(400).json({ error: 'when or dueAt required' });
      }
      res.status(201).json({ reminder, confirm: reminderService.formatConfirm(reminder) });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  router.delete('/reminders/:id', async (req, res) => {
    try {
      const uid = userId();
      if (req.params.id === 'all') {
        const n = await reminderService.cancelAllPending(uid);
        return res.json({ success: true, cancelled: n });
      }
      const reminder = await reminderService.cancel(uid, req.params.id);
      if (!reminder) return res.status(404).json({ error: 'Not found' });
      res.json({ success: true, reminder });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // Memories — mendukung pagination (page/pageSize) dan pencarian
  router.get('/memories', async (req, res) => {
    try {
      const uid = (req.query.userId as string) || userId();
      const query = (req.query.query as string) || '';
      const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
      const pageSize = Math.min(50, Math.max(1, parseInt(String(req.query.pageSize || '10'), 10) || 10));
      const skip = (page - 1) * pageSize;

      let memories: Memory[] = [];
      let total = 0;

      if (query.trim()) {
        // Pencarian: ambil cukup hasil utk halaman ini; total diperkirakan via regex teks
        const fetched = await memoryService.search(uid, query, skip + pageSize);
        memories = fetched.slice(skip, skip + pageSize);
        // Escape regex — query dari UI bisa berisi karakter regex ([, (, *, ...)
        const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const terms = query
          .trim()
          .split(/\s+/)
          .slice(0, 4)
          .map((t) => escapeRegex(t))
          .filter(Boolean);
        total = terms.length
          ? await db.memories.countDocuments({
              userId: uid,
              content: { $regex: terms.join('|'), $options: 'i' },
            } as any)
          : await db.memories.countDocuments({ userId: uid });
      } else {
        total = await db.memories.countDocuments({ userId: uid });
        memories = await memoryService.recent(uid, pageSize, skip);
      }

      res.json({ memories, total, page, pageSize });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get('/memories/stats', async (req, res) => {
    try {
      const uid = (req.query.userId as string) || userId();
      const stats = await memoryService.stats(uid);
      res.json(stats);
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Recap konsolidasi memori malam ("tidur") per tanggal
  router.get('/memories/consolidations', async (_req, res) => {
    try {
      const uid = userId();
      const rows = await db.meta
        .find({ _id: { $regex: `^nightly_consolidate:${uid}:` } } as any)
        .sort({ _id: -1 })
        .limit(30)
        .toArray();
      const recaps = rows.map((r: any) => ({
        date: String(r._id).split(':').pop(),
        storedMemories: Number(r.value?.storedMemories) || 0,
        hygiene: r.value?.hygiene
          ? {
              removed: Number(r.value.hygiene.removed) || 0,
              merged: Number(r.value.hygiene.merged) || 0,
              clusters: Number(r.value.hygiene.clusters) || 0,
            }
          : undefined,
        at: r.value?.at ? new Date(r.value.at) : r.updatedAt,
      }));
      res.json({ recaps });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Day working-memory status (for dashboard / debug)
  router.get('/conversation/day', async (_req, res) => {
    try {
      const uid = userId();
      const state = await conversationService.getState(uid);
      const day = await conversationService.getDayContext(uid);
      res.json({
        userId: uid,
        conversationDate: day.conversationDate,
        messageCount: day.messages.length,
        daySummary: day.daySummary || null,
        previousDaySummary: day.previousDaySummary || null,
        lastConsolidatedDate: state?.lastConsolidatedDate || null,
        nightly: {
          enabled: env.enableNightlyConsolidate,
          hour: env.nightlyConsolidateHour,
          minute: env.nightlyConsolidateMinute,
          timezone: env.timezone,
        },
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Manual "sleep" (consolidate + clear day transcript + memory hygiene)
  router.post('/conversation/sleep', async (_req, res) => {
    try {
      const uid = userId();
      const result = await conversationService.sleepAndReset(uid);
      res.json({ success: true, ...result });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Run memory dedup/hygiene only (without clearing day chat)
  router.post('/memories/hygiene', async (_req, res) => {
    try {
      const uid = userId();
      const result = await memoryService.hygienizeMemories(uid);
      const stats = await memoryService.stats(uid);
      res.json({ success: true, hygiene: result, stats });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Persona
  router.get('/persona', async (_req, res) => {
    const uid = userId();
    const persona = await personaService.get(uid);
    // debug helpers: if empty, check these vs local Mongo documents
    res.json({
      persona,
      userId: uid,
      found: Boolean(persona),
    });
  });

  router.put('/persona', async (req, res) => {
    try {
      const persona = await personaService.update(userId(), req.body);
      res.json({ persona });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  // Schedule
  router.get('/schedule/today', async (_req, res) => {
    const uid = userId();
    const persona = await personaService.get(uid);
    const mood = await moodService.ensureToday(uid, persona);
    const schedule = await scheduleService.ensureToday(uid, persona, mood.current.label);
    res.json({
      schedule,
      context: scheduleService.formatTodayContext(schedule),
      mood: mood.current,
    });
  });

  // Mood
  router.get('/mood/today', async (_req, res) => {
    try {
      const uid = userId();
      const persona = await personaService.get(uid);
      const mood = await moodService.ensureToday(uid, persona);
      res.json({
        mood,
        context: moodService.formatContext(mood),
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  router.get('/mood/history', async (req, res) => {
    try {
      const days = req.query.days ? parseInt(String(req.query.days), 10) : 7;
      const history = await moodService.history(userId(), days);
      res.json({ history });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  router.put('/mood', async (req, res) => {
    try {
      const { label, valence, energy, note } = req.body || {};
      const mood = await moodService.setMood(userId(), {
        label: label as MoodLabel | undefined,
        valence: valence !== undefined ? Number(valence) : undefined,
        energy: energy !== undefined ? Number(energy) : undefined,
        note,
        source: 'manual',
      });
      res.json({
        mood,
        context: moodService.formatContext(mood),
      });
    } catch (error: any) {
      res.status(400).json({ error: error.message });
    }
  });

  router.post('/mood/regenerate', async (_req, res) => {
    try {
      const uid = userId();
      const persona = await personaService.get(uid);
      // Force new mood for today by deleting and regenerating
      const date = new Date().toLocaleDateString('en-CA', { timeZone: env.timezone });
      await db.moods.deleteOne({ userId: uid, date });
      const mood = await moodService.generateForDate(uid, date, persona);
      res.json({ mood, context: moodService.formatContext(mood) });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // WhatsApp — QR is generated by Baileys on backend; UI only renders it.
  // ================= KALENDER & AGENDA KEHIDUPAN NISA =================

  /** Kalender bulanan: jadwal harian tersimpan + mood + occurrence agenda. */
  router.get('/schedule/calendar', async (req, res) => {
    try {
      const uid = userId();
      const month = String(req.query.month || formatDateInTz().slice(0, 7));
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ error: 'month harus YYYY-MM' });
      }
      const [y, m] = month.split('-').map(Number);
      const first = new Date(y, m - 1, 1);
      const last = new Date(y, m, 0);
      const iso = (d: Date) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const from = iso(first);
      const to = iso(last);

      const [schedules, moods, occurrences, agendas, selfState] = await Promise.all([
        db.schedules.find({ userId: uid, date: { $gte: from, $lte: to } }).toArray(),
        db.moods.find({ userId: uid, date: { $gte: from, $lte: to } }).toArray(),
        agendaService.occurrencesInRange(uid, from, to),
        db.agendas
          .find({ userId: uid, status: { $ne: 'cancelled' } })
          .sort({ startAt: 1 })
          .toArray(),
        agendaService.getSelfState(uid),
      ]);

      res.json({
        month,
        schedules,
        moods: moods.map((dm) => ({
          date: dm.date,
          label: dm.current.label,
          emoji: dm.current.emoji,
          color: dm.current.color,
          note: dm.current.note,
        })),
        occurrences,
        agendas,
        selfState,
      });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  /** Agenda: tambah dari dashboard (mirip tool add_agenda). */
  router.post('/agenda', async (req, res) => {
    try {
      const uid = userId();
      const b = req.body || {};
      const title = String(b.title || '').trim();
      if (!title) return res.status(400).json({ error: 'title wajib' });

      const startAt = agendaService.parseNaturalDate(String(b.date || ''));
      if (!startAt) return res.status(400).json({ error: 'date tidak dikenali' });
      const startTime = String(b.start_time || '19:30');
      const [h, m] = startTime.split(':').map(Number);
      startAt.setHours(Number.isFinite(h) ? h : 19, Number.isFinite(m) ? m : 30, 0, 0);
      const duration = agendaService.parseDurationMinutes(String(b.duration || ''), 120);
      const endAt = new Date(startAt.getTime() + duration * 60_000);

      const recurrence = agendaService.parseRecurrence(String(b.repeat || ''), startAt.getDay());
      const event = await agendaService.create({
        userId: uid,
        title,
        category: b.category,
        description: b.note ? String(b.note) : undefined,
        startAt,
        endAt,
        recurrence,
        fixed: b.fixed === undefined ? true : Boolean(b.fixed),
        tentative: Boolean(b.tentative),
        source: 'user',
      });
      res.json({ event });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.get('/agenda', async (_req, res) => {
    try {
      const uid = userId();
      const today = formatDateInTz();
      const [upcoming, selfState] = await Promise.all([
        agendaService.occurrencesInRange(uid, today, addDaysISO(today, 60)),
        agendaService.getSelfState(uid),
      ]);
      res.json({ upcoming, selfState });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.delete('/agenda/:id', async (req, res) => {
    const ok = await agendaService.cancel(userId(), String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Tidak ditemukan / sudah selesai' });
    res.json({ ok: true });
  });

  /** Graf memori 3D — node + edge (cosine embedding). */
  router.get('/memories/graph', async (req, res) => {
    try {
      const uid = userId();
      const limit = Math.min(400, Math.max(20, Number(req.query.limit) || 250));
      const memories = await db.memories
        .find({ userId: uid })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();

      const nodes = memories.map((mem) => ({
        id: String(mem._id),
        label: (mem.content || '').slice(0, 90),
        category: mem.category,
        importance: mem.importance,
        about:
          mem.category === 'self' ||
          mem.category === 'friend' ||
          mem.metadata?.about === 'self'
            ? 'self'
            : 'user',
        createdAt: mem.createdAt,
      }));

      // Edge: cosine similarity antar embedding (> threshold) + token overlap fallback
      const links: Array<{ source: string; target: string; weight: number }> = [];
      const withEmb = memories.filter((m) => m.embedding?.length);
      const COS_THRESHOLD = 0.5;
      for (let i = 0; i < withEmb.length; i++) {
        for (let j = i + 1; j < withEmb.length; j++) {
          const w = cosine(withEmb[i].embedding!, withEmb[j].embedding!);
          if (w >= COS_THRESHOLD) {
            links.push({
              source: String(withEmb[i]._id),
              target: String(withEmb[j]._id),
              weight: Math.round(w * 100) / 100,
            });
          }
        }
      }
      // Fallback tanpa embedding: kategori sama + token overlap kata Indonesia
      const noEmb = memories.filter((m) => !m.embedding?.length);
      for (let i = 0; i < noEmb.length; i++) {
        for (let j = i + 1; j < noEmb.length; j++) {
          if (noEmb[i].category !== noEmb[j].category) continue;
          const w = jaccard(noEmb[i].content, noEmb[j].content);
          if (w >= 0.25) {
            links.push({
              source: String(noEmb[i]._id),
              target: String(noEmb[j]._id),
              weight: Math.round(w * 100) / 100,
            });
          }
        }
      }

      res.json({
        nodes,
        links: links.slice(0, 3000),
        stats: {
          nodes: nodes.length,
          links: links.length,
          self: nodes.filter((n) => n.about === 'self' && n.category !== 'friend').length,
          user: nodes.filter((n) => n.about === 'user').length,
          friend: nodes.filter((n) => n.category === 'friend').length,
        },
      });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.get('/topics', async (_req, res) => {
    try {
      const topics = await topicService.recent(userId(), 12);
      res.json({ topics });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  // ===== DRAMA ENGINE — peristiwa hidup & arc =====
  router.get('/life/events', async (req, res) => {
    try {
      const status = req.query.status ? String(req.query.status) : undefined;
      const events = await dramaService.list(userId(), status);
      res.json({ events });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.post('/life/events', async (req, res) => {
    try {
      const { title, description, category, intensity, expires_in_days } = req.body || {};
      if (!title || !String(title).trim()) {
        res.status(400).json({ error: 'title wajib diisi' });
        return;
      }
      const ev = await dramaService.create(userId(), {
        title: String(title).trim().slice(0, 120),
        description: description ? String(description).slice(0, 400) : undefined,
        category: String(category || 'lainnya') as any,
        intensity: String(intensity || 'mild') as any,
        source: 'manual',
        expiresInDays: Number(expires_in_days) || 3,
      });
      res.json({ success: true, event: ev });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.post('/life/events/:id/resolve', async (req, res) => {
    try {
      const outcome = String(req.body?.outcome || 'Selesai — berjalan baik.').slice(0, 300);
      const ev = await dramaService.resolve(req.params.id, outcome, 'manual');
      if (!ev) {
        res.status(404).json({ error: 'Peristiwa tidak ditemukan' });
        return;
      }
      res.json({ success: true, event: ev });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.get('/stats', async (_req, res) => {
    try {
      const uid = userId();
      const now = new Date();
      const todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      const weekAgo = new Date(now.getTime() - 7 * 86400_000);

      const [proactiveToday, proactiveWeek, lifeWeek, moods, memories, lifeAll, personaDoc] = await Promise.all([
        db.proactive.countDocuments({ userId: uid, status: 'sent', sentAt: { $gte: todayStart } }),
        db.proactive.find({ userId: uid, status: 'sent', sentAt: { $gte: weekAgo } }).sort({ sentAt: -1 }).limit(60).toArray(),
        db.lifeEvents.find({ userId: uid, createdAt: { $gte: weekAgo } }).toArray(),
        db.moods.find({ userId: uid, date: { $gte: formatDateInTz(weekAgo) } }).sort({ date: 1 }).toArray(),
        db.memories.countDocuments({ userId: uid }),
        db.lifeEvents.find({ userId: uid }).toArray(),
        db.personas.findOne({ userId: uid }).catch(() => null),
      ]);

      const byType: Record<string, number> = {};
      for (const p of proactiveWeek) byType[p.type] = (byType[p.type] || 0) + 1;

      const discussed = lifeWeek.filter((e) => e.status === 'resolved').length;
      const berlalu = lifeWeek.filter((e) => e.status === 'expired').length;
      const masih = lifeAll.filter((e) => e.status === 'pending' || e.status === 'active').length;

      res.json({
        proactiveToday,
        proactiveWeek: proactiveWeek.length,
        byType,
        lifeWeekCreated: lifeWeek.length,
        lifeDiscussed: discussed,
        lifeBerlalu: berlalu,
        lifeActive: masih,
        memories,
        moodTrend: moods.map((m) => ({
          date: m.date,
          label: m.current?.label,
          valence: m.current?.valence,
          emoji: m.current?.emoji,
        })),
        friends: (personaDoc?.selfProfile?.friends || []).map((f: any) => ({
          name: f.name,
          nickname: f.nickname,
          relationship: f.relationship,
          background: f.background || f.note || '',
          origin: f.origin || '',
          generated: !!f.generated,
          birthday: f.birthday || '',
        })),
      });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.get('/availability', async (_req, res) => {
    try {
      if (!availabilityService) return res.json({ status: 'free', reason: 'unknown', queued: null });
      res.json(await availabilityService.statusFor(userId()));
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.get('/life/arc', async (_req, res) => {
    try {
      const persona = await personaService.get(userId());
      const arc = await dramaService.arcSummary(userId(), persona);
      const active = await dramaService.list(userId(), 'pending');
      const current = await dramaService.list(userId(), 'active');
      res.json({ ...arc, activeEvents: [...current, ...active].slice(0, 8) });
    } catch (error) {
      res.status(500).json({ error: (error as Error).message });
    }
  });

  router.get('/whatsapp/qr', (_req, res) => {
    if (!whatsappBot) {
      res.json({ qr: null, connected: false, status: 'disabled', qrUpdatedAt: null, lastError: null });
      return;
    }
    const status = whatsappBot.getStatus();
    res.json({
      qr: whatsappBot.getQRCode(),
      connected: status.connected,
      status: status.status,
      qrUpdatedAt: status.qrUpdatedAt,
      lastError: status.lastError,
    });
  });

  router.get('/whatsapp/status', (_req, res) => {
    if (!whatsappBot) {
      res.json({ connected: false, status: 'disabled', qrUpdatedAt: null, lastError: null });
      return;
    }
    res.json(whatsappBot.getStatus());
  });

  router.post('/whatsapp/restart', async (_req, res) => {
    try {
      if (!whatsappBot) return res.status(400).json({ error: 'WhatsApp bot disabled' });
      await whatsappBot.restartPairing(true);
      res.json({
        success: true,
        message: 'Pairing restarted. Wait for QR, then scan from Web UI.',
        status: whatsappBot.getStatus(),
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to restart pairing' });
    }
  });

  // Import session pairing (dari folder whatsapp_auth lokal) tanpa scan QR.
  // Body: { files: { "<nama>.json": "<base64>" } }
  router.post('/whatsapp/session', async (req, res) => {
    try {
      const files = req.body?.files;
      if (!whatsappBot) return res.status(400).json({ error: 'WhatsApp bot disabled' });
      if (!files || typeof files !== 'object' || Array.isArray(files)) {
        return res.status(400).json({
          error: 'Body harus berupa { files: { "nama.json": "<base64>" } }',
        });
      }
      const entries = Object.entries(files);
      if (!entries.length) {
        return res.status(400).json({ error: 'files kosong' });
      }
      if (entries.length > 300) {
        return res.status(400).json({ error: 'Terlalu banyak file (max 300)' });
      }
      for (const [name, b64] of entries) {
        if (
          typeof name !== 'string' ||
          path.basename(name) !== name ||
          !name.endsWith('.json')
        ) {
          return res.status(400).json({ error: `Nama file tidak valid: ${name}` });
        }
        if (typeof b64 !== 'string' || !b64) {
          return res.status(400).json({ error: `Isi file tidak valid: ${name}` });
        }
      }
      const result = await whatsappBot.importSession(files);
      res.json({
        success: true,
        imported: result.imported,
        message:
          'Session diimport. Bot mencoba connect dengan creds lama (tanpa QR). Cek /api/whatsapp/status.',
        status: whatsappBot.getStatus(),
      });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to import session' });
    }
  });

  return router;
}

// ================= helpers graf memori =================

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function jaccard(a: string, b: string): number {
  const stop = new Set([
    'dan', 'yang', 'di', 'ke', 'dari', 'untuk', 'aku', 'saya', 'dia', 'kamu',
    'itu', 'ini', 'ada', 'gak', 'nggak', 'banget', 'kalau', 'kalo', 'sama',
  ]);
  const tok = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .split(/[^a-z0-9\u00c0-\u024f]+/)
        .filter((w) => w.length > 2 && !stop.has(w))
    );
  const A = tok(a || '');
  const B = tok(b || '');
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

function addDaysISO(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days, 12, 0, 0);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}
