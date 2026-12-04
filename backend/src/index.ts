import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import { config } from './config';
import { pool } from './db/client';
import { runMigrations } from './db/migrate';
import { documentsRouter } from './routes/documents';
import { reviewsRouter } from './routes/reviews';
import { redisConnection } from './services/queue';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    const pong = await redisConnection.ping();
    res.json({ ok: true, postgres: 'up', redis: pong === 'PONG' ? 'up' : pong });
  } catch (err) {
    res.status(503).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Health check failed',
    });
  }
});

app.use('/documents', documentsRouter);
app.use('/values', reviewsRouter);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof multer.MulterError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof Error && err.message === 'Only PDF files are accepted') {
    res.status(400).json({ error: err.message });
    return;
  }
  console.error('[api] unhandled error:', err);
  res.status(500).json({
    error: err instanceof Error ? err.message : 'Internal server error',
  });
});

if (require.main === module) {
  runMigrations()
    .then(() => {
      app.listen(config.port, () => {
        console.log(`[api] listening on http://localhost:${config.port}`);
      });
    })
    .catch((err) => {
      console.error('[api] failed to start:', err);
      process.exit(1);
    });
}

export { app };
