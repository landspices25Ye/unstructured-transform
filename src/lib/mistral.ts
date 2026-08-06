/**
 * Mistral Document AI OCR Integration
 * https://docs.mistral.ai/studio-api/document-processing/overview
 */

export const MISTRAL_OCR_API_URL = "https://api.mistral.ai/v1/ocr";

export type MistralOcrPage = {
  index: number;
  markdown: string;
  images?: Array<{
    id: string;
    top_left_x: number;
    top_left_y: number;
    bottom_right_x: number;
    bottom_right_y: number;
    image_base64?: string;
  }>;
  dimensions?: {
    dpi: number;
    height: number;
    width: number;
  };
};

export type MistralOcrResponse = {
  pages: MistralOcrPage[];
  model: string;
  usage_info?: {
    pages_processed: number;
    doc_size_bytes: number;
  };
};

export class MistralApiError extends Error {
  status?: number;
  details?: string;
  constructor(message: string, status?: number, details?: string) {
    super(message);
    this.name = "MistralApiError";
    this.status = status;
    this.details = details;
  }
}

export type MistralOcrOptions = {
  apiKey?: string;
  includeImageBase64?: boolean;
  tableFormat?: "markdown" | "html" | null;
};

/**
 * Process a document using Mistral OCR API
 * Supports PDF and images via base64 encoding
 */
export async function processWithMistralOcr(
  fileBuffer: Buffer,
  filename: string,
  mimeType: string | undefined,
  options: MistralOcrOptions,
): Promise<MistralOcrResponse> {
  const apiKey = options.apiKey?.trim() || process.env.MISTRAL_API_KEY;

  if (!apiKey) {
    throw new MistralApiError(
      "مفتاح Mistral API غير موجود. الرجاء إدخاله في الإعدادات أو ضبط متغير البيئة MISTRAL_API_KEY.",
      401,
    );
  }

  // Determine document type based on mime type
  const isPdf = mimeType?.includes("pdf") || filename.toLowerCase().endsWith(".pdf");
  const isImage = mimeType?.startsWith("image/") || 
    /\.(png|jpg|jpeg|gif|webp|avif)$/i.test(filename);

  // Convert buffer to base64
  const base64Content = fileBuffer.toString("base64");
  
  // Build the data URL
  let dataUrl: string;
  let documentType: "document_url" | "image_url";
  
  if (isPdf) {
    dataUrl = `data:application/pdf;base64,${base64Content}`;
    documentType = "document_url";
  } else if (isImage) {
    const imageMime = mimeType || "image/png";
    dataUrl = `data:${imageMime};base64,${base64Content}`;
    documentType = "image_url";
  } else {
    // Try as PDF by default for other document types
    dataUrl = `data:application/pdf;base64,${base64Content}`;
    documentType = "document_url";
  }

  const requestBody: Record<string, unknown> = {
    model: "mistral-ocr-latest",
    document: {
      type: documentType,
      [documentType]: dataUrl,
    },
    include_image_base64: options.includeImageBase64 ?? false,
  };

  if (options.tableFormat) {
    requestBody.table_format = options.tableFormat;
  }

  let response: Response;
  try {
    response = await fetch(MISTRAL_OCR_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(requestBody),
    });
  } catch (err) {
    throw new MistralApiError(
      `تعذّر الاتصال بخدمة Mistral OCR API: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  const responseText = await response.text();

  if (!response.ok) {
    throw new MistralApiError(
      `فشل طلب Mistral OCR API (رمز الحالة ${response.status})`,
      response.status,
      responseText.slice(0, 500),
    );
  }

  // Check for HTML response
  if (responseText.trim().toLowerCase().startsWith("<!doctype") ||
      responseText.trim().toLowerCase().startsWith("<html")) {
    throw new MistralApiError(
      "Mistral API أرجع صفحة HTML بدلاً من البيانات.",
      response.status,
      responseText.slice(0, 200),
    );
  }

  let data: MistralOcrResponse;
  try {
    data = JSON.parse(responseText);
  } catch {
    throw new MistralApiError(
      "فشل تحليل استجابة Mistral OCR API.",
      response.status,
      responseText.slice(0, 200),
    );
  }

  if (!data.pages || !Array.isArray(data.pages)) {
    throw new MistralApiError(
      "استجابة غير متوقعة من Mistral OCR API.",
      response.status,
      JSON.stringify(data).slice(0, 200),
    );
  }

  return data;
}

/**
 * Convert Mistral OCR response to Markdown
 */
export function mistralOcrToMarkdown(
  ocrResponse: MistralOcrResponse,
  meta: {
    sourceName: string;
    sourceUrl?: string | null;
    extractedAt: string;
  },
): string {
  const lines: string[] = [];

  // YAML front matter
  lines.push("---");
  lines.push(`title: "${meta.sourceName.replace(/"/g, '\\"')}"`);
  if (meta.sourceUrl) lines.push(`source_url: "${meta.sourceUrl}"`);
  lines.push(`extracted_at: "${meta.extractedAt}"`);
  lines.push(`pages: ${ocrResponse.pages.length}`);
  lines.push(`generator: "mistral-ocr"`);
  lines.push(`model: "${ocrResponse.model}"`);
  lines.push("---");
  lines.push("");
  lines.push(`# ${meta.sourceName}`);
  lines.push("");

  // Add each page's content
  for (const page of ocrResponse.pages) {
    if (ocrResponse.pages.length > 1) {
      lines.push(`<!-- صفحة ${page.index + 1} -->`);
      lines.push("");
    }
    
    if (page.markdown) {
      lines.push(page.markdown.trim());
      lines.push("");
    }
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
