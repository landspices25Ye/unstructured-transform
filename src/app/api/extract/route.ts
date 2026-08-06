import { db } from "@/db";
import { extractions } from "@/db/schema";
import {
  elementsToMarkdown,
  extractPageCount,
  partitionFile,
  UnstructuredApiError,
} from "@/lib/unstructured";
import {
  processWithMistralOcr,
  mistralOcrToMarkdown,
  MistralApiError,
} from "@/lib/mistral";
import { eq } from "drizzle-orm";

function eqId(id: number) {
  return eq(extractions.id, id);
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export const dynamic = "force-dynamic";

function filenameFromUrl(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return last || u.hostname;
  } catch {
    return "remote-file";
  }
}

export async function POST(request: Request) {
  // Top-level try-catch to always return JSON, never HTML error pages
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return Response.json(
      { error: "فشل قراءة بيانات الطلب. تأكد من إرسال البيانات بشكل صحيح." },
      { status: 400 },
    );
  }

  try {
    const file = formData.get("file");
    const sourceUrl = formData.get("url")?.toString().trim() || "";
    const apiKey = formData.get("apiKey")?.toString().trim() || undefined;
    const apiUrl = formData.get("apiUrl")?.toString().trim() || undefined;
    const strategy = formData.get("strategy")?.toString().trim() || "auto";
    const chunkingStrategyRaw = formData
      .get("chunkingStrategy")
      ?.toString()
      .trim();
    const chunkingStrategy =
      chunkingStrategyRaw && chunkingStrategyRaw !== "none"
        ? chunkingStrategyRaw
        : undefined;
    const languagesRaw = formData.get("languages")?.toString().trim();
    const languages = languagesRaw
      ? languagesRaw
          .split(",")
          .map((l) => l.trim())
          .filter(Boolean)
      : undefined;
    
    // NEW: Provider selection (unstructured or mistral)
    const provider = formData.get("provider")?.toString().trim() || "unstructured";

    let buffer: Buffer;
    let filename: string;
    let mimeType: string | undefined;
    let sourceType: "upload" | "url";

    // Max file size: 4MB for Vercel serverless
    const MAX_FILE_SIZE = 4 * 1024 * 1024;

    if (file instanceof File && file.size > 0) {
      if (file.size > MAX_FILE_SIZE) {
        const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
        return Response.json(
          { error: `حجم الملف كبير جداً (${sizeMB} ميجابايت). الحد الأقصى هو 4 ميجابايت.` },
          { status: 413 },
        );
      }
      sourceType = "upload";
      filename = file.name || "document";
      mimeType = file.type || undefined;
      buffer = Buffer.from(await file.arrayBuffer());
    } else if (sourceUrl) {
      sourceType = "url";
      let res: Response;
      try {
        res = await fetch(sourceUrl, { redirect: "follow" });
      } catch (err) {
        return Response.json(
          {
            error: `تعذّر تحميل الملف من الرابط المحدد: ${
              err instanceof Error ? err.message : String(err)
            }`,
          },
          { status: 400 },
        );
      }
      if (!res.ok) {
        return Response.json(
          {
            error: `تعذّر تحميل الملف من الرابط (رمز الحالة ${res.status}).`,
          },
          { status: 400 },
        );
      }
      
      // Check content-length header before downloading
      const contentLength = res.headers.get("content-length");
      if (contentLength && parseInt(contentLength, 10) > MAX_FILE_SIZE) {
        const sizeMB = (parseInt(contentLength, 10) / (1024 * 1024)).toFixed(1);
        return Response.json(
          { error: `حجم الملف كبير جداً (${sizeMB} ميجابايت). الحد الأقصى هو 4 ميجابايت.` },
          { status: 413 },
        );
      }
      
      const disposition = res.headers.get("content-disposition");
      const dispositionMatch = disposition?.match(
        /filename\*?=(?:UTF-8''|")?([^";]+)/i,
      );
      filename = dispositionMatch
        ? decodeURIComponent(dispositionMatch[1].replace(/"/g, ""))
        : filenameFromUrl(sourceUrl);
      mimeType = res.headers.get("content-type") || undefined;
      buffer = Buffer.from(await res.arrayBuffer());
      
      // Double check after download (some servers don't send content-length)
      if (buffer.byteLength > MAX_FILE_SIZE) {
        const sizeMB = (buffer.byteLength / (1024 * 1024)).toFixed(1);
        return Response.json(
          { error: `حجم الملف كبير جداً (${sizeMB} ميجابايت). الحد الأقصى هو 4 ميجابايت.` },
          { status: 413 },
        );
      }
    } else {
      return Response.json(
        { error: "الرجاء رفع ملف أو إدخال رابط ملف صالح." },
        { status: 400 },
      );
    }

    if (buffer.byteLength === 0) {
      return Response.json(
        { error: "الملف فارغ أو تعذّرت قراءته." },
        { status: 400 },
      );
    }

    const [pendingRow] = await db
      .insert(extractions)
      .values({
        sourceType,
        sourceName: filename,
        sourceUrl: sourceType === "url" ? sourceUrl : null,
        status: "processing",
        strategy: provider === "mistral" ? "mistral-ocr" : strategy,
        chunkingStrategy: provider === "mistral" ? null : (chunkingStrategy || null),
        fileSizeBytes: buffer.byteLength,
      })
      .returning({ id: extractions.id });

    try {
      let markdown: string;
      let elementCount: number;
      let pageCount: number | null;
      let rawElements: unknown;

      if (provider === "mistral") {
        // Use Mistral OCR
        const ocrResponse = await processWithMistralOcr(buffer, filename, mimeType, {
          apiKey,
          includeImageBase64: false,
          tableFormat: "markdown",
        });

        pageCount = ocrResponse.pages.length;
        elementCount = ocrResponse.pages.length;
        rawElements = ocrResponse;

        markdown = mistralOcrToMarkdown(ocrResponse, {
          sourceName: filename,
          sourceUrl: sourceType === "url" ? sourceUrl || undefined : undefined,
          extractedAt: new Date().toISOString(),
        });
      } else {
        // Use Unstructured API (default)
        const elements = await partitionFile(buffer, filename, mimeType, {
          apiKey,
          apiUrl,
          strategy,
          chunkingStrategy,
          languages,
        });

        pageCount = extractPageCount(elements);
        elementCount = elements.length;
        rawElements = elements;

        markdown = elementsToMarkdown(elements, {
          sourceName: filename,
          sourceUrl: sourceType === "url" ? sourceUrl || undefined : undefined,
          extractedAt: new Date().toISOString(),
          elementCount: elements.length,
          pageCount,
        });
      }

      const [updated] = await db
        .update(extractions)
        .set({
          status: "success",
          markdown,
          elementCount,
          pageCount,
          rawElements,
        })
        .where(eqId(pendingRow.id))
        .returning();

      return Response.json({ item: updated });
    } catch (err) {
      const message =
        err instanceof UnstructuredApiError || err instanceof MistralApiError
          ? `${err.message}${err.details ? ` — ${truncate(err.details, 500)}` : ""}`
          : err instanceof Error
            ? err.message
            : String(err);

      const [updated] = await db
        .update(extractions)
        .set({ status: "error", errorMessage: message })
        .where(eqId(pendingRow.id))
        .returning();

      return Response.json(
        { item: updated, error: message },
        { status: 502 },
      );
    }
  } catch (err) {
    // Catch-all for unexpected errors
    const message =
      err instanceof Error ? err.message : "حدث خطأ غير متوقع في الخادم.";
    return Response.json({ error: message }, { status: 500 });
  }
}
