import { db } from "@/db";
import { extractions } from "@/db/schema";
import { ensureTablesExist } from "@/db/migrate";
import { desc } from "drizzle-orm";
import ExtractorApp from "@/components/ExtractorApp";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  // Ensure tables exist on first load
  await ensureTablesExist();
  
  let rows: Array<{
    id: number;
    sourceType: string;
    sourceName: string;
    sourceUrl: string | null;
    status: string;
    strategy: string;
    chunkingStrategy: string | null;
    elementCount: number | null;
    pageCount: number | null;
    fileSizeBytes: number | null;
    errorMessage: string | null;
    createdAt: Date;
  }> = [];
  
  try {
    rows = await db
      .select({
        id: extractions.id,
        sourceType: extractions.sourceType,
        sourceName: extractions.sourceName,
        sourceUrl: extractions.sourceUrl,
        status: extractions.status,
        strategy: extractions.strategy,
        chunkingStrategy: extractions.chunkingStrategy,
        elementCount: extractions.elementCount,
        pageCount: extractions.pageCount,
        fileSizeBytes: extractions.fileSizeBytes,
        errorMessage: extractions.errorMessage,
        createdAt: extractions.createdAt,
      })
      .from(extractions)
      .orderBy(desc(extractions.createdAt))
      .limit(50);
  } catch (error) {
    console.error("Failed to fetch extractions:", error);
  }

  const initialHistory = rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }));

  return <ExtractorApp initialHistory={initialHistory} />;
}
