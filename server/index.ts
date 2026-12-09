import express from 'express';
import cors from 'cors';
import { env } from './config/env';
import { Database } from './db/mongo';
import { Client } from './core/client';
import { ToolRegistry } from './domain/tools/registry';
import { MemoryService } from './domain/memory/service';
import { PersonaService } from './domain/persona/service';
import { ScheduleService } from './domain/schedule/service';
import { ConversationService } from './domain/conversation/service';
import { ProactiveService } from './domain/proactive/service';
import { MoodService } from './domain/mood/service';
import { ReminderService } from './domain/reminder/service';
import { BotService } from './domain/bots/service';
import { UserStateService } from './domain/state/service';
import { AgendaService } from './domain/agenda/service';
import { TopicService } from './domain/topics/service';
import { DramaService } from './domain/drama/service';
import { AvailabilityService } from './domain/availability/service';
import { formatTimeInTz } from './utils/time';
import { WeatherService } from './domain/weather/service';
import { CycleService } from './domain/cycle/service';
import { WhatsAppBot } from './integrations/whatsapp/bot';
import { JobScheduler } from './jobs/scheduler';
import { createApiRouter } from './routes/api';

async function main() {
  console.log('🚀 Starting Niche Daily...\n');

  const db = new Database(env.mongodbUri);
  console.log('📦 Connecting to MongoDB...');
  await db.connect();
  console.log('✓ MongoDB connected\n');

  const client = new Client({
    name: env.apiModel,
    base_url: env.apiBaseUrl,
    api_key: env.apiKey,
  });
  console.log('🤖 Agent client ready');
  console.log(`  Gateway: ${env.apiBaseUrl}`);
  console.log(`  Model: ${env.apiModel}\n`);

  // Klien khusus generate jadwal — tugas terstruktur yang sensitif kualitas
  // model (jadwal buruk merusak seluruh hidup hari itu).
  const scheduleClient =
    env.scheduleModel !== env.apiModel
      ? new Client({ name: env.scheduleModel, base_url: env.apiBaseUrl, api_key: env.apiKey })
      : client;
  if (scheduleClient !== client) {
    console.log(`📅 Jadwal pakai model terpisah: ${env.scheduleModel}\n`);
  }

  const tools = new ToolRegistry(db);
  await tools.init();
  console.log(`🔧 Tools loaded (${tools.getAllTools().length})\n`);

  const memoryService = new MemoryService(db, client);
  const personaService = new PersonaService(db, client);
  const agendaService = new AgendaService(db);
  const topicService = new TopicService(db, client, agendaService);
  const cycleService = new CycleService(db);
  const moodService = new MoodService(db, client, cycleService);
  const dramaService = new DramaService(db, moodService, client);
  const availabilityService = new AvailabilityService(db);
  const weatherService = new WeatherService();
  const scheduleService = new ScheduleService(db, scheduleClient, agendaService, memoryService, cycleService);
  const conversationService = new ConversationService(db, client, memoryService);
  const reminderService = new ReminderService(db, client);
  const userStateService = new UserStateService(db);
  const botService = new BotService(db);
  await botService.ensureDemoBots();
  const proactiveService = new ProactiveService(
    db,
    client,
    scheduleService,
    moodService,
    conversationService,
    memoryService,
    userStateService,
    topicService,
    dramaService,
    availabilityService,
    weatherService,
    cycleService
  );
  await proactiveService.init();
  console.log('✓ Proactive service ready\n');
  console.log(
    `🧠 Day memory: max ${env.dayHistoryMaxMessages || env.historyMaxMessages} turns/day; nightly sleep ${String(env.nightlyConsolidateHour).padStart(2, '0')}:${String(env.nightlyConsolidateMinute).padStart(2, '0')} ${env.timezone}`
  );
  console.log('⏰ Reminder collection ready (ephemeral, not long-term memory)');
  console.log('🤖 Automation bots ready (manual, background + WA notify)');
  {
    console.log(`🔎 Search provider: camofox (${env.camofoxUrl})`);
    if (!env.camofoxAccessKey) {
      console.warn('  ⚠ CAMOFOX_ACCESS_KEY kosong — aman di network internal, tapi set kalau camofox diproteksi.\n');
    } else {
      console.log('\n');
    }
  }

  tools.setContext({
    memoryService,
    scheduleService,
    personaService,
    moodService,
    reminderService,
    botService,
    agendaService,
    topicsService: topicService,
    dramaService,
  });

  let whatsappBot: WhatsAppBot | null = null;
  if (env.enableWhatsapp) {
    console.log('📱 Starting WhatsApp bot...');
    whatsappBot = new WhatsAppBot(
      client,
      tools,
      memoryService,
      personaService,
      scheduleService,
      conversationService,
      proactiveService,
      moodService,
      reminderService,
      userStateService,
      agendaService,
      topicService,
      dramaService,
      availabilityService,
      weatherService,
      cycleService
    );
    await whatsappBot.start();
    console.log('✓ WhatsApp bot started\n');
  } else {
    console.log('📵 WhatsApp bot DISABLED (ENABLE_WHATSAPP=false) — mode API/web only\n');
  }

  const sendOutbound = async (userId: string, text: string) => {
    if (!whatsappBot || !whatsappBot.isConnected()) return;
    await whatsappBot.sendToUser(userId, text);
    console.log(`📤 Outbound -> ${userId}: ${text.slice(0, 80)}...`);
    // Semua pesan yang Nisa kirim SENDIRI (proaktif, follow-up topik,
    // reminder, hasil bot background) ikut masuk rekap berjalan — ingatan
    // hari ini jadi DUA ARAH: giliran user & inisiatif Nisa.
    conversationService
      .updateRecap(userId, {
        userText: '',
        assistantReply: text,
        clockLabel: formatTimeInTz(new Date(), env.timezone),
      })
      .catch(() => null);
  };

  botService.setNotify(async (userId, text) => {
    await sendOutbound(userId, text);
  });

  // Simpan hasil bot (mis. hasil pencarian, sukses/gagal) ke transcript hari ini
  // supaya agent ingat pekerjaan background sudah selesai saat membaca memori hari ini.
  botService.setOnRunFinished(async (run, outcome) => {
    try {
      if (run.userId && outcome.text && outcome.text.trim()) {
        await conversationService.appendAssistantMessage(run.userId, outcome.text);
        console.log(`🧠 Bot outcome saved to day transcript (${run.botName}:${run.status})`);
      }
    } catch (error) {
      console.warn('[bot] persist run outcome failed:', (error as Error)?.message || error);
    }
  });

  // Resume any queued bot runs after restart
  botService.processQueue().catch((err) => console.warn('Bot queue resume:', err));

  const scheduler = new JobScheduler(
    db,
    personaService,
    scheduleService,
    proactiveService,
    moodService,
    conversationService,
    reminderService,
    botService,
    sendOutbound,
    () => env.authorizedPhone.replace(/\D/g, ''),
    agendaService,
    topicService,
    dramaService,
    availabilityService,
    // Antrean balasan diproses lewat pipeline bot lengkap (pamit, mood,
    // drama, tools) — hanya jika WhatsApp aktif; tanpa WA tidak ada yang
    // mengirim, jadi antrean dibiarkan menunggu.
    whatsappBot
      ? (userId, texts, lateContext) => whatsappBot.processQueuedReply(userId, texts, lateContext)
      : undefined,
    cycleService
  );
  scheduler.start();

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  const router = createApiRouter({
      db,
      tools,
      memoryService,
      personaService,
      scheduleService,
      moodService,
      conversationService,
      reminderService,
      botService,
      whatsappBot: whatsappBot ?? undefined,
      client,
      userStateService,
      agendaService,
      topicService,
      dramaService,
      availabilityService,
    });
  app.use('/api', router);

  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('API Error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  const server = app.listen(env.port, '0.0.0.0', () => {
    console.log('═════════════════════════════════════════════════════');
    console.log(`  🌐 API Server http://0.0.0.0:${env.port}`);
    console.log(`  🖥  Web UI     http://0.0.0.0:${env.webPort}`);
    console.log('═════════════════════════════════════════════════════\n');
  });

  const shutdown = async () => {
    console.log('\n🛑 Shutting down...');
    scheduler.stop();
    server.close();
    if (whatsappBot) await whatsappBot.disconnect();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
