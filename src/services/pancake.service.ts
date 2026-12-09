import type { FastifyBaseLogger } from 'fastify';
import {
  parsePancakeWebhookOrder,
  type NormalizedPancakeOrder,
} from '../utils/pancake-mapper.js';

const PANCAKE_HTTP_TIMEOUT_MS = 15_000;
const PAGE_SIZE = 50;
const MAX_PAGES = 5;

interface PancakeOrdersApiResponse {
  success?: boolean;
  data?: unknown[];
  page_number?: number;
  page_size?: number;
  total_entries?: number;
  total_pages?: number;
  message?: string;
}

export interface PancakeServiceOptions {
  logger: FastifyBaseLogger;
  apiKey?: string;
  shopId?: string;
  apiBaseUrl?: string;
  shopeeOnly?: boolean;
}

export class PancakeService {
  private readonly logger: FastifyBaseLogger;
  private readonly apiKey?: string;
  private readonly shopId?: string;
  private readonly apiBaseUrl: string;
  private readonly shopeeOnly: boolean;

  constructor(options: PancakeServiceOptions) {
    this.logger = options.logger;
    this.apiKey = options.apiKey?.trim() || undefined;
    this.shopId = options.shopId?.trim() || undefined;
    this.apiBaseUrl = (
      options.apiBaseUrl ?? 'https://pos.pages.fm/api/v1'
    ).replace(/\/+$/, '');
    this.shopeeOnly = Boolean(options.shopeeOnly);
  }

  public isConfigured(): boolean {
    return Boolean(this.apiKey && this.shopId);
  }

  /**
   * Fetches recent orders from Pancake POS Open API (paginated up to MAX_PAGES * PAGE_SIZE)
   * updated within the last `lookbackDays` days.
   */
  public async fetchRecentOrders(options?: {
    lookbackDays?: number;
    nowMs?: number;
  }): Promise<NormalizedPancakeOrder[]> {
    if (!this.apiKey || !this.shopId) {
      return [];
    }

    const nowMs = options?.nowMs ?? Date.now();
    const lookbackDays = Math.max(1, options?.lookbackDays ?? 8);
    const startSec = Math.floor(
      (nowMs - lookbackDays * 24 * 60 * 60 * 1000) / 1000,
    );
    const endSec = Math.floor(nowMs / 1000);

    const results: NormalizedPancakeOrder[] = [];
    const seenOrderSns = new Set<string>();

    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = new URL(
        `${this.apiBaseUrl}/shops/${encodeURIComponent(this.shopId)}/orders`,
      );
      url.searchParams.set('api_key', this.apiKey);
      url.searchParams.set('page_size', String(PAGE_SIZE));
      url.searchParams.set('page_number', String(page));
      url.searchParams.set('startDateTime', String(startSec));
      url.searchParams.set('endDateTime', String(endSec));
      url.searchParams.set('updateStatus', 'updated_at');

      const response = await fetch(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(PANCAKE_HTTP_TIMEOUT_MS),
      });

      const payload = (await response
        .json()
        .catch(() => ({}))) as PancakeOrdersApiResponse;

      if (!response.ok || payload.success === false) {
        throw new Error(
          `Pancake Open API error (HTTP ${response.status}): ${payload.message || 'request failed'}`,
        );
      }

      const rawItems = Array.isArray(payload.data) ? payload.data : [];
      for (const rawOrder of rawItems) {
        const normalized = parsePancakeWebhookOrder(rawOrder);
        if (!normalized) {
          continue;
        }
        if (this.shopeeOnly && !normalized.isShopeeOrder) {
          continue;
        }
        if (seenOrderSns.has(normalized.orderSn)) {
          continue;
        }
        seenOrderSns.add(normalized.orderSn);
        results.push(normalized);
      }

      const totalPages =
        typeof payload.total_pages === 'number' && payload.total_pages > 0
          ? payload.total_pages
          : rawItems.length < PAGE_SIZE
            ? page
            : MAX_PAGES;

      if (page >= totalPages || rawItems.length < PAGE_SIZE) {
        break;
      }
    }

    this.logger.info(
      { fetchedCount: results.length, lookbackDays },
      'Fetched recent orders from Pancake POS Open API',
    );

    return results;
  }
}
