import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  isTransientZaloError,
  type ZaloAttachmentFile,
  type ZaloService,
} from './zalo.service.js';

export interface QueuePreparedPayload {
  message: string;
  attachments?: ZaloAttachmentFile[];
}

export type QueueMessageBuilder = () => Promise<
  string | QueuePreparedPayload | null
>;

export interface EnqueueJobOptions {
  groupId?: string;
  dryRun?: boolean;
  meta?: Record<string, unknown>;
  onSuccess?: () => Promise<void> | void;
  onError?: (err: unknown) => Promise<void> | void;
  onFinally?: () => Promise<void> | void;
}

export interface QueueJob {
  id: string;
  message?: string;
  attachments?: ZaloAttachmentFile[];
  prepareMessage?: QueueMessageBuilder;
  groupId?: string;
  dryRun?: boolean;
  meta?: Record<string, unknown>;
  onSuccess?: () => Promise<void> | void;
  onError?: (err: unknown) => Promise<void> | void;
  onFinally?: () => Promise<void> | void;
  enqueuedAt: number;
  attempts: number;
}

export interface QueueServiceOptions {
  zaloService: Pick<ZaloService, 'sendGroupMessage'>;
  logger: FastifyBaseLogger;
  minDelayMs?: number;
  maxDelayMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
}

const DEFAULT_MIN_DELAY_MS = 4_000;
const DEFAULT_MAX_DELAY_MS = 6_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 2_000;
const BACKOFF_JITTER_MS = 500;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class QueueService {
  private readonly zaloService: Pick<ZaloService, 'sendGroupMessage'>;
  private readonly logger: FastifyBaseLogger;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;

  private readonly queue: QueueJob[] = [];
  private activeJob: QueueJob | null = null;
  private processing = false;
  private stopped = false;
  private lastSentAt: number | null = null;
  private readonly abortController = new AbortController();

  constructor(options: QueueServiceOptions) {
    this.zaloService = options.zaloService;
    this.logger = options.logger;
    this.minDelayMs = options.minDelayMs ?? DEFAULT_MIN_DELAY_MS;
    this.maxDelayMs = Math.max(
      this.minDelayMs,
      options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
    );
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
  }

  public enqueue(
    message: string,
    groupId?: string,
    options?: Omit<EnqueueJobOptions, 'groupId'>,
  ): string {
    return this.pushJob({
      id: randomUUID(),
      message,
      groupId,
      dryRun: options?.dryRun,
      meta: options?.meta,
      onSuccess: options?.onSuccess,
      onError: options?.onError,
      onFinally: options?.onFinally,
      enqueuedAt: Date.now(),
      attempts: 0,
    });
  }

  public enqueueTask(
    prepareMessage: QueueMessageBuilder,
    options?: EnqueueJobOptions,
  ): string {
    return this.pushJob({
      id: randomUUID(),
      prepareMessage,
      groupId: options?.groupId,
      dryRun: options?.dryRun,
      meta: options?.meta,
      onSuccess: options?.onSuccess,
      onError: options?.onError,
      onFinally: options?.onFinally,
      enqueuedAt: Date.now(),
      attempts: 0,
    });
  }

  public getLength(): number {
    return this.queue.length + (this.activeJob ? 1 : 0);
  }

  public stop(): void {
    this.stopped = true;
    this.abortController.abort();

    // Release resources (e.g. dedup locks) held by unstarted queued jobs
    while (this.queue.length > 0) {
      const remainingJob = this.queue.shift();
      if (remainingJob?.onFinally) {
        void Promise.resolve(remainingJob.onFinally()).catch((err) => {
          this.logger.warn(
            { err, jobId: remainingJob.id },
            'Error running onFinally cleanup during queue stop',
          );
        });
      }
    }
  }

  private pushJob(job: QueueJob): string {
    if (this.stopped) {
      this.logger.warn(
        { jobId: job.id, meta: job.meta },
        'Queue is stopped; rejecting new job',
      );
      if (job.onFinally) {
        void Promise.resolve(job.onFinally()).catch(() => {});
      }
      return job.id;
    }

    this.queue.push(job);
    this.logger.info(
      { jobId: job.id, queueLength: this.getLength(), ...job.meta },
      'Enqueued background notification job',
    );

    if (!this.processing) {
      void this.processLoop();
    }

    return job.id;
  }

  private async processLoop(): Promise<void> {
    if (this.processing) {
      return;
    }
    this.processing = true;

    try {
      while (!this.stopped && this.queue.length > 0) {
        const job = this.queue.shift();
        if (!job) {
          continue;
        }

        this.activeJob = job;

        try {
          const payload = await this.resolvePayload(job);
          if (this.stopped) {
            break;
          }

          if (payload === null) {
            this.logger.info(
              { jobId: job.id, ...job.meta },
              'Queue task returned no message; skipping Zalo delivery',
            );
            continue;
          }

          await this.waitAntiSpamDelay();
          if (this.stopped) {
            break;
          }

          const delivered = await this.deliverWithRetry(job, payload);
          if (delivered && job.onSuccess) {
            try {
              await job.onSuccess();
            } catch (hookErr) {
              this.logger.error(
                { err: hookErr, jobId: job.id, ...job.meta },
                'Error running job onSuccess callback after Zalo delivery',
              );
            }
          }
        } catch (err) {
          this.logger.error(
            { err, jobId: job.id, ...job.meta },
            'Unexpected error while processing queue job',
          );
        } finally {
          if (job.onFinally) {
            try {
              await job.onFinally();
            } catch (finallyErr) {
              this.logger.warn(
                { err: finallyErr, jobId: job.id, ...job.meta },
                'Error running job onFinally cleanup',
              );
            }
          }
          this.activeJob = null;
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private async resolvePayload(
    job: QueueJob,
  ): Promise<QueuePreparedPayload | null> {
    if (!job.prepareMessage) {
      if (job.message === undefined) {
        return null;
      }
      return {
        message: job.message,
        attachments: job.attachments,
      };
    }

    for (let retryIndex = 0; retryIndex <= this.maxRetries; retryIndex++) {
      if (this.stopped) {
        return null;
      }

      try {
        const result = await job.prepareMessage();
        if (result === null) {
          return null;
        }
        if (typeof result === 'string') {
          return { message: result };
        }
        return result;
      } catch (err) {
        const canRetry =
          retryIndex < this.maxRetries && isTransientZaloError(err);

        if (!canRetry) {
          this.logger.error(
            { err, jobId: job.id, attempt: retryIndex + 1, ...job.meta },
            'Failed to prepare notification message for queue job',
          );
          return null;
        }

        const backoffMs =
          this.baseBackoffMs * 2 ** retryIndex +
          Math.floor(Math.random() * BACKOFF_JITTER_MS);

        this.logger.warn(
          {
            err,
            jobId: job.id,
            attempt: retryIndex + 1,
            backoffMs,
            ...job.meta,
          },
          'Transient error preparing queue message; retrying',
        );

        await sleep(backoffMs, this.abortController.signal);
      }
    }

    return null;
  }

  private async waitAntiSpamDelay(): Promise<void> {
    if (this.lastSentAt === null) {
      return;
    }

    const requiredDelay = this.getRandomDelayMs();
    const elapsed = Date.now() - this.lastSentAt;
    const remaining = requiredDelay - elapsed;

    if (remaining > 0) {
      this.logger.debug(
        { delayMs: remaining },
        'Applying anti-spam delay before sending next Zalo message',
      );
      await sleep(remaining, this.abortController.signal);
    }
  }

  private async deliverWithRetry(
    job: QueueJob,
    payload: QueuePreparedPayload,
  ): Promise<boolean> {
    if (job.dryRun) {
      this.lastSentAt = Date.now();
      this.logger.info(
        {
          jobId: job.id,
          ...job.meta,
          messagePreview: payload.message,
          attachmentFiles: (payload.attachments ?? []).map((a) => ({
            filename: a.filename,
            bytes: a.data.byteLength,
          })),
        },
        '[DRY-RUN] Skipped live Zalo send and treated delivery as successful',
      );
      return true;
    }

    for (let retryIndex = 0; retryIndex <= this.maxRetries; retryIndex++) {
      if (this.stopped) {
        return false;
      }

      job.attempts = retryIndex + 1;

      try {
        await this.zaloService.sendGroupMessage(
          payload.message,
          job.groupId,
          payload.attachments,
        );
        this.lastSentAt = Date.now();
        return true;
      } catch (err) {
        this.lastSentAt = Date.now();

        const canRetry =
          retryIndex < this.maxRetries && isTransientZaloError(err);

        if (!canRetry) {
          this.logger.error(
            {
              err,
              jobId: job.id,
              attempts: job.attempts,
              retryable: isTransientZaloError(err),
              ...job.meta,
            },
            'Dropping Zalo message job after permanent error or exhausted retries',
          );
          if (job.onError) {
            try {
              await job.onError(err);
            } catch (errorHookErr) {
              this.logger.warn(
                { err: errorHookErr, jobId: job.id },
                'Error running job onError callback',
              );
            }
          }
          return false;
        }

        const backoffMs =
          this.baseBackoffMs * 2 ** retryIndex +
          Math.floor(Math.random() * BACKOFF_JITTER_MS);

        this.logger.warn(
          {
            err,
            jobId: job.id,
            attempt: job.attempts,
            maxAttempts: this.maxRetries + 1,
            backoffMs,
            ...job.meta,
          },
          'Transient error sending Zalo message; scheduling retry',
        );

        await sleep(backoffMs, this.abortController.signal);
      }
    }

    return false;
  }

  private getRandomDelayMs(): number {
    if (this.maxDelayMs <= this.minDelayMs) {
      return this.minDelayMs;
    }
    return (
      this.minDelayMs +
      Math.floor(Math.random() * (this.maxDelayMs - this.minDelayMs + 1))
    );
  }
}
