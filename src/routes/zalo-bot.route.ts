import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { ZaloService } from '../services/zalo.service.js';

export interface ZaloBotRouteOptions {
  zalo: ZaloService;
  webhookSecret?: string;
}

function verifyWebhookSecret(provided: string, expected: string): boolean {
  const a = createHash('sha256').update(provided, 'utf8').digest();
  const b = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const zaloBotRoute: FastifyPluginAsync<ZaloBotRouteOptions> = async (
  app,
  options,
) => {
  const { zalo, webhookSecret } = options;

  app.get('/webhooks/zalo-bot', async (_request, reply) => {
    return reply.code(200).send({
      status: 'ok',
      endpoint: '/webhooks/zalo-bot',
      mode: zalo.getMode(),
    });
  });

  app.post('/webhooks/zalo-bot', async (request, reply) => {
    if (webhookSecret) {
      const headerValue = request.headers['x-bot-api-secret-token'];
      const provided =
        typeof headerValue === 'string' ? headerValue.trim() : '';

      if (!provided || !verifyWebhookSecret(provided, webhookSecret)) {
        request.log.warn(
          { hasHeader: Boolean(provided) },
          'Rejected Zalo Bot webhook with invalid X-Bot-Api-Secret-Token',
        );
        return reply.code(401).send({
          statusCode: 401,
          error: 'Unauthorized',
          message: 'Invalid or missing X-Bot-Api-Secret-Token header',
        });
      }
    }

    const body = asRecord(request.body);
    const resultObj = asRecord(body?.result);
    const msg =
      asRecord(body?.message) ??
      asRecord(resultObj?.message) ??
      body;

    const chat = asRecord(msg?.chat);
    const from = asRecord(msg?.from);

    const chatId =
      typeof chat?.id === 'string' || typeof chat?.id === 'number'
        ? String(chat.id).trim()
        : '';

    if (chatId) {
      const chatType =
        (typeof chat?.chat_type === 'string' && chat.chat_type) ||
        (typeof chat?.type === 'string' && chat.type) ||
        (chatId.startsWith('zgr-') ? 'GROUP' : 'PRIVATE');

      const senderName =
        (typeof from?.display_name === 'string' && from.display_name) ||
        (typeof from?.first_name === 'string' && from.first_name) ||
        (typeof from?.name === 'string' && from.name) ||
        undefined;

      const text = typeof msg?.text === 'string' ? msg.text.trim() : '';
      const rawDate = typeof msg?.date === 'number' ? msg.date : undefined;
      const lastSeenAt = rawDate
        ? new Date(rawDate > 1e12 ? rawDate : rawDate * 1000).toISOString()
        : new Date().toISOString();

      try {
        await zalo.recordDiscoveredBotChat({
          chatId,
          chatType,
          lastSender: senderName,
          lastText: text || undefined,
          lastSeenAt,
        });
      } catch (err) {
        request.log.warn(
          { err, chatId },
          'Failed to record discovered Zalo Bot chat',
        );
      }

      request.log.info(
        {
          eventName: typeof body?.event_name === 'string' ? body.event_name : undefined,
          chatId,
          chatType,
          senderName,
        },
        'Captured Zalo Bot chat_id from webhook',
      );

      // Convenience: if user mentions "/id" or "id" in group, reply back with the chat_id
      if (zalo.getMode() === 'bot' && /(?:^|\s)\/?id(?:\s|$)/i.test(text)) {
        void zalo
          .sendGroupMessage(
            `🆔 Chat ID của nhóm/hội thoại này:\n${chatId}\n\nBạn có thể chọn nhóm này trực tiếp trên Dashboard NotiShopee.`,
            chatId,
          )
          .catch((err) => {
            request.log.warn(
              { err, chatId },
              'Failed to auto-reply chat_id to Zalo Bot chat',
            );
          });
      }
    }

    return reply.code(200).send({
      status: 'ok',
      capturedChatId: chatId || null,
    });
  });
};
