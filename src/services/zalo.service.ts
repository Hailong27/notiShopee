import { createHash } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  CloseReason,
  LoginQRCallbackEventType,
  ThreadType,
  Zalo,
  ZaloApiError,
  type API,
  type AttachmentSource,
  type Credentials,
  type LoginQRCallbackEvent,
  type SendMessageResponse,
} from 'zca-js';
import { z } from 'zod';
import type { StorageService } from './storage.service.js';

export const ZALO_CREDENTIALS_STORAGE_KEY = 'zalo:credentials';
export const ZALO_BOT_CHAT_ID_STORAGE_KEY = 'zalo:bot:chat_id';
export const ZALO_BOT_DISCOVERED_CHATS_KEY = 'zalo:bot:discovered_chats';

const ALERT_COOLDOWN_MS = 60_000;
const FALLBACK_WEBHOOK_TIMEOUT_MS = 8_000;
const ZALO_ATTACHMENT_UPLOAD_TIMEOUT_MS = 45_000;
const ZALO_BOT_API_TIMEOUT_MS = 15_000;
const ZALO_BOT_UPDATES_TIMEOUT_MS = 6_000;
const RENDER_API_TIMEOUT_MS = 12_000;
const MAX_QR_EXPIRE_RETRIES = 2;
const MAX_DISCOVERED_BOT_CHATS = 20;

export type ZaloMode = 'bot' | 'personal';

export interface ZaloBotInfo {
  id: string;
  name: string;
  username?: string;
}

export interface DiscoveredBotChat {
  chatId: string;
  chatType: string;
  lastSender?: string;
  lastText?: string;
  lastSeenAt: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readIdString(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') {
    return String(value).trim();
  }
  return '';
}

export function extractBotChatFromUpdate(raw: unknown): DiscoveredBotChat | null {
  const item = asRecord(raw);
  if (!item) return null;

  const resultObj = asRecord(item.result);
  const msg =
    asRecord(item.message) ??
    asRecord(resultObj?.message) ??
    resultObj ??
    item;

  const chat = asRecord(msg.chat) ?? asRecord(item.chat);
  const group = asRecord(msg.group) ?? asRecord(item.group);
  const from =
    asRecord(msg.from) ??
    asRecord(msg.sender) ??
    asRecord(item.from) ??
    asRecord(item.sender);

  const chatId =
    readIdString(chat?.id) ||
    readIdString(chat?.chat_id) ||
    readIdString(msg.chat_id) ||
    readIdString(group?.id) ||
    readIdString(msg.group_id) ||
    readIdString(item.chat_id) ||
    readIdString(item.group_id);

  if (!chatId) {
    return null;
  }

  const rawType =
    (typeof chat?.chat_type === 'string' && chat.chat_type) ||
    (typeof chat?.type === 'string' && chat.type) ||
    (typeof msg.chat_type === 'string' && msg.chat_type) ||
    (chatId.startsWith('zgr-') ? 'GROUP' : 'PRIVATE');

  const sender =
    (typeof from?.display_name === 'string' && from.display_name) ||
    (typeof from?.first_name === 'string' && from.first_name) ||
    (typeof from?.name === 'string' && from.name) ||
    undefined;

  const text =
    typeof msg.text === 'string' ? msg.text.trim().slice(0, 120) : undefined;
  const rawDate =
    typeof msg.date === 'number'
      ? msg.date
      : typeof msg.timestamp === 'number'
        ? msg.timestamp
        : undefined;
  const lastSeenAt = rawDate
    ? new Date(rawDate > 1e12 ? rawDate : rawDate * 1000).toISOString()
    : new Date().toISOString();

  return {
    chatId,
    chatType: rawType.toUpperCase(),
    lastSender: sender,
    lastText: text || undefined,
    lastSeenAt,
  };
}

export type ZaloQrSessionState =
  | 'idle'
  | 'generating'
  | 'waiting_scan'
  | 'scanned'
  | 'success'
  | 'expired'
  | 'declined'
  | 'error';

export interface ZaloQrSessionSnapshot {
  state: ZaloQrSessionState;
  qrImageBase64: string | null;
  scannedDisplayName: string | null;
  uid: string | null;
  renderEnvSynced: boolean | null;
  renderEnvSyncMessage: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface RenderSyncResult {
  synced: boolean;
  message: string;
}

export interface ZaloAttachmentFile {
  data: Buffer;
  filename: `${string}.${string}`;
}

const cookieRecordSchema = z.record(z.string(), z.unknown());

const credentialsSchema = z.object({
  imei: z.string().trim().min(1, 'imei is required'),
  userAgent: z.string().trim().min(1, 'userAgent is required'),
  cookie: z.union([
    z.array(cookieRecordSchema).min(1, 'cookie array must not be empty'),
    z.object({
      url: z.string().trim().min(1),
      cookies: z.array(cookieRecordSchema).min(1),
    }),
  ]),
  language: z.string().trim().min(1).optional(),
});

export class ZaloSessionError extends Error {
  public readonly retryable = false;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ZaloSessionError';
  }
}

export class ZaloPermanentError extends Error {
  public readonly retryable = false;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ZaloPermanentError';
  }
}

export interface ZaloServiceOptions {
  storage: StorageService;
  logger: FastifyBaseLogger;
  nodeEnv?: 'development' | 'production' | 'test';
  botToken?: string;
  botChatId?: string;
  botApiBaseUrl?: string;
  credentialsB64?: string;
  defaultGroupId?: string;
  fallbackWebhookUrl?: string;
  renderApiKey?: string;
  renderServiceId?: string;
}

const TRANSIENT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ABORT_ERR',
]);

const TRANSIENT_MESSAGE_PATTERN =
  /timeout|timed out|network|socket hang up|econnreset|econnrefused|enotfound|eai_again|fetch failed|rate limit|too many requests|service unavailable|bad gateway|gateway timeout|\b429\b|\b502\b|\b503\b|\b504\b/i;

const SESSION_ERROR_CODES = new Set([401, 403, 114, 115, 3000, 3003]);

const SESSION_MESSAGE_PATTERN =
  /session|cookie|đăng nhập|hết hạn|expired|unauthorized|invalid.*token|not logged|login failed|kick|duplicate connection|missing required params/i;

function extractErrorCode(error: unknown): string | number | null {
  if (!error || typeof error !== 'object') {
    return null;
  }

  const candidate = error as { code?: unknown; cause?: unknown };
  if (typeof candidate.code === 'string' || typeof candidate.code === 'number') {
    return candidate.code;
  }

  if (candidate.cause) {
    return extractErrorCode(candidate.cause);
  }

  return null;
}

function collectErrorMessages(error: unknown): string {
  if (error instanceof Error) {
    const causeMsg = error.cause ? ` | ${collectErrorMessages(error.cause)}` : '';
    return `${error.name}: ${error.message}${causeMsg}`;
  }
  return String(error);
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(timeoutMessage);
      err.name = 'TimeoutError';
      reject(err);
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export function isTransientZaloError(error: unknown): boolean {
  if (error instanceof ZaloSessionError || error instanceof ZaloPermanentError) {
    return false;
  }

  if (
    error instanceof Error &&
    (error.name === 'AbortError' || error.name === 'TimeoutError')
  ) {
    return true;
  }

  const code = extractErrorCode(error);
  if (typeof code === 'string' && TRANSIENT_ERROR_CODES.has(code)) {
    return true;
  }
  if (
    typeof code === 'number' &&
    (code === 429 || code === 502 || code === 503 || code === 504)
  ) {
    return true;
  }

  const combinedMessage = collectErrorMessages(error);
  return TRANSIENT_MESSAGE_PATTERN.test(combinedMessage);
}

export function isSessionExpiredError(error: unknown): boolean {
  if (error instanceof ZaloSessionError) {
    return true;
  }

  if (
    error instanceof ZaloApiError &&
    error.code !== null &&
    SESSION_ERROR_CODES.has(error.code)
  ) {
    return true;
  }

  const combinedMessage = collectErrorMessages(error);
  return SESSION_MESSAGE_PATTERN.test(combinedMessage);
}

export function decodeZaloCredentials(b64: string): Credentials {
  const trimmed = b64.trim();
  if (!trimmed) {
    throw new ZaloPermanentError('Zalo credentials Base64 string is empty');
  }

  let rawJson: string;
  try {
    rawJson = Buffer.from(trimmed, 'base64').toString('utf8');
  } catch (err) {
    throw new ZaloPermanentError('Failed to decode Base64 Zalo credentials', {
      cause: err,
    });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new ZaloPermanentError('Decoded Zalo credentials is not valid JSON', {
      cause: err,
    });
  }

  const validated = credentialsSchema.safeParse(parsed);
  if (!validated.success) {
    const summary = validated.error.issues
      .map((issue) => `${issue.path.join('.') || 'credentials'}: ${issue.message}`)
      .join('; ');
    throw new ZaloPermanentError(`Invalid Zalo credentials structure: ${summary}`);
  }

  return validated.data as unknown as Credentials;
}

export class ZaloService {
  private readonly storage: StorageService;
  private readonly logger: FastifyBaseLogger;
  private readonly nodeEnv: 'development' | 'production' | 'test';
  private readonly botToken?: string;
  private readonly envBotChatId?: string;
  private readonly botApiBaseUrl: string;
  private readonly mode: ZaloMode;
  private readonly envCredentialsB64?: string;
  private readonly defaultGroupId?: string;
  private readonly fallbackWebhookUrl?: string;
  private readonly renderApiKey?: string;
  private readonly renderServiceId?: string;

  private api: API | null = null;
  private connected = false;
  private lastAlertAt = 0;
  private runtimeBotChatId?: string;
  private botInfo: ZaloBotInfo | null = null;

  private qrSessionId = 0;
  private qrAbortAction: (() => unknown) | null = null;
  private qrSnapshot: ZaloQrSessionSnapshot = {
    state: 'idle',
    qrImageBase64: null,
    scannedDisplayName: null,
    uid: null,
    renderEnvSynced: null,
    renderEnvSyncMessage: null,
    errorMessage: null,
    updatedAt: new Date().toISOString(),
  };

  constructor(options: ZaloServiceOptions) {
    this.storage = options.storage;
    this.logger = options.logger;
    this.nodeEnv = options.nodeEnv ?? 'development';
    this.botToken =
      options.botToken?.trim().replace(/^bot(?=\d+:)/i, '') || undefined;
    this.envBotChatId = options.botChatId?.trim() || undefined;
    this.botApiBaseUrl = (
      options.botApiBaseUrl?.trim() || 'https://bot-api.zaloplatforms.com'
    ).replace(/\/+$/, '');
    this.mode = this.botToken ? 'bot' : 'personal';
    this.envCredentialsB64 = options.credentialsB64;
    this.defaultGroupId = options.defaultGroupId;
    this.fallbackWebhookUrl = options.fallbackWebhookUrl;
    this.renderApiKey = options.renderApiKey;
    this.renderServiceId = options.renderServiceId;
  }

  public getMode(): ZaloMode {
    return this.mode;
  }

  public getBotInfo(): ZaloBotInfo | null {
    return this.botInfo ? { ...this.botInfo } : null;
  }

  public getActiveBotChatId(): string | null {
    return this.runtimeBotChatId ?? this.envBotChatId ?? null;
  }

  public hasDefaultTarget(): boolean {
    return this.mode === 'bot'
      ? Boolean(this.getActiveBotChatId())
      : Boolean(this.defaultGroupId);
  }

  public async init(): Promise<void> {
    if (this.mode === 'bot') {
      await this.initBotMode();
      return;
    }

    let storedCredentials: string | null = null;

    try {
      storedCredentials = await this.storage.get<string>(
        ZALO_CREDENTIALS_STORAGE_KEY,
      );
    } catch (err) {
      this.logger.warn(
        { err },
        'Failed to read Zalo credentials from storage; falling back to env',
      );
    }

    const credentialsB64 = storedCredentials ?? this.envCredentialsB64;
    const source = storedCredentials ? 'storage' : 'env';

    if (!credentialsB64) {
      this.api = null;
      this.connected = false;
      this.logger.warn(
        'Neither ZALO_BOT_TOKEN nor ZALO_CREDENTIALS_B64 is configured; server started with zaloConnected=false',
      );
      return;
    }

    await this.authenticate(credentialsB64, {
      source,
      persistToStorage: false,
      alertTitle: 'Zalo login failed on server startup',
    });
  }

  public isConnected(): boolean {
    if (this.mode === 'bot') {
      return this.connected && Boolean(this.botToken);
    }
    return this.connected && this.api !== null;
  }

  private async initBotMode(): Promise<void> {
    try {
      const storedChatId = await this.storage.get<string>(
        ZALO_BOT_CHAT_ID_STORAGE_KEY,
      );
      if (storedChatId && storedChatId.trim()) {
        this.runtimeBotChatId = storedChatId.trim();
      }
    } catch (err) {
      this.logger.warn(
        { err },
        'Failed to read ZALO_BOT_CHAT_ID from storage; falling back to env',
      );
    }

    if (!this.botToken) {
      this.connected = false;
      return;
    }

    const url = `${this.botApiBaseUrl}/bot${this.botToken}/getMe`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: '{}',
        signal: AbortSignal.timeout(ZALO_BOT_API_TIMEOUT_MS),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        error_code?: number;
        result?: Record<string, unknown>;
      };

      if (!response.ok || payload.ok === false) {
        this.connected = false;
        const reason =
          payload.description || `Zalo Bot getMe failed (HTTP ${response.status})`;
        this.logger.error(
          { status: response.status, errorCode: payload.error_code },
          `Zalo Bot authentication failed: ${reason}`,
        );
        await this.sendFallbackAlert(
          'Zalo Bot getMe failed on server startup',
          new Error(reason),
          true,
        );
        return;
      }

      const result = payload.result ?? {};
      this.botInfo = {
        id: String(result.id ?? result.bot_id ?? ''),
        name: String(
          result.display_name ??
            result.account_name ??
            result.first_name ??
            result.name ??
            'Zalo Bot',
        ),
        username:
          typeof result.username === 'string' ? result.username : undefined,
      };
      this.connected = true;
      this.lastAlertAt = 0;

      this.logger.info(
        {
          mode: 'bot',
          botId: this.botInfo.id,
          botName: this.botInfo.name,
          chatIdConfigured: Boolean(this.getActiveBotChatId()),
        },
        'Connected to Official Zalo Bot API',
      );
    } catch (err) {
      this.connected = false;
      this.logger.error(
        { err },
        'Failed to reach Official Zalo Bot API during startup; continuing without crashing server',
      );
      await this.sendFallbackAlert(
        'Zalo Bot API unreachable on server startup',
        err,
        true,
      );
    }
  }

  public async recordDiscoveredBotChat(chat: {
    chatId: string;
    chatType?: string;
    lastSender?: string;
    lastText?: string;
    lastSeenAt?: string;
  }): Promise<DiscoveredBotChat[]> {
    const trimmedId = chat.chatId.trim();
    if (!trimmedId) {
      return [];
    }

    const entry: DiscoveredBotChat = {
      chatId: trimmedId,
      chatType: (chat.chatType || (trimmedId.startsWith('zgr-') ? 'GROUP' : 'PRIVATE')).toUpperCase(),
      lastSender: chat.lastSender?.trim() || undefined,
      lastText: chat.lastText?.trim().slice(0, 120) || undefined,
      lastSeenAt: chat.lastSeenAt || new Date().toISOString(),
    };

    const existing =
      (await this.storage.get<DiscoveredBotChat[]>(
        ZALO_BOT_DISCOVERED_CHATS_KEY,
      )) ?? [];

    const byId = new Map<string, DiscoveredBotChat>();
    for (const item of existing) {
      if (item && typeof item.chatId === 'string') {
        byId.set(item.chatId, item);
      }
    }
    byId.set(entry.chatId, entry);

    const merged = Array.from(byId.values())
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, MAX_DISCOVERED_BOT_CHATS);

    await this.storage.set(ZALO_BOT_DISCOVERED_CHATS_KEY, merged);
    return merged;
  }

  public async getDiscoveredBotChats(): Promise<DiscoveredBotChat[]> {
    let chats =
      (await this.storage.get<DiscoveredBotChat[]>(
        ZALO_BOT_DISCOVERED_CHATS_KEY,
      )) ?? [];

    if (this.mode === 'bot' && this.botToken) {
      const polled = await this.pollBotUpdatesForChats();
      if (polled.length > 0) {
        const byId = new Map<string, DiscoveredBotChat>();
        for (const item of chats) {
          if (item?.chatId) {
            byId.set(item.chatId, item);
          }
        }
        for (const item of polled) {
          byId.set(item.chatId, item);
        }
        chats = Array.from(byId.values())
          .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
          .slice(0, MAX_DISCOVERED_BOT_CHATS);

        try {
          await this.storage.set(ZALO_BOT_DISCOVERED_CHATS_KEY, chats);
        } catch (err) {
          this.logger.warn(
            { err },
            'Failed to persist discovered Zalo Bot chats to storage',
          );
        }
      }
    }

    return chats;
  }

  private async pollBotUpdatesForChats(): Promise<DiscoveredBotChat[]> {
    if (!this.botToken) {
      return [];
    }

    const url = `${this.botApiBaseUrl}/bot${this.botToken}/getUpdates`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ timeout: 3 }),
        signal: AbortSignal.timeout(ZALO_BOT_UPDATES_TIMEOUT_MS),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        description?: string;
        error_code?: number;
        result?: unknown;
      };

      if (!response.ok || payload.ok === false || !payload.result) {
        if (!response.ok || payload.ok === false) {
          this.logger.debug(
            { status: response.status, errorCode: payload.error_code, description: payload.description },
            'Zalo Bot getUpdates returned non-ok (normal if webhook is already configured)',
          );
        }
        return [];
      }

      const updates = Array.isArray(payload.result)
        ? payload.result
        : [payload.result];

      const discovered: DiscoveredBotChat[] = [];
      for (const raw of updates) {
        const extracted = extractBotChatFromUpdate(raw);
        if (extracted) {
          discovered.push(extracted);
        }
      }

      return discovered;
    } catch (err) {
      this.logger.debug(
        { err },
        'Zalo Bot getUpdates polling returned no results (normal if webhook is active)',
      );
      return [];
    }
  }

  public getDefaultBotWebhookSecret(): string | null {
    if (!this.botToken) {
      return null;
    }
    return createHash('sha256')
      .update(`notishopee:zalo-bot-webhook:${this.botToken}`, 'utf8')
      .digest('hex')
      .slice(0, 32);
  }

  public async setBotWebhook(
    webhookUrl: string,
    secretToken?: string,
  ): Promise<{ ok: boolean; webhookUrl: string; message: string }> {
    if (this.mode !== 'bot' || !this.botToken) {
      throw new ZaloPermanentError(
        'Server chưa chạy ở chế độ Zalo Bot (thiếu biến ZALO_BOT_TOKEN).',
      );
    }

    const trimmedUrl = webhookUrl.trim();
    if (!trimmedUrl.startsWith('https://')) {
      throw new ZaloPermanentError(
        'Webhook URL của Zalo Bot bắt buộc phải dùng HTTPS.',
      );
    }

    const effectiveSecret =
      secretToken?.trim() ||
      this.getDefaultBotWebhookSecret() ||
      'notishopee_zalo_webhook_secret';

    const endpoint = `${this.botApiBaseUrl}/bot${this.botToken}/setWebhook`;
    const body: Record<string, string> = {
      url: trimmedUrl,
      secret_token: effectiveSecret,
    };

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ZALO_BOT_API_TIMEOUT_MS),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      description?: string;
      error_code?: number;
    };

    if (!response.ok || payload.ok === false) {
      const detail =
        payload.description || `HTTP ${response.status}`;
      throw new ZaloPermanentError(`Đăng ký Webhook Zalo Bot thất bại: ${detail}`);
    }

    this.logger.info(
      { webhookUrl: trimmedUrl, hasSecret: Boolean(body.secret_token) },
      'Registered Official Zalo Bot webhook successfully',
    );

    return {
      ok: true,
      webhookUrl: trimmedUrl,
      message: `Đã bật Webhook Zalo Bot (${trimmedUrl}) thành công! Bây giờ hãy vào nhóm Zalo nhắn "@TênBot /id", bot sẽ tự trả về Group ID ngay.`,
    };
  }

  public async setBotChatId(
    chatId: string,
  ): Promise<{ chatId: string; renderSync: RenderSyncResult }> {
    const trimmed = chatId.trim();
    if (!trimmed) {
      throw new ZaloPermanentError('chatId is required');
    }

    this.runtimeBotChatId = trimmed;
    await this.storage.set(ZALO_BOT_CHAT_ID_STORAGE_KEY, trimmed);
    const renderSync = await this.syncRenderEnvVar('ZALO_BOT_CHAT_ID', trimmed);

    this.logger.info(
      { chatId: trimmed, renderEnvSynced: renderSync.synced },
      'Updated active Zalo Bot chat_id',
    );

    return { chatId: trimmed, renderSync };
  }

  public close(): void {
    this.cancelQrLoginSession();
    this.stopListener(this.api);
    this.api = null;
    this.connected = false;
  }

  public getQrLoginStatus(): ZaloQrSessionSnapshot {
    return { ...this.qrSnapshot };
  }

  public cancelQrLoginSession(): void {
    this.qrSessionId += 1;
    const abortFn = this.qrAbortAction;
    this.qrAbortAction = null;
    if (abortFn) {
      try {
        abortFn();
      } catch {
        // Ignore abort errors
      }
    }

    if (
      this.qrSnapshot.state === 'generating' ||
      this.qrSnapshot.state === 'waiting_scan' ||
      this.qrSnapshot.state === 'scanned'
    ) {
      this.updateQrSnapshot({
        state: 'idle',
        qrImageBase64: null,
        scannedDisplayName: null,
        errorMessage: null,
      });
    }
  }

  public startQrLoginSession(): ZaloQrSessionSnapshot {
    // Abort any existing QR session cleanly before creating a new one
    this.cancelQrLoginSession();

    const currentSessionId = ++this.qrSessionId;
    let expireRetries = 0;
    let capturedCreds: {
      cookie: unknown;
      imei: string;
      userAgent: string;
    } | null = null;

    this.updateQrSnapshot({
      state: 'generating',
      qrImageBase64: null,
      scannedDisplayName: null,
      uid: null,
      renderEnvSynced: null,
      renderEnvSyncMessage: null,
      errorMessage: null,
    });

    const zalo = new Zalo({
      selfListen: false,
      checkUpdate: false,
      logging: false,
    });

    void zalo
      .loginQR({}, (event: LoginQRCallbackEvent) => {
        if (currentSessionId !== this.qrSessionId) {
          return;
        }

        switch (event.type) {
          case LoginQRCallbackEventType.QRCodeGenerated: {
            this.qrAbortAction = event.actions.abort;
            this.updateQrSnapshot({
              state: 'waiting_scan',
              qrImageBase64: event.data.image,
              scannedDisplayName: null,
              errorMessage: null,
            });
            this.logger.info('Generated Zalo login QR code for web UI');
            break;
          }
          case LoginQRCallbackEventType.QRCodeScanned: {
            this.qrAbortAction = event.actions.abort;
            this.updateQrSnapshot({
              state: 'scanned',
              scannedDisplayName: event.data.display_name || 'Tài khoản Zalo',
              errorMessage: null,
            });
            this.logger.info(
              { displayName: event.data.display_name },
              'Zalo QR code scanned; waiting for phone confirmation',
            );
            break;
          }
          case LoginQRCallbackEventType.QRCodeExpired: {
            if (expireRetries < MAX_QR_EXPIRE_RETRIES) {
              expireRetries += 1;
              this.logger.info(
                { retry: expireRetries },
                'Zalo QR code expired; auto-generating a fresh QR code',
              );
              this.updateQrSnapshot({
                state: 'generating',
                qrImageBase64: null,
                errorMessage: null,
              });
              event.actions.retry();
            } else {
              this.qrAbortAction = null;
              this.updateQrSnapshot({
                state: 'expired',
                qrImageBase64: null,
                errorMessage: 'Mã QR đã hết hạn. Vui lòng bấm tạo lại mã mới.',
              });
              event.actions.abort();
            }
            break;
          }
          case LoginQRCallbackEventType.QRCodeDeclined: {
            this.qrAbortAction = null;
            this.updateQrSnapshot({
              state: 'declined',
              qrImageBase64: null,
              errorMessage: 'Đăng nhập đã bị từ chối trên điện thoại.',
            });
            event.actions.abort();
            break;
          }
          case LoginQRCallbackEventType.GotLoginInfo: {
            capturedCreds = {
              cookie: event.data.cookie,
              imei: event.data.imei,
              userAgent: event.data.userAgent,
            };
            break;
          }
        }
      })
      .then(async (api) => {
        if (currentSessionId !== this.qrSessionId) {
          this.stopListener(api);
          return;
        }

        this.qrAbortAction = null;

        if (!capturedCreds) {
          const ctx = api.getContext();
          const serializedJar = api.getCookie().toJSON();
          capturedCreds = {
            cookie: serializedJar?.cookies ?? [],
            imei: ctx.imei,
            userAgent: ctx.userAgent,
          };
        }

        const credentialsB64 = Buffer.from(
          JSON.stringify(capturedCreds),
          'utf8',
        ).toString('base64');

        // Activate new Zalo session immediately in RAM
        const previousApi = this.api;
        this.stopListener(previousApi);
        this.api = api;
        this.connected = true;
        this.lastAlertAt = 0;
        this.startListener(api);

        // Persist to StorageService (Upstash Redis)
        try {
          await this.storage.set(ZALO_CREDENTIALS_STORAGE_KEY, credentialsB64);
        } catch (storageErr) {
          this.logger.error(
            { err: storageErr },
            'Web QR login succeeded, but failed to persist credentials to storage',
          );
        }

        // Sync to Render Environment Variable if RENDER_API_KEY & RENDER_SERVICE_ID are configured
        const renderSync = await this.syncCredentialsToRender(credentialsB64);
        const uid = api.getOwnId();

        this.updateQrSnapshot({
          state: 'success',
          qrImageBase64: null,
          uid,
          renderEnvSynced: renderSync.synced,
          renderEnvSyncMessage: renderSync.message,
          errorMessage: null,
        });

        this.logger.info(
          { uid, renderEnvSynced: renderSync.synced },
          'Zalo session renewed successfully via Web QR UI',
        );
      })
      .catch((err) => {
        if (currentSessionId !== this.qrSessionId) {
          return;
        }

        this.qrAbortAction = null;

        // Preserve explicit declined/expired states
        if (
          this.qrSnapshot.state === 'declined' ||
          this.qrSnapshot.state === 'expired'
        ) {
          return;
        }

        const message = err instanceof Error ? err.message : String(err);
        this.logger.error({ err }, 'Web QR login session failed');
        this.updateQrSnapshot({
          state: 'error',
          qrImageBase64: null,
          errorMessage: message,
        });
      });

    return this.getQrLoginStatus();
  }

  public async syncCredentialsToRender(
    credentialsB64: string,
  ): Promise<RenderSyncResult> {
    return this.syncRenderEnvVar('ZALO_CREDENTIALS_B64', credentialsB64);
  }

  public async syncRenderEnvVar(
    envKey: string,
    value: string,
  ): Promise<RenderSyncResult> {
    if (this.nodeEnv !== 'production') {
      return {
        synced: false,
        message:
          'Đang chạy chế độ Local (development): chỉ lưu cục bộ, không đồng bộ lên Render Production.',
      };
    }

    if (!this.renderApiKey || !this.renderServiceId) {
      return {
        synced: false,
        message:
          'Đã lưu vào Upstash Redis (chưa cấu hình RENDER_API_KEY nên chưa ghi thêm vào Render Env).',
      };
    }

    const url = `https://api.render.com/v1/services/${encodeURIComponent(this.renderServiceId)}/env-vars/${encodeURIComponent(envKey)}`;

    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${this.renderApiKey}`,
        },
        body: JSON.stringify({ value: value.trim() }),
        signal: AbortSignal.timeout(RENDER_API_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        this.logger.warn(
          { envKey, status: response.status, bodyPreview: text.slice(0, 200) },
          `Failed to sync ${envKey} to Render Environment`,
        );
        return {
          synced: false,
          message: `Đã lưu vào Upstash Redis, nhưng Render API báo lỗi HTTP ${response.status}.`,
        };
      }

      this.logger.info(
        { envKey, serviceId: this.renderServiceId },
        `Synced ${envKey} to Render Environment via Render API`,
      );
      return {
        synced: true,
        message: `Đã kích hoạt ngay + lưu Upstash Redis + tự động cập nhật biến ${envKey} trên Render!`,
      };
    } catch (err) {
      this.logger.warn(
        { err, envKey },
        `Network error while syncing ${envKey} to Render Environment`,
      );
      return {
        synced: false,
        message:
          'Đã lưu vào Upstash Redis, nhưng lỗi mạng khi gọi Render API cập nhật biến môi trường.',
      };
    }
  }

  private updateQrSnapshot(patch: Partial<ZaloQrSessionSnapshot>): void {
    this.qrSnapshot = {
      ...this.qrSnapshot,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
  }

  public async reloadCredentials(b64: string): Promise<boolean> {
    return this.authenticate(b64, {
      source: 'reload',
      persistToStorage: true,
      alertTitle: 'Zalo login failed while reloading credentials',
    });
  }

  public async sendGroupMessage(
    message: string,
    groupId?: string,
    attachments?: ZaloAttachmentFile[],
  ): Promise<SendMessageResponse> {
    if (this.mode === 'bot') {
      return this.sendBotMessage(message, groupId, attachments);
    }

    const hasAttachments = Boolean(attachments && attachments.length > 0);
    if (!message.trim() && !hasAttachments) {
      throw new ZaloPermanentError('Cannot send an empty Zalo message');
    }

    const targetGroupId = groupId ?? this.defaultGroupId;
    if (!targetGroupId) {
      throw new ZaloPermanentError(
        'Target Zalo group ID is missing (configure ZALO_GROUP_ID or pass groupId)',
      );
    }

    if (!this.connected || !this.api) {
      throw new ZaloSessionError('Zalo client is not connected');
    }

    try {
      let response: SendMessageResponse;

      if (hasAttachments && attachments) {
        const attachmentSources: AttachmentSource[] = attachments.map((att) => ({
          data: att.data,
          filename: att.filename,
          metadata: {
            totalSize: att.data.byteLength,
          },
        }));

        response = await withTimeout(
          this.api.sendMessage(
            {
              msg: message,
              attachments: attachmentSources,
            },
            targetGroupId,
            ThreadType.Group,
          ),
          ZALO_ATTACHMENT_UPLOAD_TIMEOUT_MS,
          `Timed out uploading ${attachments.length} attachment(s) to Zalo WebSocket`,
        );
      } else {
        response = await this.api.sendMessage(
          message,
          targetGroupId,
          ThreadType.Group,
        );
      }

      this.logger.info(
        {
          mode: 'personal',
          groupId: targetGroupId,
          msgId: response.message?.msgId ?? null,
          attachmentCount: response.attachment?.length ?? 0,
        },
        'Sent Zalo group message',
      );

      return response;
    } catch (err) {
      if (isSessionExpiredError(err)) {
        this.markDisconnected('Zalo session expired while sending message', err);
        throw new ZaloSessionError('Zalo session expired while sending message', {
          cause: err,
        });
      }

      this.logger.error(
        { err, groupId: targetGroupId, hasAttachments },
        'Failed to send Zalo group message',
      );
      throw err;
    }
  }

  private splitBotMessageChunks(text: string, maxLen = 1900): string[] {
    if (text.length <= maxLen) {
      return [text];
    }

    const chunks: string[] = [];
    const lines = text.split('\n');
    let current = '';

    for (const line of lines) {
      if (line.length > maxLen) {
        if (current) {
          chunks.push(current.trimEnd());
          current = '';
        }
        for (let i = 0; i < line.length; i += maxLen) {
          chunks.push(line.slice(i, i + maxLen));
        }
        continue;
      }

      const candidate = current ? `${current}\n${line}` : line;
      if (candidate.length > maxLen) {
        if (current) {
          chunks.push(current.trimEnd());
        }
        current = line;
      } else {
        current = candidate;
      }
    }

    if (current.trim()) {
      chunks.push(current.trimEnd());
    }

    return chunks;
  }

  private async sendBotMessage(
    message: string,
    groupId?: string,
    attachments?: ZaloAttachmentFile[],
  ): Promise<SendMessageResponse> {
    const trimmedMessage = message.trim();
    if (!trimmedMessage) {
      throw new ZaloPermanentError('Cannot send an empty Zalo Bot message');
    }

    const targetChatId = groupId?.trim() || this.getActiveBotChatId();
    if (!targetChatId) {
      throw new ZaloPermanentError(
        'Chưa cấu hình ZALO_BOT_CHAT_ID (mã nhóm zgr-...). Hãy nhắn tag @bot trong nhóm rồi bấm "Tìm Group ID" trên Dashboard.',
      );
    }

    if (!this.botToken) {
      throw new ZaloSessionError('ZALO_BOT_TOKEN is not configured');
    }

    if (attachments && attachments.length > 0) {
      this.logger.warn(
        { chatId: targetChatId, attachmentCount: attachments.length },
        'Official Zalo Bot API does not support direct PDF attachments; sending text notification only',
      );
    }

    const url = `${this.botApiBaseUrl}/bot${this.botToken}/sendMessage`;
    const chunks = this.splitBotMessageChunks(trimmedMessage, 1900);
    let lastMsgId = '';

    try {
      for (const chunk of chunks) {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            chat_id: targetChatId,
            text: chunk,
          }),
          signal: AbortSignal.timeout(ZALO_BOT_API_TIMEOUT_MS),
        });

        const payload = (await response.json().catch(() => ({}))) as {
          ok?: boolean;
          description?: string;
          error_code?: number;
          result?: {
            message_id?: string | number;
          };
        };

        if (!response.ok || payload.ok === false) {
          const statusCode = payload.error_code ?? response.status;
          const detail =
            payload.description || `Zalo Bot API error (HTTP ${response.status})`;

          if (
            response.status === 401 ||
            response.status === 403 ||
            statusCode === 401 ||
            statusCode === 403
          ) {
            this.connected = false;
            const sessionErr = new ZaloSessionError(
              `Zalo Bot token invalid or unauthorized: ${detail}`,
            );
            void this.sendFallbackAlert(
              'Zalo Bot token rejected while sending message',
              sessionErr,
            );
            throw sessionErr;
          }

          if (response.status === 429 || response.status >= 500) {
            const transientErr = new Error(
              `Zalo Bot API temporary error (${response.status}): ${detail}`,
            ) as Error & { code?: number };
            transientErr.code = response.status;
            throw transientErr;
          }

          throw new ZaloPermanentError(
            `Zalo Bot API rejected message: ${detail}`,
          );
        }

        if (payload.result?.message_id !== undefined) {
          lastMsgId = String(payload.result.message_id);
        }
      }

      this.connected = true;

      this.logger.info(
        {
          mode: 'bot',
          chatId: targetChatId,
          msgId: lastMsgId || null,
          chunkCount: chunks.length,
        },
        'Sent Zalo Bot group message',
      );

      return {
        message: { msgId: lastMsgId },
        attachment: [],
      } as unknown as SendMessageResponse;
    } catch (err) {
      if (
        err instanceof ZaloSessionError ||
        err instanceof ZaloPermanentError
      ) {
        throw err;
      }

      this.logger.error(
        { err, chatId: targetChatId },
        'Failed to send Zalo Bot message',
      );
      throw err;
    }
  }

  private async authenticate(
    b64: string,
    context: {
      source: 'storage' | 'env' | 'reload';
      persistToStorage: boolean;
      alertTitle: string;
    },
  ): Promise<boolean> {
    const previousApi = this.api;

    try {
      const credentials = decodeZaloCredentials(b64);
      const zalo = new Zalo({
        selfListen: false,
        checkUpdate: false,
        logging: false,
      });

      const api = await zalo.login(credentials);

      // Cleanly close previous WebSocket listener before starting the new one
      this.stopListener(previousApi);

      this.api = api;
      this.connected = true;
      this.lastAlertAt = 0;

      this.startListener(api);

      if (context.persistToStorage) {
        try {
          await this.storage.set(ZALO_CREDENTIALS_STORAGE_KEY, b64.trim());
        } catch (storageErr) {
          this.logger.error(
            { err: storageErr },
            'Zalo login succeeded, but failed to persist credentials to storage',
          );
        }
        await this.syncCredentialsToRender(b64.trim());
      }

      this.logger.info(
        { source: context.source, uid: api.getOwnId() },
        'Connected to Zalo personal account',
      );

      return true;
    } catch (err) {
      this.stopListener(previousApi);
      this.api = null;
      this.connected = false;

      this.logger.error(
        { err, source: context.source },
        'Zalo authentication failed; continuing without crashing server',
      );

      await this.sendFallbackAlert(context.alertTitle, err, true);
      return false;
    }
  }

  /**
   * Starts zca-js WebSocket listener (required for async PDF/file upload `file_done` callbacks
   * and automatic WebSocket keep-alive pings).
   */
  private startListener(api: API): void {
    try {
      api.listener.on('connected', () => {
        this.logger.info(
          'Zalo WebSocket listener connected (async file upload & keep-alive ready)',
        );
      });

      api.listener.on('error', (err) => {
        this.logger.warn({ err }, 'Zalo WebSocket listener encountered an error');
      });

      api.listener.on('closed', (code, reason) => {
        if (this.api !== api) {
          return;
        }

        if (code === CloseReason.ManualClosure) {
          return;
        }

        const reasonLabel =
          code === CloseReason.DuplicateConnection
            ? 'DuplicateConnection (another Zalo Web tab opened)'
            : code === CloseReason.KickConnection
              ? 'KickConnection (session logged out on phone)'
              : `code=${code} ${reason || ''}`.trim();

        this.markDisconnected(
          `Zalo WebSocket session closed (${reasonLabel})`,
          new ZaloSessionError(`Zalo WebSocket closed: ${reasonLabel}`),
        );
      });

      api.listener.start({ retryOnClose: true });
    } catch (err) {
      this.logger.warn(
        { err },
        'Failed to start Zalo WebSocket listener; text messages still work, but PDF file uploads may timeout',
      );
    }
  }

  private stopListener(apiInstance: API | null): void {
    if (!apiInstance) {
      return;
    }

    try {
      apiInstance.listener.removeAllListeners();
      apiInstance.listener.stop();
    } catch {
      // Ignore cleanup errors when socket was not open
    }
  }

  private markDisconnected(reason: string, error: unknown): void {
    const wasConnected = this.connected;
    const currentApi = this.api;
    this.connected = false;
    this.api = null;
    this.stopListener(currentApi);

    this.logger.error({ err: error }, reason);
    void this.sendFallbackAlert(reason, error, wasConnected);
  }

  private async sendFallbackAlert(
    title: string,
    error: unknown,
    bypassCooldown = false,
  ): Promise<void> {
    if (!this.fallbackWebhookUrl) {
      return;
    }

    const now = Date.now();
    if (!bypassCooldown && now - this.lastAlertAt < ALERT_COOLDOWN_MS) {
      return;
    }
    this.lastAlertAt = now;

    const detail = error instanceof Error ? error.message : String(error);
    const alertText = `[NotiShopee ALERT] ${title}\nReason: ${detail}\nTime: ${new Date().toISOString()}`;

    const body = this.buildFallbackPayload(this.fallbackWebhookUrl, alertText);

    try {
      const response = await fetch(this.fallbackWebhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(FALLBACK_WEBHOOK_TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.warn(
          { status: response.status },
          'Fallback alert webhook responded with non-2xx status',
        );
      }
    } catch (webhookErr) {
      this.logger.warn(
        { err: webhookErr },
        'Failed to deliver fallback webhook alert',
      );
    }
  }

  private buildFallbackPayload(
    webhookUrl: string,
    alertText: string,
  ): Record<string, unknown> {
    const lowerUrl = webhookUrl.toLowerCase();

    if (
      lowerUrl.includes('discord.com/api/webhooks/') ||
      lowerUrl.includes('discordapp.com/api/webhooks/')
    ) {
      return { content: alertText };
    }

    if (lowerUrl.includes('hooks.slack.com/')) {
      return { text: alertText };
    }

    if (lowerUrl.includes('api.telegram.org/')) {
      return { text: alertText };
    }

    return {
      text: alertText,
      content: alertText,
      message: alertText,
      service: 'noti-shopee',
      timestamp: new Date().toISOString(),
    };
  }
}
