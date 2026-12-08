import { Collection, Db, MongoClient } from 'mongodb';
import {
  AgendaEvent,
  AutomationBot,
  BotRun,
  ConversationState,
  DailyMood,
  DailySchedule,
  LifeEvent,
  Memory,
  PendingReply,
  CycleState,
  PersonaProfile,
  ProactiveMessage,
  Reminder,
  SelfState,
  Tool,
  ToolExecution,
  TopicEntry,
  UserState,
} from '../../shared/types';
import { env } from '../config/env';

export class Database {
  private client: MongoClient;
  private db!: Db;

  memories!: Collection<Memory>;
  tools!: Collection<Tool>;
  toolExecutions!: Collection<ToolExecution>;
  personas!: Collection<PersonaProfile>;
  schedules!: Collection<DailySchedule>;
  proactive!: Collection<ProactiveMessage>;
  conversations!: Collection<ConversationState>;
  moods!: Collection<DailyMood>;
  reminders!: Collection<Reminder>;
  bots!: Collection<AutomationBot>;
  userStates!: Collection<UserState>;
  botRuns!: Collection<BotRun>;
  meta!: Collection<{ _id: string; value: unknown; updatedAt: Date }>;
  agendas!: Collection<AgendaEvent>;
  selfStates!: Collection<SelfState>;
  topics!: Collection<TopicEntry>;
  lifeEvents!: Collection<LifeEvent>;
  pendingReplies!: Collection<PendingReply>;
  cycleStates!: Collection<CycleState>;

  constructor(uri = env.mongodbUri) {
    this.client = new MongoClient(uri);
  }

  async connect(): Promise<void> {
    await this.client.connect();
    this.db = this.client.db();

    this.memories = this.db.collection<Memory>('memories');
    this.tools = this.db.collection<Tool>('tools');
    this.toolExecutions = this.db.collection<ToolExecution>('tool_executions');
    this.personas = this.db.collection<PersonaProfile>('personas');
    this.schedules = this.db.collection<DailySchedule>('daily_schedules');
    this.proactive = this.db.collection<ProactiveMessage>('proactive_messages');
    this.conversations = this.db.collection<ConversationState>('conversations');
    this.moods = this.db.collection<DailyMood>('daily_moods');
    this.reminders = this.db.collection<Reminder>('reminders');
    this.bots = this.db.collection<AutomationBot>('bots');
    this.userStates = this.db.collection<UserState>('user_states');
    this.botRuns = this.db.collection<BotRun>('bot_runs');
    this.meta = this.db.collection('meta');
    this.agendas = this.db.collection<AgendaEvent>('agenda_events');
    this.selfStates = this.db.collection<SelfState>('self_states');
    this.topics = this.db.collection<TopicEntry>('topics');
    this.lifeEvents = this.db.collection<LifeEvent>('life_events');
    this.pendingReplies = this.db.collection<PendingReply>('pending_replies');
    this.cycleStates = this.db.collection<CycleState>('cycle_states');

    await Promise.all([
      this.memories.createIndex({ userId: 1, createdAt: -1 }),
      this.memories.createIndex({ userId: 1, category: 1 }),
      this.memories.createIndex({ userId: 1, content: 1 }),
      this.agendas.createIndex({ userId: 1, startAt: 1 }),
      this.agendas.createIndex({ userId: 1, category: 1 }),
      this.selfStates.createIndex({ userId: 1 }, { unique: true }),
      this.topics.createIndex({ userId: 1, createdAt: -1 }),
      this.lifeEvents.createIndex({ userId: 1, status: 1, triggerAt: -1 }),
      this.lifeEvents.createIndex({ userId: 1, dedupKey: 1 }, { sparse: true }),
      this.pendingReplies.createIndex({ userId: 1, status: 1, dueAt: 1 }),
      this.tools.createIndex({ name: 1 }, { unique: true }),
      this.tools.createIndex({ enabled: 1 }),
      this.toolExecutions.createIndex({ toolId: 1, timestamp: -1 }),
      this.personas.createIndex({ userId: 1 }, { unique: true }),
      this.schedules.createIndex({ userId: 1, date: 1 }, { unique: true }),
      this.proactive.createIndex({ userId: 1, status: 1, dueAt: 1 }),
      this.conversations.createIndex({ userId: 1 }, { unique: true }),
      this.moods.createIndex({ userId: 1, date: 1 }, { unique: true }),
      this.moods.createIndex({ userId: 1, updatedAt: -1 }),
      this.reminders.createIndex({ id: 1 }, { unique: true }),
      this.userStates.createIndex({ userId: 1 }, { unique: true }),
      this.reminders.createIndex({ userId: 1, status: 1, dueAt: 1 }),
      this.reminders.createIndex({ status: 1, dueAt: 1 }),
      this.reminders.createIndex({ userId: 1, updatedAt: -1 }),
      this.bots.createIndex({ name: 1 }, { unique: true }),
      this.bots.createIndex({ id: 1 }, { unique: true }),
      this.bots.createIndex({ enabled: 1 }),
      this.botRuns.createIndex({ id: 1 }, { unique: true }),
      this.botRuns.createIndex({ userId: 1, status: 1, createdAt: -1 }),
      this.botRuns.createIndex({ status: 1, createdAt: 1 }),
      this.botRuns.createIndex({ botName: 1, createdAt: -1 }),
    ]);
  }

  async ping(): Promise<boolean> {
    try {
      await this.db.command({ ping: 1 });
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
