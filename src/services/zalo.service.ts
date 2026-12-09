import type { FastifyBaseLogger } from 'fastify';
import {
  CloseReason,
  ThreadType,
  Zalo,
  ZaloApiError,
  type API,
  type AttachmentSource,
  type Credentials,
  type SendMessageResponse,
} from 'zca-js';
import { z } from 'zod';
import type { StorageService } from './storage.service.js';

export const ZALO_CREDENTIALS_STORAGE_KEY = 'zalo:credentials';

const ALERT_COOLDOWN_MS = 60_000;
const FALLBACK_WEBHOOK_TIMEOUT_MS = 8_000;
const ZALO_ATTACHMENT_UPLOAD_TIMEOUT_MS = 45_000;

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
  credentialsB64?: string;
  defaultGroupId?: string;
  fallbackWebhookUrl?: string;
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
  private readonly envCredentialsB64?: string;
  private readonly defaultGroupId?: string;
  private readonly fallbackWebhookUrl?: string;

  private api: API | null = null;
  private connected = false;
  private lastAlertAt = 0;

  constructor(options: ZaloServiceOptions) {
    this.storage = options.storage;
    this.logger = options.logger;
    this.envCredentialsB64 = options.credentialsB64;
    this.defaultGroupId = options.defaultGroupId;
    this.fallbackWebhookUrl = options.fallbackWebhookUrl;
  }

  public async init(): Promise<void> {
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
        'ZALO_CREDENTIALS_B64 is not configured; server started with zaloConnected=false',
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
    return this.connected && this.api !== null;
  }

  public close(): void {
    this.stopListener(this.api);
    this.api = null;
    this.connected = false;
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
