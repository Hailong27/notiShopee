import { buildApp } from './app.js';
import { env } from './config/env.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  const app = buildApp();

  let isShuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    app.log.info({ signal }, 'Received shutdown signal, closing server...');

    const forceExitTimer = setTimeout(() => {
      app.log.error('Graceful shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExitTimer.unref();

    try {
      await app.close();
      clearTimeout(forceExitTimer);
      app.log.info('Server closed gracefully');
      process.exit(0);
    } catch (err) {
      clearTimeout(forceExitTimer);
      app.log.error({ err }, 'Error while closing server');
      process.exit(1);
    }
  };

  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });

  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  process.on('unhandledRejection', (reason) => {
    app.log.fatal({ err: reason }, 'Unhandled promise rejection');
    void shutdown('SIGTERM');
  });

  process.on('uncaughtException', (err) => {
    app.log.fatal({ err }, 'Uncaught exception');
    process.exit(1);
  });

  try {
    const address = await app.listen({
      host: '0.0.0.0',
      port: Number(env.PORT),
    });

    app.log.info(
      {
        address,
        nodeEnv: env.NODE_ENV,
        storageMode: app.storage.mode,
      },
      'Server listening',
    );

    // Initialize Zalo connection after binding port so Render health checks are never blocked
    await app.zalo.init();
  } catch (err) {
    app.log.fatal({ err }, 'Failed to start server');
    process.exit(1);
  }
}

void main();
