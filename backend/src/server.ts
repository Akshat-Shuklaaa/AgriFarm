import { startMail } from './services/mail';
import app from './app';
import { config } from './config';
import { closeRedis } from './config/redis';
import { pool } from './db';
async function start() {
  try {
    if (!process.env.DATABASE_URL) throw Error('Set DATABASE_URL and apply schema.sql');
    await pool.query('SELECT id FROM organizations LIMIT 0');
    if (config.nodeEnv === 'production') {
      const result = await pool.query(
        "SELECT current_user='agrifarm_api' AND NOT rolsuper AND NOT rolbypassrls AS safe FROM pg_roles WHERE rolname=current_user",
      );
      if (!result.rows[0]?.safe) throw Error('Run with the restricted agrifarm_api login');
    }
    startMail();
    const server = app.listen(config.port, () => {
      console.log(`[Server] Agricultural Farm Management API running on port ${config.port}`);
      console.log(`[Server] Environment: ${config.nodeEnv}`);
      console.log(`[Server] Health check: http://localhost:${config.port}/api/health`);
    });

    // Graceful shutdown
    const shutdown = async (signal: string) => {
      console.log(`\n[Server] Received ${signal}, shutting down gracefully...`);
      server.close(async () => {
        await closeRedis();
        await pool.end();
        console.log('[Server] Server closed');
        process.exit(0);
      });

      // Force exit after 10s
      setTimeout(() => {
        console.error('[Server] Forced shutdown after timeout');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  } catch (error) {
    console.error('[Server] Failed to start:', error);
    process.exit(1);
  }
}

start();
