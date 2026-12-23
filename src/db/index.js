import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

const { Pool } = pg;

export const isDbConfigured = () => Boolean(process.env.DATABASE_URL?.trim());

let poolInstance = null;
let dbInstance = null;

export function getDb() {
  if (!isDbConfigured()) return null;
  if (!dbInstance) {
    const url = process.env.DATABASE_URL.trim();
    const isLocal = /localhost|127\.0\.0\.1/.test(url);
    poolInstance = new Pool({
      connectionString: url,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
    });
    dbInstance = drizzle(poolInstance, { schema });
  }
  return dbInstance;
}

export async function closeDb() {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
    dbInstance = null;
  }
}

export { schema };
