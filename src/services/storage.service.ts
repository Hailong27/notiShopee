import { Redis } from '@upstash/redis';

export type StorageMode = 'upstash' | 'memory';

export interface StorageServiceOptions {
  upstashUrl?: string;
  upstashToken?: string;
  keyPrefix?: string;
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
  public readonly keyPrefix: string;

  private readonly redis: Redis | null;
  private readonly memoryStore = new Map<string, MemoryEntry>();
  private readonly cleanupTimer: NodeJS.Timeout | null;

  constructor(options: StorageServiceOptions = {}) {
    const {
      upstashUrl,
      upstashToken,
      keyPrefix = '',
      cleanupIntervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
    } = options;
    this.keyPrefix = keyPrefix;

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

  private prefixKey(key: string): string {
    return this.keyPrefix ? `${this.keyPrefix}${key}` : key;
  }

  public async get<T>(key: string): Promise<T | null> {
    const namespacedKey = this.prefixKey(key);
    if (this.redis) {
      const value = await this.redis.get<T>(namespacedKey);
      return value ?? null;
    }

    const entry = this.memoryStore.get(namespacedKey);
    if (!entry) {
      return null;
    }

    if (this.isExpired(entry)) {
      this.memoryStore.delete(namespacedKey);
      return null;
    }

    return cloneValue(entry.value) as T;
  }

  public async set<T>(
    key: string,
    value: T,
    ttlSeconds?: number,
  ): Promise<void> {
    const namespacedKey = this.prefixKey(key);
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
        await this.redis.set(namespacedKey, value, { ex: Math.ceil(ttlSeconds) });
      } else {
        await this.redis.set(namespacedKey, value);
      }
      return;
    }

    const expiresAt =
      ttlSeconds !== undefined ? Date.now() + ttlSeconds * 1000 : null;

    this.memoryStore.set(namespacedKey, {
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

    const namespacedKey = this.prefixKey(key);

    if (this.redis) {
      const result = await this.redis.set(namespacedKey, value, {
        nx: true,
        ex: Math.ceil(ttlSeconds),
      });
      return result === 'OK';
    }

    const existing = this.memoryStore.get(namespacedKey);
    if (existing) {
      if (this.isExpired(existing)) {
        this.memoryStore.delete(namespacedKey);
      } else {
        return false;
      }
    }

    this.memoryStore.set(namespacedKey, {
      value: cloneValue(value),
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
    return true;
  }

  public async del(key: string): Promise<void> {
    const namespacedKey = this.prefixKey(key);
    if (this.redis) {
      await this.redis.del(namespacedKey);
      return;
    }

    this.memoryStore.delete(namespacedKey);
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
