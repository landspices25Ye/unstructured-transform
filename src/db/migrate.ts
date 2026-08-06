import { pool } from "./index";

const CREATE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS extractions (
  id SERIAL PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_url TEXT,
  status TEXT NOT NULL DEFAULT 'processing',
  strategy TEXT NOT NULL DEFAULT 'auto',
  chunking_strategy TEXT,
  markdown TEXT,
  element_count INTEGER,
  page_count INTEGER,
  file_size_bytes INTEGER,
  error_message TEXT,
  raw_elements JSONB,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
`;

export async function ensureTablesExist() {
  try {
    await pool.query(CREATE_TABLE_SQL);
    return true;
  } catch (error) {
    console.error("Failed to create tables:", error);
    return false;
  }
}
