import express from 'express';
import cors from 'cors';
import { config } from './config';
import { pool } from './db/client';

const app = express();
app.use(cors());
app.use(express.json());

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, postgres: 'up' });
  } catch (err) {
    res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

// TODO: Step 3 — Mount /documents and /values routes

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`[api] listening on http://localhost:${config.port}`);
  });
}

export { app };
