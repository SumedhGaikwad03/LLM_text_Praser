import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

export const config = {
  port: Number(process.env.PORT ?? 3001),
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://postgres:postgres@localhost:5433/doc_extractor',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  uploadDir: path.resolve(
    __dirname,
    '../../',
    process.env.UPLOAD_DIR ?? './uploads'
  ),
  llm: {
    baseUrl: process.env.LLM_BASE_URL ?? 'https://openrouter.ai/api/v1',
    apiKey: process.env.LLM_API_KEY ?? '',
    model: process.env.LLM_MODEL ?? 'openai/gpt-4o-mini',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 60000),
  },
  maxExtractionAttempts: Number(process.env.MAX_EXTRACTION_ATTEMPTS ?? 3),
  workerConcurrency: Number(process.env.WORKER_CONCURRENCY ?? 3),
};
