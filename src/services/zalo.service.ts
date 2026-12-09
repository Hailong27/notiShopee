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

const ALERT_COOLDOWN_MS = 60_000;
const FALLBACK_WEBHOOK_TIMEOUT_MS = 8_000;
const ZALO_ATTACHMENT_UPLOAD_TIMEOUT_MS = 45_000;
const RENDER_API_TIMEOUT_MS = 12_000;
const MAX_QR_EXPIRE_RETRIES = 2;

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
  private readonly envCredentialsB64?: string;
  private readonly defaultGroupId?: string;
  private readonly fallbackWebhookUrl?: string;
  private readonly renderApiKey?: string;
  private readonly renderServiceId?: string;

  private api: API | null = null;
  private connected = false;
  private lastAlertAt = 0;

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
    this.envCredentialsB64 = options.credentialsB64;
    this.defaultGroupId = options.defaultGroupId;
    this.fallbackWebhookUrl = options.fallbackWebhookUrl;
    this.renderApiKey = options.renderApiKey;
    this.renderServiceId = options.renderServiceId;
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
    if (!this.renderApiKey || !this.renderServiceId) {
      return {
        synced: false,
        message:
          'Đã lưu vào Upstash Redis (chưa cấu hình RENDER_API_KEY nên chưa ghi thêm vào Render Env).',
      };
    }

    const url = `https://api.render.com/v1/services/${encodeURIComponent(this.renderServiceId)}/env-vars/ZALO_CREDENTIALS_B64`;

    try {
      const response = await fetch(url, {
        method: 'PUT',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${this.renderApiKey}`,
        },
        body: JSON.stringify({ value: credentialsB64.trim() }),
        signal: AbortSignal.timeout(RENDER_API_TIMEOUT_MS),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => '');
        this.logger.warn(
          { status: response.status, bodyPreview: text.slice(0, 200) },
          'Failed to sync ZALO_CREDENTIALS_B64 to Render Environment',
        );
        return {
          synced: false,
          message: `Đã lưu vào Upstash Redis, nhưng Render API báo lỗi HTTP ${response.status}.`,
        };
      }

      this.logger.info(
        { serviceId: this.renderServiceId },
        'Synced ZALO_CREDENTIALS_B64 to Render Environment via Render API',
      );
      return {
        synced: true,
        message:
          'Đã kích hoạt ngay + lưu Upstash Redis + tự động cập nhật biến ZALO_CREDENTIALS_B64 trên Render!',
      };
    } catch (err) {
      this.logger.warn(
        { err },
        'Network error while syncing ZALO_CREDENTIALS_B64 to Render Environment',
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
