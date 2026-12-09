import type { FastifyPluginAsync } from 'fastify';
import type { QueueService } from '../services/queue.service.js';
import type { StorageMode, StorageService } from '../services/storage.service.js';
import type { ZaloService } from '../services/zalo.service.js';

export interface HealthRouteOptions {
  storage: StorageService;
  zalo: ZaloService;
  queue: QueueService;
}

export interface HealthResponse {
  status: 'ok';
  uptime: number;
  storageMode: StorageMode;
  zaloConnected: boolean;
  queueLength: number;
  timestamp: string;
}

export const healthRoute: FastifyPluginAsync<HealthRouteOptions> = async (
  app,
  options,
) => {
  const { storage, zalo, queue } = options;

  app.get('/health', async (_request, reply) => {
    const payload: HealthResponse = {
      status: 'ok',
      uptime: Number(process.uptime().toFixed(2)),
      storageMode: storage.mode,
      zaloConnected: zalo.isConnected(),
      queueLength: queue.getLength(),
      timestamp: new Date().toISOString(),
    };

    return reply.code(200).send(payload);
  });
};
