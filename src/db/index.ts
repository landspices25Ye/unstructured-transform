import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

// Fix SSL warning: replace sslmode=require with sslmode=verify-full
// This suppresses the SECURITY WARNING from pg about SSL modes
const fixedUrl = databaseUrl.replace(
  /sslmode=require\b/,
  "sslmode=verify-full",
);

const isRemoteDb =
  fixedUrl.includes("neon.tech") ||
  fixedUrl.includes("vercel-storage.com") ||
  fixedUrl.includes("supabase.co") ||
  fixedUrl.includes("sslmode=");

const globalForDb = globalThis as typeof globalThis & {
  __dbPool?: Pool;
};

const pool =
  globalForDb.__dbPool ??
  new Pool({
    connectionString: fixedUrl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: isRemoteDb ? { rejectUnauthorized: false } : undefined,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__dbPool = pool;
}

export { pool };
export const db = drizzle(pool);
