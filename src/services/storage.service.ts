import { Redis } from '@upstash/redis';

export type StorageMode = 'upstash' | 'memory';

export interface StorageServiceOptions {
  upstashUrl?: string;
  upstashToken?: string;
  cleanupIntervalMs?: number;
}

interface MemoryEntry {
  value: unknown;
  expiresAt: number | null;
}

const DEFAULT_CLEANUP_INTERVAL_MS = 60_000;

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

export class StorageService {
  public readonly mode: StorageMode;

  private readonly redis: Redis | null;
  private readonly memoryStore = new Map<string, MemoryEntry>();
  private readonly cleanupTimer: NodeJS.Timeout | null;

  constructor(options: StorageServiceOptions = {}) {
    const {
      upstashUrl,
      upstashToken,
      cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
    } = options;

    if (upstashUrl && upstashToken) {
      this.redis = new Redis({
        url: upstashUrl,
        token: upstashToken,
      });
      this.mode = 'upstash';
      this.cleanupTimer = null;
    } else {
      this.redis = null;
      this.mode = 'memory';
      this.cleanupTimer = setInterval(() => {
        this.pruneExpiredEntries();
      }, cleanupIntervalMs);
      this.cleanupTimer.unref();
    }
  }

  public async get<T>(key: string): Promise<T | null> {
    if (this.redis) {
      const value = await this.redis.get<T>(key);
      return value ?? null;
    }

    const entry = this.memoryStore.get(key);
    if (!entry) {
      return null;
    }

    if (this.isExpired(entry)) {
      this.memoryStore.delete(key);
      return null;
    }

    return cloneValue(entry.value) as T;
  }

  public async set<T>(
    key: string,
    value: T,
    ttlSeconds?: number,
  ): Promise<void> {
    if (ttlSeconds !== undefined) {
      if (!Number.isFinite(ttlSeconds)) {
        throw new RangeError('ttlSeconds must be a finite number');
      }
      if (ttlSeconds <= 0) {
        await this.del(key);
        return;
      }
    }

    if (this.redis) {
      if (ttlSeconds !== undefined) {
        await this.redis.set(key, value, { ex: Math.ceil(ttlSeconds) });
      } else {
        await this.redis.set(key, value);
      }
      return;
    }

    const expiresAt =
      ttlSeconds !== undefined ? Date.now() + ttlSeconds * 1000 : null;

    this.memoryStore.set(key, {
      value: cloneValue(value),
      expiresAt,
    });
  }

  public async setIfNotExists<T>(
    key: string,
    value: T,
    ttlSeconds: number,
  ): Promise<boolean> {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new RangeError('ttlSeconds must be a positive finite number');
    }

    if (this.redis) {
      const result = await this.redis.set(key, value, {
        nx: true,
        ex: Math.ceil(ttlSeconds),
      });
      return result === 'OK';
    }

    const existing = this.memoryStore.get(key);
    if (existing) {
      if (this.isExpired(existing)) {
        this.memoryStore.delete(key);
      } else {
        return false;
      }
    }

    this.memoryStore.set(key, {
      value: cloneValue(value),
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
    return true;
  }

  public async del(key: string): Promise<void> {
    if (this.redis) {
      await this.redis.del(key);
      return;
    }

    this.memoryStore.delete(key);
  }

  public close(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
    }
  }

  private isExpired(entry: MemoryEntry): boolean {
    return entry.expiresAt !== null && Date.now() >= entry.expiresAt;
  }

  private pruneExpiredEntries(): void {
    const now = Date.now();
    for (const [key, entry] of this.memoryStore.entries()) {
      if (entry.expiresAt !== null && now >= entry.expiresAt) {
        this.memoryStore.delete(key);
      }
    }
  }
}
