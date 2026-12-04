import fs from 'fs/promises';
import path from 'path';
import { pool } from './client';

export async function runMigrations(): Promise<void> {
  const schemaPath = path.resolve(__dirname, 'schema.sql');
  const sql = await fs.readFile(schemaPath, 'utf-8');
  await pool.query(sql);
  console.log('[db] schema migration complete');
}

if (require.main === module) {
  runMigrations()
    .then(() => pool.end())
    .catch((err) => {
      console.error('[db] migration failed:', err);
      process.exit(1);
    });
}
