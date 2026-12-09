import makeWASocket, {
  WASocket,
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  downloadMediaMessage,
} from '@whiskeysockets/baileys';
// Proxy agents dimuat via require runtime: paket modern (exports-only) tidak
// kompatibel dengan moduleResolution "node", tapi jalan normal di output CommonJS.
const { HttpsProxyAgent } = require('https-proxy-agent') as {
  HttpsProxyAgent: new (url: string) => any;
};
const { SocksProxyAgent } = require('socks-proxy-agent') as {
  SocksProxyAgent: new (url: string) => any;
};

/**
 * Versi WA web terkini (known-good). WhatsApp MENOLAK versi client stale
 * dengan "Connection Failure" saat handshake. URL fetch version upstream
 * Baileys sudah mati (404), jadi fallback ini WAJIB fresh — ambil dari
 * baileys-version baked @whiskeysockets/baileys terbaru saat release.
 */
const RECENT_WA_VERSION: [number, number, number] = [2, 3000, 1056491763];

/** Reference pesan WA masuk — dipakai untuk quote-reply outbound (bot ↔ user). */
interface MessageRef {
  key: any;
  message: any;
  kind: 'text' | 'image' | 'document' | 'other';
  text?: string;
  quotedContext: string | null;
  /** Berapa lama sejak pesan user SEBELUM ini (ms). Infinity = pesan pertama/boot. */
  quietGapMs: number;
}

/**
 * Satu pesan user dalam buffer bubble — disimpan KRONOLOGIS (urutan kedatangan).
 * Merge lama memisahkan per tipe (quotes → texts → docs → images) sehingga
 * agent melihat urutan pesan yang teracak & pairing quote↔teks-balasannya hilang
 * → balasan Nisa tidak mengikuti urutan obrolan.
 */
interface UserBubblePart {
  kind: 'text' | 'image' | 'document' | 'quote';
  /** Konten utama: teks / deskripsi foto / isi dokumen / konteks quote */
  content: string;
  /** Caption (foto/dokumen) atau teks balasan (pesan quote) — bisa kosong */
  text: string;
  /** Konteks quote bila user me-reply (menyatu dengan part ini) */
  quoteContext: string;
}
import pino from 'pino';
import { Boom } from '@hapi/boom';
import fs from 'fs';
import path from 'path';
import qrCodeTerminal from 'qrcode-terminal';
import { Client } from '../../core/client';
import { runAgentTurn } from '../../core/agent';
import { Message } from '../../core/types';
import { MemoryService } from '../../domain/memory/service';
import { ToolRegistry } from '../../domain/tools/registry';
import { PersonaService } from '../../domain/persona/service';
import { ScheduleService } from '../../domain/schedule/service';
import { ConversationService } from '../../domain/conversation/service';
import { ProactiveService } from '../../domain/proactive/service';
import { MoodService } from '../../domain/mood/service';
import { ReminderService } from '../../domain/reminder/service';
import { UserStateService } from '../../domain/state/service';
import { AgendaService } from '../../domain/agenda/service';
import { TopicService } from '../../domain/topics/service';
import { DramaService } from '../../domain/drama/service';
import { AvailabilityService } from '../../domain/availability/service';
import { WeatherService } from '../../domain/weather/service';
import type { CycleContext } from '../../../shared/types';
import { sanitizeEmojis } from '../../utils/emoji';
import { env } from '../../config/env';
import { extractDocumentText } from '../../utils/documents';
import { buildClockContext, formatTimeInTz } from '../../utils/time';

export type WaConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'qr'
  | 'connected'
  | 'logged_out'
  | 'error';

export class WhatsAppBot {
  private socket: WASocket | null = null;
  private logger = pino({ level: 'silent' });
  // Digits-only — must match API persona/memory userId
  private authorizedPhone = env.authorizedPhone.replace(/\D/g, '');
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 8;
  private currentQRCode: string | null = null;
  private qrUpdatedAt: number | null = null;
  private connectionStatus: WaConnectionStatus = 'idle';
  private lastError: string | null = null;
  private processing = new Set<string>();
  private lastUserMessageAt = 0;
  private starting = false;
  private intentionalStop = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  /** LID (Linked ID) -> phone digits map. WhatsApp privacy IDs != phone numbers. */
  private lidToPhone = new Map<string, string>();
  private phoneToLid = new Map<string, string>();

  /**
   * Reference to an incoming WA message — dipakai untuk quote-reply outbound
   * (bot membalas dengan "reply-to" bubble WhatsApp).
   */
  private messageRefOf(message: any): MessageRef {
    const content = message.message || {};
    const kind = this.hasImageMessage(message)
      ? 'image'
      : this.hasDocumentMessage(message)
        ? 'document'
        : this.extractText(message)
          ? 'text'
          : 'other';
    return {
      key: message.key,
      message: content,
      kind,
      text: this.extractText(message) || undefined,
      quotedContext: null,
      quietGapMs: Infinity,
    };
  }

  /**
   * Debounce multipesan user bubbles into one agent turn.
   * Waits USER_BUBBLE_DEBOUNCE_SEC after last bubble, then merges texts + image contexts.
   */
  private pendingBubbles = new Map<
    string,
    {
      parts: UserBubblePart[];
      messageRefs: MessageRef[];
      replyJid: string;
      timer: NodeJS.Timeout;
      lastAt: number;
    }
  >();

  constructor(
    private client: Client,
    private tools: ToolRegistry,
    private memoryService: MemoryService,
    private personaService: PersonaService,
    private scheduleService: ScheduleService,
    private conversationService: ConversationService,
    private proactiveService: ProactiveService,
    private moodService: MoodService,
    private reminderService?: ReminderService,
    private userStateService?: UserStateService,
    private agendaService?: AgendaService,
    private topicsService?: TopicService,
    private dramaService?: DramaService,
    private availabilityService?: AvailabilityService,
    private weatherService?: { context: () => Promise<string> },
    private cycleService?: {
      getContext: (userId: string) => Promise<CycleContext>;
      formatContext: (ctx: CycleContext) => string;
    }
  ) {}

  async start(): Promise<void> {
    this.intentionalStop = false;
    await this.initializeSocket();
  }

  getQRCode(): string | null {
    return this.currentQRCode;
  }

  isConnected(): boolean {
    return this.connectionStatus === 'connected';
  }

  getAuthorizedPhone(): string {
    return this.authorizedPhone;
  }

  getReconnectAttempts(): number {
    return this.reconnectAttempts;
  }

  getLastUserMessageAt(): number {
    return this.lastUserMessageAt;
  }

  getStatus() {
    return {
      connected: this.connectionStatus === 'connected',
      status: this.connectionStatus,
      authorizedPhone: this.authorizedPhone,
      reconnectAttempts: this.reconnectAttempts,
      hasQr: Boolean(this.currentQRCode),
      qrUpdatedAt: this.qrUpdatedAt,
      lastError: this.lastError,
    };
  }

  /** Clear session and start fresh QR pairing (same idea as whatsmeow UI flow). */
  async restartPairing(clearAuth = true): Promise<void> {
    console.log('🔄 Restarting WhatsApp pairing...');
    this.intentionalStop = true;
    this.clearReconnectTimer();
    await this.closeSocket();
    if (clearAuth) this.clearAuthDir();
    this.currentQRCode = null;
    this.qrUpdatedAt = null;
    this.reconnectAttempts = 0;
    this.lastError = null;
    this.connectionStatus = 'connecting';
    this.intentionalStop = false;
    await this.initializeSocket();
  }

  /**
   * Import session pairing dari folder whatsapp_auth lokal (mis. hasil pairing
   * di jaringan rumah yang tidak diblokir Meta) tanpa scan QR ulang.
   * Berguna saat IP server diblokir untuk pairing baru.
   */
  async importSession(files: Record<string, string>): Promise<{ imported: number }> {
    const entries = Object.entries(files || {});
    if (!entries.length) throw new Error('No session files provided');
    for (const [name, b64] of entries) {
      const safe = path.basename(name);
      if (safe !== name || !safe.endsWith('.json')) {
        throw new Error(`Invalid session file name: ${name}`);
      }
      if (typeof b64 !== 'string' || !b64) {
        throw new Error(`Empty session file: ${name}`);
      }
    }
    if (!files['creds.json']) {
      throw new Error('creds.json missing — not a valid pairing session');
    }

    const authDir = path.resolve(process.cwd(), env.whatsappAuthDir);
    console.log(`📥 Importing WhatsApp session (${entries.length} files)...`);

    this.intentionalStop = true;
    this.clearReconnectTimer();
    await this.closeSocket();

    // Replace isi auth dir dengan session yang diimport
    this.clearAuthDir();
    for (const [name, b64] of entries) {
      fs.writeFileSync(path.join(authDir, name), Buffer.from(b64, 'base64'));
    }

    this.currentQRCode = null;
    this.qrUpdatedAt = null;
    this.reconnectAttempts = 0;
    this.lastError = null;
    this.connectionStatus = 'connecting';
    this.intentionalStop = false;

    await this.initializeSocket();
    console.log('✓ Session imported — attempting to connect with existing creds (no QR)');
    return { imported: entries.length };
  }

  async disconnect(): Promise<void> {
    this.intentionalStop = true;
    this.clearReconnectTimer();
    await this.closeSocket();
    this.connectionStatus = 'idle';
  }

  async sendToAuthorized(text: string): Promise<void> {
    await this.sendToUser(this.authorizedPhone, text);
  }

  async sendToUser(userId: string, text: string): Promise<void> {
    if (!this.socket || this.connectionStatus !== 'connected') {
      throw new Error('WhatsApp not connected');
    }
    await this.sendTextBubbles(this.jidFor(userId), text);
  }

  /** JID chat user (LID bila dikenal — WhatsApp modern 1:1 sering @lid). */
  private jidFor(userId: string): string {
    const normalized = userId.replace(/\D/g, '');
    const lid = this.phoneToLid.get(normalized);
    return lid ? `${lid}@lid` : `${normalized}@s.whatsapp.net`;
  }

  /**
   * Split a multi-paragraph reply into separate WhatsApp bubbles so it feels
   * more human than one long AI-style message block.
   */
  private splitIntoBubbles(text: string, maxBubbles = 6): string[] {
    const cleaned = text.replace(/\r\n/g, '\n').trim();
    if (!cleaned) return [];

    // Prefer blank-line paragraphs; fallback to single newlines; last resort chunk long lines.
    let parts = cleaned
      .split(/\n\s*\n+/)
      .map((p) => p.trim())
      .filter(Boolean);

    if (parts.length === 1 && cleaned.includes('\n')) {
      parts = cleaned
        .split(/\n+/)
        .map((p) => p.trim())
        .filter(Boolean);
    }

    // Merge tiny fragments (e.g. emoji-only) into previous bubble
    const merged: string[] = [];
    for (const part of parts) {
      if (merged.length && part.length <= 8) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}\n${part}`.trim();
      } else {
        merged.push(part);
      }
    }

    // If still one huge wall of text, soft-split by sentence groups
    if (merged.length === 1 && merged[0].length > 280) {
      const sentences = merged[0].split(/(?<=[.!?…])\s+/).filter(Boolean);
      const chunks: string[] = [];
      let buf = '';
      for (const s of sentences) {
        if ((buf + ' ' + s).trim().length > 180 && buf) {
          chunks.push(buf.trim());
          buf = s;
        } else {
          buf = `${buf} ${s}`.trim();
        }
      }
      if (buf) chunks.push(buf.trim());
      if (chunks.length > 1) return chunks.slice(0, maxBubbles);
    }

    if (merged.length <= maxBubbles) return merged;

    // Collapse overflow into last bubble instead of dropping content
    const head = merged.slice(0, maxBubbles - 1);
    const tail = merged.slice(maxBubbles - 1).join('\n\n');
    return [...head, tail];
  }

  private bubbleDelayMs(bubble: string, index: number): number {
    // Natural typing cadence: longer text => slightly longer pause, with jitter
    const base = 450 + Math.min(bubble.length * 12, 1800);
    const jitter = Math.floor(Math.random() * 350);
    // First bubble slightly faster so user feels immediate response
    const firstBoost = index === 0 ? -200 : 0;
    return Math.max(350, base + jitter + firstBoost);
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Kirim reaction emoji ke pesan user (WhatsApp react). */
  private async sendReaction(jid: string, targetKey: any, emoji: string): Promise<boolean> {
    if (!this.socket || !targetKey?.id) return false;
    try {
      await this.socket.sendMessage(jid, {
        react: { text: emoji, key: targetKey },
      } as any);
      console.log(`😊 Reacted ${emoji} to msg ${String(targetKey.id).slice(0, 12)}`);
      return true;
    } catch (error: any) {
      console.warn('React failed:', error?.message || error);
      return false;
    }
  }

  /**
   * Parse tag perilaku kanal dari respons agent:
   * - [react:EMOJI] → reaction WhatsApp ke pesan user terakhir (boleh + teks)
   * - [noreply]     → tidak mengirim teks sama sekali (diam total)
   * Tag dihapus supaya tidak bocor ke chat/history.
   */
  /**
   * Pamit penutup jendela perhatian — dikirim saat 5 menit hampir habis
   * dan user masih berinteraksi. Varian pendek bergaya Nisa; janji
   * "nanti kubalas" akan ditepati lewat antrean (afterFarewell).
   */
  /**
   * ACK agenda sungguhan (busy_hard) — 5 menit pertama dia masih sempat
   * melirik HP. WAJIB menyebut AGENDANYA supaya pamitnya jelas kenapa
   * ("lagi meeting nih, abis ini aku bales") — bukan pamit kosong.
   * "Nanti aku bales" ditepati lewat antrean (afterFarewell).
   */
  private busyAck(what?: string): string {
    const w = what ? what.toLowerCase() : 'ada acara';
    const variants = [
      `aku lagi ${w} nih\n\nbentar ya sayangg, abis ini aku bales ya\n\nlovee`,
      `lagi ${w} sekarang\n\nkepoin dulu yaa, udah selesai nanti aku chat kamu lagi\n\nmuachh`,
      `aku ${w} dulu yaa sayangg\n\nudah kelar nanti aku kabarin\n\nmwahh`,
    ];
    return variants[Math.floor(Math.random() * variants.length)];
  }

  /**
   * ACK agenda (busy_hard) versi DIGENERATE — beragam, mengikuti voice
   * persona (system prompt persona penuh: kanon gaya + few-shot) dan
   * nada obrolan terakhir, bukan template mati. Aturan tetap sama:
   * WAJIB menyebut agendanya + janji dibalas setelah selesai.
   * Gagal/timeout (15 dtk) → null → pemanggil pakai template fallback.
   */
  private async generateBusyAck(
    persona: any,
    avail: { activity?: { title?: string; endsAt?: string | Date } | null; freeAt?: string | Date | null },
    recentChat: string
  ): Promise<string | null> {
    try {
      if (!this.client || !this.personaService) return null;
      const what = (avail.activity?.title || 'agenda penting').trim();
      const until = avail.freeAt || avail.activity?.endsAt;
      const untilLabel = until ? formatTimeInTz(new Date(until), env.timezone) : null;

      const system = this.personaService.buildSystemPrompt({ persona });
      const instruction =
        '[TUGAS KHUSUS — ACK SINGKAT, bukan balasan penuh]\n' +
        `Kamu harus fokus dulu: ${what}${untilLabel ? ` sampai sekitar jam ${untilLabel}` : ''}. ` +
        `Pesan barusan dari ${persona?.userName || 'pasanganmu'} belum sempat kamu baca betulan.\n\n` +
        'Tulis ACK WhatsApp, 1-2 bubble pendek:\n' +
        `1. Sebut natural kamu lagi ${what.toLowerCase()} — WAJIB, biar pamitnya jelas kenapa\n` +
        '2. Janji bakal kamu bales abis itu (ditepati — antrean sudah menunggumu)\n' +
        '3. Tetap hangat & sayang SESUAI GAYAMU sendiri\n\n' +
        'JANGAN: membalas isi pesannya (belum kamu baca), minta maaf berlebihan, ' +
        'menyebut jam persis / aturan / sistem, kepanjangan.\n' +
        'Balas HANYA isi ack-nya — tanpa kutip, tanpa label, tanpa penjelasan.' +
        (recentChat ? `\n\n[Nada obrolan terakhir — biar ack-nya nyambung]:\n${recentChat}` : '');

      const result = (await Promise.race([
        this.client.chat(
          [
            { role: 'system', content: system },
            { role: 'user', content: instruction },
          ],
          { temperature: 1.0 }
        ),
        new Promise<never>((_, rej) =>
          setTimeout(() => rej(new Error('busy-ack timeout')), 15_000)
        ),
      ])) as { content?: string };

      let ack = (result?.content || '').trim();
      // bersihkan artefak: kutip pembungkus, tag kanal, baris kosong berlebih
      ack = ack
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/\[(react|quote|noreply)[^\]]*\]/gi, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      if (!ack || ack.length < 5 || ack.length > 400) return null;
      return ack;
    } catch {
      return null;
    }
  }

  private parseChannelTags(reply: string): {
    reply: string;
    reactEmoji: string | null;
    wantsSilent: boolean;
  } {
    let reactEmoji: string | null = null;
    const reactMatch = reply.match(/\[react:\s*([^\]]{1,16}?)\s*\]/i);
    if (reactMatch) {
      const emoji = reactMatch[1].trim();
      // Validasi kasar: berisi karakter non-ASCII (emoji) & pendek
      if (emoji && !/[a-zA-Z0-9]/.test(emoji)) reactEmoji = emoji;
    }
    let cleaned = reply.replace(/\[react:\s*[^\]]{1,16}?\s*\]/gi, '');
    const wantsSilent = /\[noreply\]/i.test(cleaned);
    cleaned = cleaned.replace(/\[noreply\]/gi, '').trim();
    return { reply: cleaned, reactEmoji, wantsSilent };
  }

  private async sendTextBubbles(
    jid: string,
    text: string,
    quoted?: MessageRef | null
  ): Promise<void> {
    if (!this.socket) throw new Error('WhatsApp socket not ready');
    // Filter emoji non-manusia (🍕🐟🎯 dsb) — deterministic, semua jalur kirim
    // (balasan chat, proaktif, reminder, notifikasi bot) lewat sini.
    const safeText = sanitizeEmojis(text);
    const bubbles = this.splitIntoBubbles(safeText);
    if (!bubbles.length) return;

    for (let i = 0; i < bubbles.length; i++) {
      const bubble = bubbles[i];
      try {
        await this.socket.sendPresenceUpdate('composing', jid);
      } catch {
        // presence is best-effort
      }

      if (i > 0 || bubbles.length === 1) {
        await this.sleep(this.bubbleDelayMs(bubble, i));
      } else {
        // brief composing even for first bubble
        await this.sleep(Math.min(700, this.bubbleDelayMs(bubble, i)));
      }

      // Reply-quote WhatsApp pada bubble pertama — interaksi terasa hidup:
      // "Nisa membalas pesanmu" alih-alih bubble polos.
      // PENTING: `quoted` adalah OPTIONS (argumen ke-3 sendMessage), BUKAN
      // bagian content — kalau dicampur ke content, Baileys mengabaikannya
      // diam-diam: pesan terkirim polos tanpa quote dan tanpa error.
      // (Verifikasi: generateWAMessageFromContent hanya membaca options.quoted)
      const sendOpts: any =
        i === 0 && quoted ? { quoted: { key: quoted.key, message: quoted.message } } : {};
      const sent = (await this.socket.sendMessage(jid, { text: bubble }, sendOpts)) as any;
      if (i === 0 && quoted) {
        const ctxOut = sent?.message?.extendedTextMessage?.contextInfo;
        console.log(
          `📤 Outbound quote ctx: stanzaId=${ctxOut?.stanzaId} participant=${ctxOut?.participant} remoteJid=${ctxOut?.remoteJid ?? '-'} quotedMsg=${ctxOut?.quotedMessage ? Object.keys(ctxOut.quotedMessage)[0] : '❌ TIDAK ADA'}`
        );
      }

      try {
        await this.socket.sendPresenceUpdate('paused', jid);
      } catch {
        // ignore
      }
    }
  }

  /** Bangun proxy agent (HTTP/SOCKS) dari WHATSAPP_PROXY_URL; undefined jika tidak diset. */
  private buildProxyAgent(): any | undefined {
    const url = env.whatsappProxyUrl.trim();
    if (!url) return undefined;
    try {
      const agent = /^socks/i.test(url) ? new SocksProxyAgent(url) : new HttpsProxyAgent(url);
      console.log(`🔀 WhatsApp connection via proxy: ${url}`);
      return agent;
    } catch (error: any) {
      console.warn('Invalid WHATSAPP_PROXY_URL, ignoring proxy:', error?.message || error);
      return undefined;
    }
  }

  private async initializeSocket(): Promise<void> {
    if (this.starting) return;
    this.starting = true;

    try {
      await this.closeSocket();

      const authDir = path.resolve(process.cwd(), env.whatsappAuthDir);
      if (!fs.existsSync(authDir)) {
        fs.mkdirSync(authDir, { recursive: true });
      }

      const { state, saveCreds } = await useMultiFileAuthState(authDir);
      const proxyAgent = this.buildProxyAgent();

      // Safety net: pakai versi terbaru hasil fetch kalau berhasil;
      // kalau fetch gagal/stale (URL upstream 404), pakai versi baked terkini.
      // Versi stale = ditolak WhatsApp ("Connection Failure").
      let version: [number, number, number] = RECENT_WA_VERSION;
      let versionIsFresh = false;
      try {
        const fetched = await fetchLatestBaileysVersion();
        if (
          fetched?.isLatest &&
          Array.isArray(fetched.version) &&
          (fetched.version as number[]).length === 3
        ) {
          version = fetched.version as [number, number, number];
          versionIsFresh = true;
        }
      } catch {
        // keep baked recent version
      }

      console.log(
        `📱 Starting WA socket (Baileys WA v${version.join('.')}${versionIsFresh ? '' : ' ~recent-baked'})...`
      );

      this.connectionStatus = this.currentQRCode ? 'qr' : 'connecting';
      this.lastError = null;

      this.socket = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, this.logger),
        },
        logger: this.logger,
        browser: ['Niche Daily', 'Chrome', '122.0.0'],
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        getMessage: async () => undefined,
        // Proxy agent untuk WS ke WhatsApp (escape hatch saat IP server diblokir Meta)
        ...(proxyAgent ? { agent: proxyAgent } : {}),
      } as any);

      this.socket.ev.on('creds.update', saveCreds);

      this.socket.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // QR is generated by Baileys backend — UI only displays this string.
        if (qr) {
          this.currentQRCode = qr;
          this.qrUpdatedAt = Date.now();
          this.connectionStatus = 'qr';
          this.reconnectAttempts = 0;
          this.lastError = null;
          console.log('\n📱 QR ready — scan di Web UI (tab WhatsApp)');
          console.log(`   Web: http://localhost:${env.webPort}`);
          try {
            qrCodeTerminal.generate(qr, { small: true });
          } catch {
            // terminal optional
          }
        }

        if (connection === 'open') {
          this.connectionStatus = 'connected';
          this.currentQRCode = null;
          this.qrUpdatedAt = null;
          this.reconnectAttempts = 0;
          this.lastError = null;
          this.clearReconnectTimer();
          this.captureSelfIdentity();
          console.log(`✅ WhatsApp connected. Authorized: ${this.authorizedPhone}`);
          return;
        }

        if (connection === 'connecting') {
          if (this.connectionStatus !== 'qr') {
            this.connectionStatus = 'connecting';
          }
          return;
        }

        if (connection === 'close') {
          if (this.intentionalStop) {
            this.connectionStatus = 'idle';
            return;
          }

          const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
          const errorMsg =
            (lastDisconnect?.error as Error)?.message ||
            `disconnect code ${statusCode ?? 'unknown'}`;
          this.lastError = errorMsg;
          console.log(`⚠️  WA closed: ${errorMsg}`);

          // Logged out / invalid session → wipe auth and re-pair with fresh QR
          const loggedOut =
            statusCode === DisconnectReason.loggedOut ||
            statusCode === 401 ||
            statusCode === 403;

          if (loggedOut) {
            console.log('🔓 Session invalid/logged out — clearing auth for new QR...');
            this.connectionStatus = 'logged_out';
            this.clearAuthDir();
            this.currentQRCode = null;
            this.reconnectAttempts = 0;
            this.scheduleReconnect(1500);
            return;
          }

          // Keep QR available while we still have one; otherwise reconnect
          this.connectionStatus = this.currentQRCode ? 'qr' : 'connecting';
          this.reconnectAttempts++;

          if (this.reconnectAttempts > this.maxReconnectAttempts) {
            // Don't die forever: open pairing mode and wait for manual/API restart
            console.log(
              '❌ Reconnect limit reached. Minta QR baru dari UI (tombol Restart Pairing).'
            );
            this.connectionStatus = 'error';
            this.lastError = 'Reconnect limit reached. Restart pairing from web UI.';
            return;
          }

          const delay = Math.min(1000 * this.reconnectAttempts, 8000);
          console.log(
            `↻ Reconnecting (${this.reconnectAttempts}/${this.maxReconnectAttempts}) in ${delay}ms...`
          );
          this.scheduleReconnect(delay);
        }
      });

      this.socket.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const message of messages) {
          if (!message.message || message.key.fromMe) continue;
          const from = message.key.remoteJid;
          if (!from || from.endsWith('@g.us') || from === 'status@broadcast') continue;

          // WhatsApp now often sends 1:1 chats as @lid (Linked ID), not phone@s.whatsapp.net.
          // AUTHORIZED_PHONE stays a real phone number; we resolve PN from key.senderPn / etc.
          const identity = this.resolveSenderIdentity(message);
          if (!this.isAuthorizedIdentity(identity)) {
            console.log(
              `Unauthorized message from: ${from}` +
                (identity.phone ? ` (pn=${identity.phone})` : ' (no phone mapped)') +
                (identity.lid ? ` (lid=${identity.lid})` : '')
            );
            continue;
          }

          // Remember LID <-> phone mapping for later outbound/auth
          if (identity.lid && identity.phone) {
            this.lidToPhone.set(identity.lid, identity.phone);
            this.phoneToLid.set(identity.phone, identity.lid);
          }

          const userId = identity.phone || this.authorizedPhone;
          const replyJid = from; // reply on same chat jid (may be @lid)
          const text = this.extractText(message);
          const imageContext = await this.extractImageContext(message);
          const documentContext = await this.extractDocumentContext(message);
          const quoteContext = this.extractQuotedContext(message);

          // Skip empty events (no text, no image, no document we could read)
          if (!text && !imageContext && !documentContext) continue;

          // Gap hening SEBELUM pesan ini — dipakai kebijakan quote
          // (pertanyaan hanya di-quote kalau datang setelah obrolan dingin).
          const quietGapMs = this.lastUserMessageAt
            ? Date.now() - this.lastUserMessageAt
            : Infinity;
          this.lastUserMessageAt = Date.now();
          const messageRef = this.messageRefOf(message);
          messageRef.quotedContext = quoteContext;
          messageRef.quietGapMs = quietGapMs;
          this.enqueueUserBubble(userId, replyJid, {
            text: text || undefined,
            imageContext: imageContext || undefined,
            documentContext: documentContext || undefined,
            quoteContext: quoteContext || undefined,
            messageRef,
          });
        }
      });
    } catch (error: any) {
      this.lastError = error?.message || String(error);
      this.connectionStatus = 'error';
      console.error('Failed to initialize WhatsApp socket:', this.lastError);
      this.scheduleReconnect(3000);
    } finally {
      this.starting = false;
    }
  }

  private scheduleReconnect(delayMs: number) {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.initializeSocket().catch((err) => {
        console.error('Reconnect failed:', err);
      });
    }, delayMs);
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async closeSocket() {
    const sock = this.socket;
    this.socket = null;
    if (!sock) return;
    try {
      sock.ev.removeAllListeners('connection.update');
      sock.ev.removeAllListeners('creds.update');
      sock.ev.removeAllListeners('messages.upsert');
    } catch {
      // ignore
    }
    try {
      sock.end(undefined);
    } catch {
      // ignore
    }
  }

  private clearAuthDir() {
    const authDir = path.resolve(process.cwd(), env.whatsappAuthDir);
    try {
      if (fs.existsSync(authDir)) {
        // Docker volume mountpoint cannot be removed itself (EBUSY);
        // clear the contents instead so pairing truly starts fresh.
        for (const entry of fs.readdirSync(authDir)) {
          fs.rmSync(path.join(authDir, entry), { recursive: true, force: true });
        }
      } else {
        fs.mkdirSync(authDir, { recursive: true });
      }
      console.log('🧹 Cleared whatsapp_auth');
    } catch (error: any) {
      console.warn('Failed clearing auth dir:', error.message);
    }
  }

  private extractText(message: any): string | null {
    const text =
      message.message?.conversation ||
      message.message?.extendedTextMessage?.text ||
      message.message?.imageMessage?.caption ||
      message.message?.videoMessage?.caption ||
      message.message?.documentMessage?.caption ||
      message.message?.ephemeralMessage?.message?.imageMessage?.caption ||
      null;
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    return trimmed || null;
  }

  /**
   * Konteks quote INBOUND: user me-reply (meng-quote) pesan lama via tombol reply.
   * Baileys: extendedTextMessage.contextInfo { stanzaId, participant, quotedMessage }.
   * Hasil: blok teks untuk agent — isi pesan yang di-quote + siapa pengirimnya,
   * supaya model paham balasan user MEREFERENSIKAN pesan itu.
   */
  private extractQuotedContext(message: any): string | null {
    const ctx =
      message.message?.extendedTextMessage?.contextInfo ||
      message.message?.ephemeralMessage?.message?.extendedTextMessage?.contextInfo ||
      null;
    const quoted = ctx?.quotedMessage;
    if (!quoted) return null;

    let body: string | null = null;
    let label = 'pesan';
    if (typeof quoted.conversation === 'string') {
      body = quoted.conversation;
    } else if (typeof quoted.extendedTextMessage?.text === 'string') {
      body = quoted.extendedTextMessage.text;
    } else if (quoted.imageMessage) {
      body = quoted.imageMessage.caption || null;
      label = 'foto';
    } else if (quoted.videoMessage) {
      body = quoted.videoMessage.caption || null;
      label = 'video';
    } else if (quoted.documentMessage) {
      body = quoted.documentMessage.caption || quoted.documentMessage.fileName || null;
      label = 'dokumen';
    } else if (quoted.stickerMessage) {
      label = 'stiker';
    } else if (quoted.audioMessage) {
      label = 'pesan suara';
    }
    if (!body && label === 'pesan') return null;

    // Siapa pengirim pesan yang di-quote? (pesan Nisa / pesan user sendiri)
    // Chat LID: participant berupa LID jid → resolve ke PN via lidToPhone map,
    // lalu bandingkan dengan PN bot sendiri (socket.user.id selalu format PN).
    const participant = typeof ctx.participant === 'string' ? ctx.participant : '';
    if (participant) {
      console.log(
        `📎 Inbound quote participant: ${participant} (${participant.includes('@lid') ? 'lid' : 'pn'})`
      );
    }
    const selfId = ((this.socket as any)?.user?.id || '') as string;
    let who = 'pesan lama';
    if (participant) {
      const partLid = this.extractLid(participant);
      const partPn = this.extractPhoneDigits(participant);
      const mappedPn = partLid ? this.lidToPhone.get(partLid) : undefined;
      const selfPn = this.extractPhoneDigits(selfId) || '';
      const isBot =
        !!selfPn && ((!!partPn && partPn === selfPn) || (!!mappedPn && mappedPn === selfPn));
      who = isBot ? 'pesan Nisa (bot) sendiri yang lalu' : 'pesan user sendiri yang lalu';
    }

    const bodyText = body ? `"${body.trim().slice(0, 400)}"` : '(tanpa teks)';
    return `[User me-reply dengan quote ke ${who} — ${label}: ${bodyText}]`;
  }

  /**
   * Pilih pesan user yang akan di-quote saat bot membalas (OUTBOUND reply-quote).
   * Kebijakan meniru pola manusia — quote HANYA kalau konteks butuh anchor:
   * 1. foto/dokumen                    → quote medianya ("balasan soal foto ini")
   * 2. user me-quote pesan (chain)     → quote bubble user itu (lanjut thread)
   * 3. beberapa text bubble satu turn  → quote bubble pertama (yang memicu topik)
   * 4. pertanyaan setelah keheningan   → quote pertanyaannya (melanjutkan topik lama;
   *    pertanyaan di obrolan AKTIF tidak di-quote — anchor tidak dibutuhkan)
   * Chat santai / obrolan aktif → balas polos. Quote di SEMUA balasan = robotik.
   */
  /**
   * Parse tag [quote:M2] dari respons agent → pilihan quote semantik.
   * Tag dihapus dari teks supaya tidak bocor ke chat/history WhatsApp.
   * Pilihan di luar menu / tanpa menu → fallback heuristik.
   */
  private applyAgentQuotePick(
    reply: string,
    quotableRefs: MessageRef[],
    quoteMenuShown: boolean,
    fallbackQuote: MessageRef | null
  ): { reply: string; quote: MessageRef | null } {
    let quote = fallbackQuote;
    const agentPick = reply.match(/\[quote:\s*M?(\d+)\]/i);
    if (agentPick) {
      const idx = parseInt(agentPick[1], 10) - 1;
      if (quoteMenuShown && idx >= 0 && idx < quotableRefs.length) {
        quote = quotableRefs[idx];
        console.log(
          `↪️  Agent quote pick: M${idx + 1} (${quote.kind}${quote.text ? ` "${quote.text.slice(0, 40)}"` : ''})`
        );
      } else {
        console.log(`↪️  Agent quote pick M${agentPick[1]} di luar menu — pakai fallback`);
      }
    }
    return { reply: reply.replace(/\[quote:\s*M?\d+\]/gi, '').trim(), quote };
  }

  private pickQuoteTarget(refs: MessageRef[]): MessageRef | null {
    if (!refs.length) return null;
    // Media selalu punya anchor jelas → layak di-quote.
    const media = refs.find((r) => r.kind === 'image' || r.kind === 'document');
    if (media) return media;
    // User me-reply (meng-quote) pesan Nisa → balas sebagai reply juga —
    // TAPI hanya jika user meng-quote tepat SATU pesan. Jika user meng-quote
    // beberapa pesan sekaligus, pilihan diserahkan ke agent (tag [quote:M2]):
    // fallback tidak boleh menebak arbitrer (dulu: selalu quote pertama).
    const chains = refs.filter((r) => r.quotedContext);
    if (chains.length === 1) return chains[0];
    // CATATAN: multi-bubble TIDAK lagi otomatis quote bubble pertama —
    // pemilihan semantik dilakukan agent via tag [quote:M2] (lihat quote menu
    // di processMessage); heuristik di sini hanya fallback.
    // Pertanyaan "dingin": user balik mengajukan pertanyaan setelah lama diam.
    const QUIET_GAP_MS = 10 * 60 * 1000; // 10 menit
    const question = refs.find(
      (r) => r.text?.includes('?') && (r.quietGapMs ?? Infinity) > QUIET_GAP_MS
    );
    if (question) return question;
    return null;
  }

  private hasImageMessage(message: any): boolean {
    return Boolean(
      message.message?.imageMessage ||
        message.message?.ephemeralMessage?.message?.imageMessage ||
        message.message?.viewOnceMessage?.message?.imageMessage ||
        message.message?.viewOnceMessageV2?.message?.imageMessage
    );
  }

  private hasDocumentMessage(message: any): boolean {
    return Boolean(
      message.message?.documentMessage ||
        message.message?.documentWithCaptionMessage?.message?.documentMessage ||
        message.message?.ephemeralMessage?.message?.documentMessage ||
        message.message?.ephemeralMessage?.message?.documentWithCaptionMessage?.message
          ?.documentMessage
    );
  }

  private getDocumentMeta(message: any): { fileName?: string; mime?: string; fileLength?: number } | null {
    const doc =
      message.message?.documentMessage ||
      message.message?.documentWithCaptionMessage?.message?.documentMessage ||
      message.message?.ephemeralMessage?.message?.documentMessage ||
      message.message?.ephemeralMessage?.message?.documentWithCaptionMessage?.message
        ?.documentMessage ||
      null;
    if (!doc) return null;
    return {
      fileName: typeof doc.fileName === 'string' ? doc.fileName : doc.title || undefined,
      mime: typeof doc.mimetype === 'string' ? doc.mimetype : undefined,
      fileLength: Number(doc.fileLength) || 0,
    };
  }

  /**
   * Download dokumen (PDF/DOCX/TXT) dan ekstrak teksnya.
   * Hasilnya berupa blok konteks untuk agent, sama seperti deskripsi gambar.
   */
  private async extractDocumentContext(message: any): Promise<string | null> {
    if (!env.enableDocumentUnderstanding) return null;
    if (!this.hasDocumentMessage(message)) return null;
    if (!this.socket) return null;

    const meta = this.getDocumentMeta(message);
    if (!meta) return null;
    const fileName = meta.fileName || 'dokumen';

    // Quick size guard sebelum download
    if ((meta.fileLength || 0) > 0 && (meta.fileLength || 0) > env.maxDocumentBytes) {
      return `[User mengirim dokumen ${fileName} (${Math.round((meta.fileLength || 0) / 1024 / 1024)}MB) — terlalu besar untuk diproses.]`;
    }

    try {
      console.log(`📄 Downloading document "${fileName}" (${meta.mime || '?'})...`);
      const buffer = (await downloadMediaMessage(
        message,
        'buffer',
        {},
        {
          logger: this.logger,
          reuploadRequest: this.socket.updateMediaMessage.bind(this.socket),
        }
      )) as Buffer;

      if (!buffer?.length) {
        console.warn('Document download empty');
        return `[User mengirim dokumen ${fileName}, tapi gagal diunduh.]`;
      }
      if (buffer.length > env.maxDocumentBytes) {
        console.warn(`Document too large: ${buffer.length} bytes`);
        return `[Dokumen terlalu besar untuk diproses (${Math.round(buffer.length / 1024 / 1024)}MB).]`;
      }

      const result = await extractDocumentText(buffer, {
        mime: meta.mime,
        filename: fileName,
      });
      if (result.error) {
        console.warn(`Document parse error: ${result.error}`);
        return `[User mengirim dokumen ${fileName}, tapi gagal dibaca: ${result.error}]`;
      }
      if (!result.text.trim()) {
        return `[User mengirim dokumen ${fileName} (tanpa teks — kemungkinan hasil scan gambar).]`;
      }
      console.log(
        `✓ Document parsed (${result.kind}${result.pages ? `, ${result.pages} halaman` : ''}, ${result.text.length} chars)`
      );
      return `[Dokumen yang user kirim: ${fileName}\n${result.text}]`;
    } catch (error: any) {
      console.warn('Document understand failed:', error?.message || error);
      return `[User mengirim dokumen ${fileName}, tapi aku gagal membacanya.]`;
    }
  }

  /**
   * Download WhatsApp image and describe it via vision model.
   * Result is plain text context merged into the chat prompt.
   */
  private async extractImageContext(message: any): Promise<string | null> {
    if (!env.enableImageUnderstanding) return null;
    if (!this.hasImageMessage(message)) return null;
    if (!this.socket) return '[User mengirim gambar, tapi socket belum siap.]';

    try {
      const caption =
        message.message?.imageMessage?.caption ||
        message.message?.ephemeralMessage?.message?.imageMessage?.caption ||
        undefined;
      const mime =
        message.message?.imageMessage?.mimetype ||
        message.message?.ephemeralMessage?.message?.imageMessage?.mimetype ||
        'image/jpeg';

      console.log('🖼  Downloading WhatsApp image for vision...');
      const buffer = (await downloadMediaMessage(
        message,
        'buffer',
        {},
        {
          logger: this.logger,
          // reupload helper required by Baileys downloadMediaMessage
          reuploadRequest: this.socket.updateMediaMessage.bind(this.socket),
        }
      )) as Buffer;

      if (!buffer?.length) {
        console.warn('Image download empty');
        return '[User mengirim gambar, tapi gagal diunduh.]';
      }
      if (buffer.length > env.maxImageBytes) {
        console.warn(`Image too large: ${buffer.length} bytes (max ${env.maxImageBytes})`);
        return '[User mengirim gambar terlalu besar untuk diproses.]';
      }

      const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
      console.log(`👁  Describing image via vision model (${env.visionModel})...`);
      const description = await this.client.describeImage(dataUrl, {
        caption: typeof caption === 'string' ? caption : undefined,
        mime,
      });
      console.log(`✓ Image described (${description.slice(0, 120)}...)`);
      return description;
    } catch (error: any) {
      console.warn('Image understand failed:', error?.message || error);
      return '[User mengirim gambar, tapi aku gagal membacanya.]';
    }
  }

  /**
   * Collect multipesan bubbles, wait until user stops typing/sending
   * for USER_BUBBLE_DEBOUNCE_SEC (default 120s), then process as one prompt.
   */
  private enqueueUserBubble(
    userId: string,
    replyJid: string,
    payload: {
      text?: string;
      imageContext?: string;
      documentContext?: string;
      quoteContext?: string;
      messageRef?: MessageRef;
    }
  ) {
    const waitMs = Math.max(5, env.userBubbleDebounceSec) * 1000;
    const text = payload.text?.trim() || '';
    const imageContext = payload.imageContext?.trim() || '';
    const documentContext = payload.documentContext?.trim() || '';
    const quoteContext = payload.quoteContext?.trim() || '';

    // Satu pesan = satu part KRONOLOGIS. Media diutamakan sebagai kind-nya
    // (caption menempel di part), konteks quote menempel sebagai field —
    // urutan & pairing pesan terjaga sampai ke agent.
    const part: UserBubblePart = {
      kind: imageContext
        ? 'image'
        : documentContext
          ? 'document'
          : quoteContext
            ? 'quote'
            : 'text',
      content: imageContext || documentContext || quoteContext || text,
      text,
      quoteContext,
    };

    const existing = this.pendingBubbles.get(userId);

    if (existing) {
      clearTimeout(existing.timer);
      existing.parts.push(part);
      if (payload.messageRef) existing.messageRefs.push(payload.messageRef);
      existing.replyJid = replyJid;
      existing.lastAt = Date.now();
      existing.timer = setTimeout(() => {
        this.flushUserBubbles(userId).catch((err) =>
          console.error('flushUserBubbles error:', err)
        );
      }, waitMs);
      const counts = this.countParts(existing.parts);
      console.log(
        `⏳ Bubble buffered (text=${counts.text}, img=${counts.image}, doc=${counts.document}, quote=${counts.quote}) from ${userId}; wait ${env.userBubbleDebounceSec}s`
      );
      return;
    }

    const timer = setTimeout(() => {
      this.flushUserBubbles(userId).catch((err) =>
        console.error('flushUserBubbles error:', err)
      );
    }, waitMs);

    this.pendingBubbles.set(userId, {
      parts: [part],
      messageRefs: payload.messageRef ? [payload.messageRef] : [],
      replyJid,
      timer,
      lastAt: Date.now(),
    });
    console.log(
      `⏳ First bubble from ${userId}${imageContext ? ' (+image)' : ''}${documentContext ? ' (+document)' : ''}${quoteContext ? ' (+quote)' : ''}; wait ${env.userBubbleDebounceSec}s for more...`
    );

    // Soft presence while waiting (best effort)
    this.socket?.sendPresenceUpdate('available', replyJid).catch(() => undefined);
  }

  private countParts(parts: UserBubblePart[]): {
    text: number;
    image: number;
    document: number;
    quote: number;
  } {
    return {
      text: parts.filter((p) => p.kind === 'text').length,
      image: parts.filter((p) => p.kind === 'image').length,
      document: parts.filter((p) => p.kind === 'document').length,
      quote: parts.filter((p) => p.kind === 'quote').length,
    };
  }

  /**
   * Susun payload agent secara KRONOLOGIS (urutan kedatangan pesan):
   * quote menempel dengan teks balasannya, foto/dokumen menempel dengan
   * caption-nya. Instruksi tipe (foto/dokumen/quote) diringkas di akhir.
   */
  private mergeBubblePayload(parts: UserBubblePart[]): string {
    const totalImages = parts.filter((p) => p.kind === 'image').length;
    const totalDocs = parts.filter((p) => p.kind === 'document').length;
    let imageNo = 0;
    let docNo = 0;
    let quoteCount = 0;

    const blocks: string[] = [];
    for (const part of parts) {
      switch (part.kind) {
        case 'text':
          if (part.content.trim()) blocks.push(part.content.trim());
          break;
        case 'quote': {
          quoteCount++;
          const block = [part.quoteContext.trim(), part.text.trim()]
            .filter(Boolean)
            .join('\n');
          if (block) blocks.push(block);
          break;
        }
        case 'image': {
          imageNo++;
          const n = totalImages > 1 ? ` ${imageNo}` : '';
          const lines = [`[Foto${n} yang user kirim]`, part.content.trim()];
          if (part.text.trim()) lines.push(`(caption: ${part.text.trim()})`);
          blocks.push(lines.join('\n'));
          break;
        }
        case 'document': {
          docNo++;
          const n = totalDocs > 1 ? ` ${docNo}` : '';
          const lines = [`[Dokumen${n} yang user kirim]`, part.content.trim()];
          if (part.text.trim()) lines.push(`(caption: ${part.text.trim()})`);
          blocks.push(lines.join('\n'));
          break;
        }
      }
    }

    if (quoteCount) {
      blocks.push(
        '(Blok [User me-reply...] menandai user membalas dengan fitur reply WhatsApp: pesan yang di-quote adalah konteks utama, teks tepat setelah blok itu adalah balasan user ke pesan tersebut.)'
      );
    }
    if (totalDocs) {
      blocks.push(
        '(Isi dokumen di atas. Baca dan jawab berdasarkan isinya; sebut fakta pentingnya; jangan mengarang detail yang tidak ada.)'
      );
    }
    if (totalImages) {
      blocks.push(
        '(User mengirim foto di atas. Balas natural seperti chat WhatsApp, tanggapi isi fotonya.)'
      );
    }

    return blocks.join('\n\n');
  }

  private async flushUserBubbles(userId: string) {
    const pending = this.pendingBubbles.get(userId);
    if (!pending) return;
    this.pendingBubbles.delete(userId);

    if (this.processing.has(userId)) {
      // re-queue briefly if previous turn still running
      this.pendingBubbles.set(userId, {
        ...pending,
        timer: setTimeout(() => {
          this.flushUserBubbles(userId).catch(console.error);
        }, 3000),
      });
      return;
    }

    const merged = this.mergeBubblePayload(pending.parts);
    if (!merged) return;

    const replyJid = pending.replyJid;
    const fallbackQuote = this.pickQuoteTarget(pending.messageRefs);
    this.processing.add(userId);
    try {
      // Pause proactive while user is chatting
      await this.proactiveService.suppressWhileUserActive(userId, 25);

      const counts = this.countParts(pending.parts);
      console.log(
        `\n📩 ${userId} (${counts.text} text, ${counts.image} image, ${counts.document} doc, ${counts.quote} quote merged):\n${merged.slice(0, 500)}`
      );
      if (fallbackQuote) {
        console.log(
          `↩️  Reply-quote fallback: ${fallbackQuote.kind}${fallbackQuote.text ? ` "${fallbackQuote.text.slice(0, 60)}"` : ''}`
        );
      }
      await this.processMessage(replyJid, userId, merged, pending.messageRefs, fallbackQuote);
    } catch (error) {
      console.error('Process message error:', error);
      try {
        await this.sendTextBubbles(
          replyJid,
          'Aduh, barusan ada error di aku.\n\nCoba kirim lagi ya.'
        );
      } catch {
        // ignore
      }
    } finally {
      this.processing.delete(userId);
    }
  }

  private captureSelfIdentity() {
    try {
      const user = (this.socket as any)?.user;
      if (!user) return;
      const selfPhone =
        this.extractPhoneDigits(user.id) ||
        this.extractPhoneDigits(user.jid) ||
        this.authorizedPhone.replace(/\D/g, '');
      const selfLid = this.extractLid(user.lid) || this.extractLid(user.id);
      if (selfPhone && selfLid) {
        this.lidToPhone.set(selfLid, selfPhone);
        this.phoneToLid.set(selfPhone, selfLid);
        console.log(`🔗 Mapped self identity lid=${selfLid} -> pn=${selfPhone}`);
      }
    } catch {
      // ignore
    }
  }

  /**
   * Resolve real phone + lid from a WA message.
   * Modern WhatsApp often uses remoteJid = "<id>@lid" instead of phone@s.whatsapp.net.
   * Phone may still appear on key.senderPn / participantPn.
   *
   * Note: @lid is NOT your phone number and must not be put in AUTHORIZED_PHONE.
   */
  private resolveSenderIdentity(message: any): { phone?: string; lid?: string; rawJid?: string } {
    const key = message?.key || {};
    const rawJid: string | undefined = key.remoteJid || undefined;

    const candidates: Array<string | undefined | null> = [
      key.senderPn,
      key.participantPn,
      (key as any).remoteJidAlt,
      (key as any).peer_recipient_pn,
      rawJid?.endsWith('@s.whatsapp.net') || rawJid?.endsWith('@c.us') ? rawJid : undefined,
    ];

    let phone: string | undefined;
    for (const c of candidates) {
      const p = this.extractPhoneDigits(c);
      if (p) {
        phone = p;
        break;
      }
    }

    let lid =
      this.extractLid(rawJid) ||
      this.extractLid(key.senderLid) ||
      this.extractLid(key.participantLid);

    // previously learned mapping
    if (!phone && lid && this.lidToPhone.has(lid)) {
      phone = this.lidToPhone.get(lid);
    }

    // self-chat / notes-to-self: remote lid equals linked account lid
    if (!phone && lid) {
      const allowed = this.authorizedPhone.replace(/\D/g, '');
      if (this.lidToPhone.get(lid) === allowed) {
        phone = allowed;
      }
    }

    // Single-user bot fallback: if this linked account's own phone is AUTHORIZED_PHONE,
    // and we still only see @lid without PN, treat as owner only when remote lid is
    // already known as self, OR ALLOW_LID_OWNER_FALLBACK is enabled (default true).
    if (!phone && lid && this.shouldAcceptUnknownLidAsOwner()) {
      phone = this.authorizedPhone.replace(/\D/g, '');
      this.lidToPhone.set(lid, phone);
      this.phoneToLid.set(phone, lid);
      console.log(`🔗 Learned owner lid mapping: ${lid} -> ${phone}`);
    }

    return { phone, lid, rawJid };
  }

  private shouldAcceptUnknownLidAsOwner(): boolean {
    // Default ON for personal single-user Niche Daily.
    // Disable with ALLOW_LID_OWNER_FALLBACK=false if bot sits on a shared number.
    const flag = process.env.ALLOW_LID_OWNER_FALLBACK;
    if (flag && ['0', 'false', 'no', 'off'].includes(flag.toLowerCase())) return false;
    return true;
  }

  private isAuthorizedIdentity(identity: { phone?: string; lid?: string }): boolean {
    const allowed = this.authorizedPhone.replace(/\D/g, '');
    if (!allowed) return false;
    if (identity.phone && identity.phone === allowed) return true;
    if (identity.lid && this.lidToPhone.get(identity.lid) === allowed) return true;
    return false;
  }

  private extractLid(value?: string | null): string | undefined {
    if (!value) return undefined;
    const raw = String(value);
    if (raw.includes('@lid') || !raw.includes('@')) {
      const digits = raw.replace(/@lid$/i, '').replace(/:\d+$/, '').replace(/\D/g, '');
      return digits || undefined;
    }
    return undefined;
  }

  private extractPhoneDigits(value?: string | null): string | undefined {
    if (!value) return undefined;
    const raw = String(value);
    // Never treat @lid identifiers as phone numbers
    if (raw.includes('@lid')) return undefined;
    const cleaned = raw
      .replace(/@s\.whatsapp\.net$/i, '')
      .replace(/@c\.us$/i, '')
      .replace(/:\d+$/, '');
    const digits = cleaned.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) return digits;
    return undefined;
  }


  /**
   * Proses antrean balasan (pesan yang datang saat Nisa sibuk/tidur).
   * Dipanggil scheduler begitu antrean jatuh tempo & dia senggang:
   * semua pesan menumpuk digabung jadi satu turn user + konteks keterlambatan
   * ("baru kelar les", "baru bangun") — pipeline persis balasan normal.
   */
  async processQueuedReply(
    userId: string,
    texts: string[],
    lateContext: string
  ): Promise<boolean> {
    if (!texts.length) return true;
    const jid = this.jidFor(userId);
    const text = texts.join('\n');
    console.log(`🕒 Memproses antrean balasan (${texts.length} pesan menumpuk)`);
    // skipAvailability: gating sudah dilakukan processDue (busy_hard/asleep
    // digeser). Kalau dicek ulang di sini, pesan yang jatuh tempo SAAT
    // aktivitas santai masih berlangsung akan tertelan selamanya.
    await this.processMessage(jid, userId, text, [], null, {
      lateContext,
      skipAvailability: true,
    });
    return true;
  }

  private async processMessage(
    from: string,
    userId: string,
    text: string,
    messageRefs: MessageRef[] = [],
    fallbackQuote: MessageRef | null = null,
    opts: { lateContext?: string; skipAvailability?: boolean; softNote?: string } = {}
  ): Promise<void> {
    const onboarded = await this.personaService.isOnboarded(userId);
    if (!onboarded) {
      const existing = await this.personaService.get(userId);
      const history = await this.conversationService.getHistory(userId);
      if (!existing && history.length === 0) {
        const prompt = this.personaService.onboardingPrompt();
        await this.sendTextBubbles(from, prompt);
        await this.conversationService.saveHistory(userId, [
          { role: 'assistant', content: prompt },
        ]);
        return;
      }

      console.log('Creating persona from intro...');
      const persona = await this.personaService.createFromIntro(userId, text);
      const mood = await this.moodService.ensureToday(userId, persona);
      await this.scheduleService.ensureToday(userId, persona, mood.current.label);
      const confirm = this.personaService.confirmationMessage(persona);
      await this.sendTextBubbles(from, confirm);
      await this.conversationService.saveHistory(userId, [
        { role: 'user', content: text },
        { role: 'assistant', content: confirm },
      ]);
      return;
    }

    const persona = await this.personaService.get(userId);
    // Mild mood drift from user's message tone
    const mood = await this.moodService.driftFromConversation(userId, text);
    const schedule = await this.scheduleService.ensureToday(
      userId,
      persona,
      mood.current.label
    );

    // ---- KEHIDUPAN NYATA: Nisa bukan API yang selalu membalas instan. ----
    // Lenggang (free) → balas SEKARANG, obrolan penuh. Sibuk ringan (soft) →
    // obrolan TETAP mengalir seperti biasa, hanya balasannya datang dengan
    // jeda acak (antrean beberapa menit — BUKAN menunggu selesai, tanpa
    // pamit). Agenda sungguhan (hard: meeting/les/konser) → 5 menit pertama
    // masih sempat ack yang menyebut agendanya, lalu benar-benar fokus
    // sampai selesai. Jam tidur → dibalas begitu bangun.
    // (skipAvailability: fire antrean — gating sudah dilakukan processDue)
    let softNote: string | undefined;
    if (this.availabilityService && !opts.skipAvailability) {
      const avail = await this.availabilityService
        .checkNow(userId, schedule)
        .catch(() => null);
      if (avail && avail.status !== 'free') {
        if (avail.status === 'busy_hard') {
          // 5 menit pertama masih sempat lirik HP → ack sekali per aktivitas
          const win = await this.availabilityService
            .busyAckWindow(userId, avail)
            .catch(() => null);
          if (win?.phase === 'open') {
            await this.availabilityService.markFarewell(userId).catch(() => null);
            // ACK digenerate LLM — beragam & sesuai voice persona + nada
            // obrolan terakhir; template cuma fallback (gagal/timeout).
            let dayCtx: any = null;
            try {
              dayCtx = await this.conversationService.getDayContext(userId);
            } catch {
              /* histori opsional */
            }
            const recentChat = (dayCtx?.messages || [])
              .filter((m: any) => m.role === 'user' || m.role === 'assistant')
              .slice(-6)
              .map((m: any) =>
                `${m.role === 'user' ? (persona?.userName || 'Dia') : 'Kamu'}: ${
                  typeof m.content === 'string' ? m.content : ''
                }`
              )
              .join('\n')
              .slice(0, 1500);
            let ack = await this.generateBusyAck(persona, avail, recentChat).catch(
              () => null
            );
            let usedTemplate = false;
            if (!ack) {
              ack = this.busyAck(avail.activity?.title);
              usedTemplate = true;
            }
            await this.sendTextBubbles(from, ack).catch(() => null);
            try {
              const chatOnly = (dayCtx?.messages || []).filter(
                (m: any) => m.role === 'user' || m.role === 'assistant'
              );
              await this.conversationService.saveHistory(userId, [
                ...chatOnly,
                { role: 'assistant', content: ack },
              ]);
            } catch {
              /* histori opsional */
            }
            await this.availabilityService.queueReply(userId, avail, text, {
              afterFarewell: true,
            });
            // Ack ikut masuk rekap (tindakan Nisa: "aku udah bilang lagi les")
            // — teks user akan digabung lagi saat antrean dibalas; instruksi
            // rekap membuang duplikat, jadi aman.
            this.conversationService
              .updateRecap(userId, {
                userText: text,
                assistantReply: ack,
                clockLabel: formatTimeInTz(new Date(), env.timezone),
              })
              .catch(() => null);
            const viaGen = !usedTemplate;
            console.log(
              `🕒 Nisa ack agenda (${avail.activity?.title || 'aktivitas'})${viaGen ? ' [generated]' : ' [template]'} — pesan diantrekan sampai selesai.`
            );
            return;
          }
        }
        // busy_soft: jeda menit-menit, TANPA pamit & tanpa nunggu selesai.
        // busy_hard tanpa ack · asleep: dibalas setelah selesai / saat bangun.
        await this.availabilityService.queueReply(userId, avail, text);
        console.log(
          `🕒 Nisa ${avail.status} — ${avail.reason}. Pesan diantrekan (${
            avail.status === 'busy_hard'
              ? 'dibalas setelah selesai'
              : avail.status === 'asleep'
                ? 'dibalas saat bangun'
                : 'dibalas dengan jeda beberapa menit'
          }).`
        );
        return;
      }
      // PRINSIP BACA SEKALIGUS: masih ada pesan lama yang belum sempat
      // dibaca (antrean menunggu) + Nisa sekarang senggang → jangan balas
      // pesan BARU duluan. Gabungkan ke antrean lama, baca SEMUA sekarang
      // (processDue re-gate saat fire: kalau ternyata makin sibuk / tidur,
      // digeser — kelompok tetap utuh sampai benar-benar sempat).
      const absorbed = await this.availabilityService
        .absorbUnread(userId, text)
        .catch(() => false);
      if (absorbed) {
        console.log(
          '📖 Nisa senggang — pesan lama+baru yang belum terbaca dibaca sekaligus.'
        );
        return;
      }
      // Lenggang tapi sedang ada aktivitas → balas SEKARANG + konteks santai
      if (avail?.activity) {
        softNote =
          `[KONTEKS KEHIDUPAN — kamu sedang ${avail.activity.title} tapi SENGGAANG: kamu benar-benar ada untuk dia sekarang — obrolan mengalir penuh & hangat. ` +
          `Tetap natural, sesekali boleh nyambung ke aktivitasmu. JANGAN sebut aturan waktu/jam.]`;
      }
    }


    // Skip realtime memory extract for pure reminder intents (avoid polluting long-term memory)
    const isReminderIntent =
      /\b(ingatkan|ingetin|remind|pengingat|alarm)\b/i.test(text) &&
      !/\b(ingat(kan)? (bahwa|kalau|klo|selalu|saya suka|aku suka))\b/i.test(text);

    if (!isReminderIntent) {
      console.log('🧠 Realtime memory scan (high-importance only)...');
      const { stored: storedMemories, userStatus } = await this.memoryService.extractAndStore(
        userId,
        text,
        {
          minImportance: env.realtimeMemoryImportanceThreshold,
          source: 'realtime',
        }
      );
      if (storedMemories.length) {
        console.log(`✓ Stored ${storedMemories.length} urgent memories`);
      }
      // Kondisi terkini user (lokasi/aktivitas/status) — bukan memori jangka panjang
      if (userStatus && this.userStateService) {
        const entry = await this.userStateService.apply(userId, userStatus, text);
        if (entry) console.log(`📍 User state updated: ${entry.status}`);
      }
    } else {
      console.log('⏰ Reminder intent detected — skip realtime memory extract');
    }

    console.log('🔍 Retrieving long-term memories...');
    const relevant = await this.memoryService.search(userId, text);
    const memoryContext = this.memoryService.formatContext(relevant);
    const scheduleContext = this.scheduleService.formatTodayContext(schedule);
    const moodContext = this.moodService.formatContext(mood);

    // Kondisi tubuh: siklus bulanan — mewarnai nada/energi balasan.
    let cycleContext: string | undefined;
    if (this.cycleService) {
      try {
        cycleContext = this.cycleService.formatContext(
          await this.cycleService.getContext(userId)
        );
      } catch { /* optional */ }
    }
    const activeReminders = this.reminderService
      ? await this.reminderService.list(userId, { status: 'active', limit: 5 })
      : [];
    const reminderContext = this.reminderService
      ? this.reminderService.formatActiveContext(activeReminders)
      : '';

    // Bot catalog so agent can match natural intents ("cariin ...") without formal commands
    let botCatalog = '';
    try {
      const botService = this.tools.getContext()?.botService;
      if (botService) {
        const bots = await botService.list({ enabledOnly: true });
        botCatalog = botService.formatCatalog(bots);
      }
    } catch {
      // ignore catalog load errors
    }

    console.log(`💫 Mood: ${mood.current.emoji} ${mood.current.label} (${mood.current.color})`);
    if (activeReminders.length) {
      console.log(`⏰ Active reminders: ${activeReminders.length}`);
    }

    // Day-scoped working memory (fullish same-day transcript)
    const day = await this.conversationService.getDayContext(userId);
    const clock = buildClockContext();
    console.log(
      `🕒 Now ${clock.longDate} ${clock.time} (${clock.periodLabel}) tz=${clock.timezone}`
    );

    // Konteks agenda kehidupan Nisa (rencana mendatang + sisa cuti) —
    // supaya "kamu kosong nggak minggu depan?" terjawab realistis.
    let agendaContext: string | undefined;
    if (this.agendaService) {
      agendaContext = await this.agendaService
        .formatUpcomingContext(userId, 14)
        .catch(() => undefined);
    }

    // Konteks drama: hal yang LAGI dia alami/mikirin (friksi & arc) +
    // kondisi sahabat (relasi & arc teman yang jalan).
    let dramaContext: string | undefined;
    if (this.dramaService) {
      dramaContext = await this.dramaService
        .activeContext(userId)
        .catch(() => undefined);
      const friendCtx = (await this.dramaService.friendContext(userId, persona).catch(() => '')) || '';
      if (friendCtx) {
        dramaContext = `${dramaContext ? `${dramaContext}\n` : ''}${friendCtx}`;
      }
    }

    // Cuaca nyata Jakarta — bahan cerita natural (commute, jemuran, AC).
    let weatherContext: string | undefined;
    if (this.weatherService) {
      weatherContext = (await this.weatherService.context().catch(() => '')) || undefined;
    }

    const systemPrompt = this.personaService.buildSystemPrompt({
      persona,
      memoryContext,
      scheduleContext,
      moodContext,
      reminderContext,
      botCatalog,
      summary: day.previousDaySummary || day.daySummary,
      timeContext: clock.promptBlock,
      agendaContext,
      dramaContext,
      weatherContext,
      cycleContext,
    });

    const turnHistory: Message[] = [{ role: 'system', content: systemPrompt }];

    // Hard pin time near the user turn so model cannot "forget" it behind long history
    turnHistory.push({
      role: 'system',
      content:
        `PIN WAKTU LIVE: sekarang jam ${clock.time}, periode ${clock.periodLabel.toUpperCase()}, ${clock.longDate} (${clock.timezone}). ` +
        `Sapaan cocok: "${clock.greeting}". ${clock.behaviorHint} ` +
        `JANGAN pakai: ${clock.antiPatterns.map((x) => `"${x}"`).join(', ') || '-'}.`,
    });

    // Kondisi terkini user (mis. "udah sampai rumah") supaya model tidak
    // menanyakan ulang hal yang sudah dijawab user baru-baru ini.
    if (this.userStateService) {
      const userState = await this.userStateService.current(userId).catch(() => null);
      const stateBlock = this.userStateService.formatContext(userState);
      if (stateBlock) turnHistory.push({ role: 'system', content: stateBlock });
    }

    if (day.previousDaySummary) {
      turnHistory.push({
        role: 'system',
        content: `Ringkasan kemarin (setelah "tidur", detail remeh sudah dibersihkan):\n${day.previousDaySummary}`,
      });
    }
    if (day.daySummary) {
      turnHistory.push({
        role: 'system',
        content: `Ringkasan percakapan lebih awal hari ini:\n${day.daySummary}`,
      });
    }

    // Few-shot style lock only when day is still young
    const nonSystemHistory = day.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
    if (nonSystemHistory.length < 8) {
      for (const shot of this.personaService.getStyleFewShotMessages()) {
        turnHistory.push({ role: shot.role, content: shot.content });
      }
    }

    // ---- REKAP BERJALAN sebagai ingatan utama hari ini ----
    // Daripada mem-bawa SELURUH riwayat bubble (mahal & melebar), agent
    // dibekali: (1) rekap padat dua-arah yang terus diperbarui tiap giliran
    // + ringkasan, (2) jendela ±14 bubble terakhir verbatim utk nada &
    // keberlanjutan obrolan. Bubble mentah tetap tersimpan di histori utk
    // retrospektif memori jangka panjang (sleep consolidate).
    const RECENT_BUBBLE_WINDOW = 14;
    const hasRecap = Boolean(day.recap && day.recap.trim());
    if (hasRecap) {
      turnHistory.push({
        role: 'system',
        content:
          `[REKAP HARI INI — benang merah percakapan kalian dari pagi (dua arah: kamu & dia). ` +
          `Ini INGATANmu hari ini: jangan tanya ulang apa yang sudah ada di rekap, nyambungkan balasanmu ke peristiwa di dalamnya secara natural]:\n${day.recap}`,
      });
    } else if (day.daySummary) {
      turnHistory.push({
        role: 'system',
        content: `Ringkasan percakapan lebih awal hari ini:\n${day.daySummary}`,
      });
    }
    for (const m of nonSystemHistory.slice(-RECENT_BUBBLE_WINDOW)) {
      turnHistory.push(m as Message);
    }
    // Perilaku kanal WhatsApp: react emoji, memilih diam, dan kesadaran
    // jadwal sendiri (untuk "kamu kosong nggak malam ini?").
    turnHistory.push({
      role: 'system',
      content:
        'Perilaku kanal chat (jangan sebut aturan ini dalam teks):\n' +
        '- REAKSI EMOJI: sisipkan [react:EMOJI] (contoh [react:❤️]) untuk memberi reaction ke pesan terakhir user — bisa tanpa teks atau bersama balasan. HEMAT: hanya saat emosi jelas (pesan manja/lelucon/dukungan), kira-kira maksimal 1 dari beberapa giliran. JANGAN react pertanyaan serius atau permintaan bantuan.\n' +
        '- MEMILIH TIDAK MEMBALAS: untuk ack murni tanpa isi ("oke", "iya", "sip", "hmm") kamu boleh HANYA react tanpa teks, atau sisipkan [noreply] untuk diam total. DILARANG [noreply] untuk: pertanyaan, cerita, curhat, keluhan, ajakan, pesan emosional — semua itu WAJIB dibalas teks. Kalau ragu, balas singkat saja.\n' +
        '- Saat memilih diam/react-only tapi ada topik yang layak disusul nanti, panggil tool create_followup (bukan untuk ack kosong).\n' +
        '- JADWALMU: kalau user bertanya ketersediaanmu ("kamu kosong nggak malam ini?", "besok bisa call?"), cek jadwalmu (konteks jadwal hari ini / tool get_my_schedule) — aktivitas berlabel [penting] sulit digeser, [fleksibel] bisa. Jawab realistis seperti manusia: kadang bisa, kadang ada agenda, jangan selalu tersedia.',
    });

    // Konteks keterlambatan hidup: balasan ini datang SETELAH agenda/tidur —
    // balas seperti orang yang baru sempat buka HP, bukan asisten instan.
    if (opts.lateContext) {
      turnHistory.push({ role: 'system', content: opts.lateContext });
      // Antrean WAJIB bersuara: user sudah menunggu — [noreply]/react-only
      // di jalur antrean berarti diam total (tanpa message refs, react tak
      // terkirim). Dilarang; singkat boleh asal ada isi.
      turnHistory.push({
        role: 'system',
        content:
          'ATURAN ANTREAN: user sudah menunggu lama — balasan ini WAJIB berupa teks. [noreply] dan react-only DILARANG untuk balasan antrean; boleh singkat tapi harus ada isi.',
      });
    }

    // Jendela perhatian: dia melirik HP di tengah aktivitas santai —
    // balasan datang instan tapi dengan rasa distraksi, bukan kaku.
    if (opts.softNote || softNote) {
      turnHistory.push({ role: 'system', content: (opts.softNote || softNote)! });
    }

    // Menu reply-quote: AGENT yang memilih pesan user mana yang di-quote
    // (pilihan semantik). Ditempel di AKHIR user turn — posisi paling kuat
    // untuk atensi model. Tag [quote:M2] di-parse & dihapus sebelum terkirim.
    const quotableRefs = messageRefs.filter((r) => r.kind !== 'other');
    const quoteMenuShown = quotableRefs.length >= 2;
    let menuNote = '';
    if (quoteMenuShown) {
      const menu = quotableRefs
        .map((r, i) => {
          const label =
            r.kind === 'image'
              ? '[foto]'
              : r.kind === 'document'
                ? `[dokumen${r.text ? `: ${r.text.slice(0, 40)}` : ''}]`
                : `"${(r.text || '').slice(0, 80)}"`;
          return `M${i + 1}: ${label}`;
        })
        .join('\n');
      menuNote =
        `[Sistem — fitur reply WhatsApp. Pesan user di giliran ini:\n${menu}\n` +
        'Kalau balasan Nisa menanggapi LANGSUNG salah satu pesan di atas, WAJIB sertakan tag [quote:M<n>] — ganti <n> dengan nomor pesan yang ditanggapi, contoh: "wkwk kepepet emang penyelamat [quote:M2]". Tag otomatis dihapus sebelum terkirim dan balasan akan tampil sebagai reply ke pesan itu di WhatsApp. Pilih pesan yang benar-benar kamu bahas, bukan asal nomor pertama. Kalau balasan menyampaikan keseluruhan tanpa fokus ke satu pesan spesifik, jangan pakai tag.]';
    }

    // Stamp current local time on the user turn itself (model attends strongly to latest user msg)
    let userTurnContent = `[waktu lokal: ${clock.time} | ${clock.periodLabel} | ${clock.date} ${clock.timezone}]\n${text}`;
    if (menuNote) userTurnContent += `\n\n${menuNote}`;
    turnHistory.push({
      role: 'user',
      content: userTurnContent,
    });

    // botService is injected globally via tools.setContext at boot; keep userId here
    this.tools.setContext({
      userId,
      memoryService: this.memoryService,
      scheduleService: this.scheduleService,
      personaService: this.personaService,
      moodService: this.moodService,
      reminderService: this.reminderService,
      proactiveService: this.proactiveService,
      agendaService: this.agendaService,
      topicsService: this.topicsService,
    });

    console.log(
      `🤖 Agent turn (day=${day.conversationDate}, history=${nonSystemHistory.length} bubbles, tools=${this.tools.definitions().length})...`
    );
    let responseText = '';
    let searchToolCalled = false;
    const final = await runAgentTurn(
      this.client,
      this.tools,
      turnHistory,
      (token) => {
        responseText += token;
      },
      {
        userId,
        onToolCall: (name) => {
          if (name === 'web_search' || name === 'run_bot') searchToolCalled = true;
        },
      }
    );

    let reply = (final || responseText || 'Hmm, aku blank sebentar.\n\nUlangi ya.').trim();

    // Fallback penegak: model menjanjikan hasil background ("nanti aku kabarin")
    // tapi TIDAK memanggil tool search apa pun → jalankan google_search otomatis.
    // Hanya menimpa jawaban kalau modelnya memang cuma ack (bukan jawaban asli),
    // supaya jawaban langsung yang benar tidak diganggu.
    if (!searchToolCalled && isAckOnlyReply(reply)) {
      const searchQuery = detectSearchQuery(text);
      if (searchQuery) {
        const botService = this.tools.getContext()?.botService;
        if (botService) {
          try {
            const result = await botService.enqueueRun({
              userId,
              botName: 'google_search',
              parameters: {
                query: searchQuery,
                limit: 5,
                persona: {
                  name: persona?.name,
                  userName: persona?.userName,
                  speechStyle: persona?.speechStyle,
                  traits: persona?.traits,
                },
              },
              triggerText: text,
            });
            if (result.status === 'queued') {
              reply =
                result.ackHint ||
                'bisaaa\n\naku carikan duluu yaa\n\nnanti aku kabarin kalo udah ketemu';
              console.log(
                `🔎 Search fallback enqueued (query="${searchQuery}") — model tidak memanggil tool`
              );
            } else if (result.status === 'error') {
              console.warn('Search fallback error:', result.error);
            }
          } catch (err) {
            console.warn('Search fallback enqueue failed:', (err as Error)?.message || err);
          }
        }
      }
    }

    // Reply-quote final: pilihan agent ([quote:M2]) menang atas fallback heuristik.
    // Perilaku kanal: reaction emoji & memilih tidak membalas — diparse
    // SEBELUM quote pick supaya tag [quote:M2] tetap bekerja pada balasan teks.
    const channel = this.parseChannelTags(reply);
    reply = channel.reply;

    // Safety-net antrean: model tetap memilih diam/react-only → kirim ack
    // natural. Diam total setelah user menunggu 10–30 menit itu bug, bukan
    // fitur.
    if (opts.lateContext && (channel.wantsSilent || !reply)) {
      const fallbacks = [
        'baru sempat buka HP nih\n\nmaap lama balesnya',
        'eh baru buka HP\n\ntadi lagi ada aktivitas',
        'akhirnya sempat bales\n\nhabis ini aku pelajari lagi ya',
      ];
      reply = fallbacks[reply.length % fallbacks.length];
      channel.wantsSilent = false;
      console.log('🕒 Antrean: model memilih diam → fallback late-ack dikirim');
    }

    const picked = this.applyAgentQuotePick(reply, quotableRefs, quoteMenuShown, fallbackQuote);
    reply = picked.reply;

    // Reaction WhatsApp ke pesan user terakhir (jika agent meminta)
    const lastUserRef = messageRefs.length
      ? messageRefs[messageRefs.length - 1]
      : null;
    if (channel.reactEmoji && lastUserRef) {
      await this.sendReaction(from, lastUserRef.key, channel.reactEmoji);
    }

    // Kirim teks — kecuali agent memilih diam ([noreply]) atau react-only
    if (!channel.wantsSilent && reply) {
      await this.sendTextBubbles(from, reply, picked.quote);
      // Tanda giliran keluar organik — dipakai untuk menekan pesan proaktif
      // yang bakal dobel (mis. sapaan pagi 10 menit setelah balas chat).
      await this.conversationService.markOutbound(userId).catch(() => null);
    } else {
      console.log(
        `🤫 Silent turn${channel.reactEmoji ? ' (react-only)' : ''} — tidak mengirim teks`
      );
    }

    // Persist only durable day chat (user/assistant). System/few-shot rebuilt each turn.
    const toSave: Message[] = [
      ...nonSystemHistory,
      { role: 'user', content: text },
    ];
    if (reply) toSave.push({ role: 'assistant', content: reply });
    await this.conversationService.saveHistory(userId, toSave, day.daySummary);

    // REKAP BERJALAN: esensi giliran ini (kedua sisi) digabung ke rekap hari
    // ini — async & non-blocking, kegagalan tidak mengganggu balasan.
    this.conversationService
      .updateRecap(userId, {
        userText: text,
        assistantReply: reply || '',
        clockLabel: formatTimeInTz(new Date(), env.timezone),
      })
      .catch(() => null);

    // Drama yang BENAR-BENAR diceritakan di balasan ini baru ditandai
    // "diceritakan" (token judulnya muncul di teks) — bukan sekadar di-inject
    // sebagai bahan konteks.
    if (dramaContext && reply) {
      this.dramaService!
        .markDiscussedIfReferenced(userId, reply)
        .then((n: number) => {
          if (n > 0) console.log(`🎭 [drama] diceritakan via chat: ${n} peristiwa`);
        })
        .catch(() => null);
    }

    await this.proactiveService.enqueueIdleNudge(userId);
    console.log(
      `✓ Response sent (${reply ? this.splitIntoBubbles(reply).length : 0} bubbles${
        channel.reactEmoji ? ` + react ${channel.reactEmoji}` : ''
      })\n`
    );
  }
}

// ---------------------------------------------------------------------------
// Search-intent detection (fallback bila model tidak memanggil tool search)
// ---------------------------------------------------------------------------

const SEARCH_VERB_RE =
  /(^|[^a-z])(cariin|carikan|googlein|search|browsing)([^a-z]|$)|\b(cari)\b(?=.*(dong|yuk|dulu|tau|tahu|info|harga|jadwal|kapan|siapa|berapa|dimana|di mana|cuaca|berita|lokasi|konser|acara|event))/i;
const SEARCH_HELP_RE = /\b(tolong|bantu|bantuin)\b/i;
const SEARCH_LOOKUP_RE =
  /\b(tau gak|taukah|tahu gak|ada info|info (tentang|soal)|berita|cuaca|harga|jadwal|jam (buka|tutup)|lokasi|apa itu|apa sih|apa yaa|bagaimana cara|gimana cara)\b/i;
const SELF_REF_RE = /\b(aku|saya|gue|gw|kita|tadi|baru saja|kemarin)\b/i;

/** Model menjanjikan hasil background ("nanti aku kabarin") tapi tidak ada action nyata. */
const ACK_ONLY_REPLY_RE =
  /(nanti aku (kabarin|kabari|infoin|infokan|bilang|kasih tahu|kirim)|nanti (aku )?dikabari|aku (carikan|cariin|cari) dulu+|bentar (aku )?(cari|cariin|carikan)|udah (aku )?cariin|nanti (aku )?balas)/i;

function isAckOnlyReply(reply: string): boolean {
  return ACK_ONLY_REPLY_RE.test(String(reply || '').toLowerCase());
}

const SEARCH_LEAD_FILLER =
  /^(boleh|bolehkah|tolong|bantu|bantuin|bisa|coba|ya|yuk|dong|deh|dongg|nggak|gak|tidak|ga|gk|kak|bang|mas|mbak|bro|sis|aku|saya|gue|gw|kamu|lu|lo|nih|itu|ini|sih|kan|kalo|kalau|yang|untuk|tentang|soal|info|infokan|tanya|nanya|carikan|cariin|cari|search|googlein|cek|cekin|ceki|cekidot|liat|lihat|tau|tahu|kapan|siapa|berapa|dimana|di mana|kenapa|mengapa|apa|bagaimana)\b[\s,]*/i;

/** Bersihkan pesan natural → query pencarian singkat. */
function cleanSearchQuery(text: string): string {
  let q = text.replace(/[?!.]+$/g, '').trim();
  // trailing filler ("... nggak?", "... dong", dst.)
  q = q.replace(/(\s+(nggak|gak|tidak|ga|gk|ya|yah|dong|deh|dongg|kak|bang|mas|mbak|bro|sis))+\.?\s*$/i, '');
  // leading filler & question words, berulang ("boleh bantuin aku cariin kapan jadwal X nggak?")
  let prev = '';
  while (q !== prev) {
    prev = q;
    q = q.replace(SEARCH_LEAD_FILLER, '');
  }
  return q.trim();
}

/**
 * Deteksi apakah user minta dicarikan info (natural language) dan kembalikan
 * query yang bisa langsung dipakai ke google_search. Return null jika bukan
 * intent pencarian (obrolan biasa, curhat, dll).
 */
function detectSearchQuery(text: string): string | null {
  const t = (text || '').trim();
  if (!t || t.length < 6) return null;
  const lower = t.toLowerCase();

  const hasVerb = SEARCH_VERB_RE.test(lower);
  const hasHelp = SEARCH_HELP_RE.test(lower) && /\b(cari|cek|lihat|liat)\b/i.test(lower);
  const hasLookup = SEARCH_LOOKUP_RE.test(lower);
  if (!hasVerb && !hasHelp && !hasLookup) return null;

  // False-positive guard: "tau gak aku beli kucing baru?" = curhat, bukan web lookup.
  if (hasLookup && !hasVerb && !hasHelp && SELF_REF_RE.test(lower)) {
    return null;
  }

  const q = cleanSearchQuery(t);
  if (q.length < 3) return null;
  return q;
}
