"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export type ExtractionSummary = {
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
  createdAt: string;
};

export type ExtractionFull = ExtractionSummary & {
  markdown: string | null;
};

const STRATEGIES = [
  { value: "auto", label: "تلقائي (Auto)" },
  { value: "hi_res", label: "دقة عالية (Hi-Res)" },
  { value: "fast", label: "سريع (Fast)" },
  { value: "ocr_only", label: "OCR فقط" },
  { value: "vlm", label: "نموذج رؤية لغوي (VLM)" },
];

const CHUNKING_STRATEGIES = [
  { value: "none", label: "بدون تقسيم" },
  { value: "basic", label: "أساسي (Basic)" },
  { value: "by_title", label: "حسب العنوان (By Title)" },
  { value: "by_page", label: "حسب الصفحة (By Page)" },
  { value: "by_similarity", label: "حسب التشابه (By Similarity)" },
];

function formatBytes(bytes: number | null): string {
  if (!bytes) return "—";
  const units = ["بايت", "كيلوبايت", "ميجابايت", "جيجابايت"];
  let size = bytes;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }
  return `${size.toFixed(size >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("ar", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    success: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    error: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    processing: "bg-amber-500/15 text-amber-400 border-amber-500/30",
  };
  const labels: Record<string, string> = {
    success: "تم بنجاح",
    error: "فشل",
    processing: "قيد المعالجة",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        styles[status] || styles.processing
      }`}
    >
      {labels[status] || status}
    </span>
  );
}

export default function ExtractorApp({
  initialHistory,
}: {
  initialHistory: ExtractionSummary[];
}) {
  const [mode, setMode] = useState<"upload" | "url">("upload");
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiUrl, setApiUrl] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [strategy, setStrategy] = useState("auto");
  const [chunkingStrategy, setChunkingStrategy] = useState("none");
  const [languages, setLanguages] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ExtractionFull | null>(null);
  const [history, setHistory] = useState<ExtractionSummary[]>(initialHistory);
  const [viewMode, setViewMode] = useState<"preview" | "raw">("preview");
  const [dragActive, setDragActive] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // NEW: Provider selection
  const [provider, setProvider] = useState<"unstructured" | "mistral">("unstructured");

  useEffect(() => {
    const savedKey = localStorage.getItem("unstructured_api_key");
    const savedUrl = localStorage.getItem("unstructured_api_url");
    const savedProvider = localStorage.getItem("extraction_provider");
    if (savedKey) setApiKey(savedKey);
    if (savedUrl) setApiUrl(savedUrl);
    if (savedProvider === "mistral" || savedProvider === "unstructured") {
      setProvider(savedProvider);
    }
  }, []);

  useEffect(() => {
    if (apiKey) localStorage.setItem("unstructured_api_key", apiKey);
    else localStorage.removeItem("unstructured_api_key");
  }, [apiKey]);

  useEffect(() => {
    if (apiUrl) localStorage.setItem("unstructured_api_url", apiUrl);
    else localStorage.removeItem("unstructured_api_url");
  }, [apiUrl]);

  useEffect(() => {
    localStorage.setItem("extraction_provider", provider);
  }, [provider]);

  async function safeJson(res: Response) {
    const text = await res.text();
    if (!text || text.trim() === "") {
      throw new Error(
        res.ok
          ? "استجابة فارغة من الخادم."
          : `خطأ من الخادم (${res.status}): استجابة فارغة`,
      );
    }
    
    // Check if response is HTML (error page from platform/CDN)
    if (text.trim().toLowerCase().startsWith("<!doctype") || text.trim().startsWith("<html")) {
      throw new Error(
        `خطأ في الاتصال بالخادم (${res.status}). يرجى تحديث الصفحة والمحاولة مرة أخرى.`
      );
    }
    
    try {
      return JSON.parse(text);
    } catch {
      const preview = text.slice(0, 100).replace(/\s+/g, " ");
      throw new Error(
        `خطأ في تحليل الاستجابة (${res.status}): ${preview}`
      );
    }
  }

  async function refreshHistory() {
    try {
      const res = await fetch("/api/extractions", { cache: "no-store" });
      const data = await safeJson(res);
      if (res.ok && data.items) setHistory(data.items);
    } catch {
      // ignore network errors on background refresh
    }
  }

  // Max file size: 4MB (Vercel serverless limit is 4.5MB, leaving margin for form data)
  const MAX_FILE_SIZE = 4 * 1024 * 1024;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (mode === "upload" && !file) {
      setError("الرجاء اختيار ملف أولاً.");
      return;
    }
    if (mode === "upload" && file && file.size > MAX_FILE_SIZE) {
      const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
      setError(`حجم الملف كبير جداً (${sizeMB} ميجابايت). الحد الأقصى هو 4 ميجابايت.`);
      return;
    }
    if (mode === "url" && !url.trim()) {
      setError("الرجاء إدخال رابط ملف صالح.");
      return;
    }

    setLoading(true);
    setResult(null);

    try {
      const form = new FormData();
      if (mode === "upload" && file) form.append("file", file);
      if (mode === "url") form.append("url", url.trim());
      if (apiKey) form.append("apiKey", apiKey);
      if (apiUrl && provider === "unstructured") form.append("apiUrl", apiUrl);
      form.append("provider", provider);
      form.append("strategy", strategy);
      form.append("chunkingStrategy", chunkingStrategy);
      if (languages.trim()) form.append("languages", languages.trim());

      const res = await fetch("/api/extract", { method: "POST", body: form });
      const data = await safeJson(res);

      if (!res.ok) {
        setError(data.error || "حدث خطأ غير متوقع أثناء المعالجة.");
        if (data.item) setResult(data.item);
      } else {
        setResult(data.item);
        setViewMode("preview");
      }
      await refreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "حدث خطأ غير متوقع.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSelectHistory(id: number) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/extractions/${id}`, { cache: "no-store" });
      const data = await safeJson(res);
      if (!res.ok) {
        setError(data.error || "تعذّر تحميل السجل.");
      } else {
        setResult(data.item);
        setViewMode("preview");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "تعذّر تحميل السجل.");
    } finally {
      setLoading(false);
    }
  }

  async function handleDeleteHistory(id: number, ev: React.MouseEvent) {
    ev.stopPropagation();
    try {
      await fetch(`/api/extractions/${id}`, { method: "DELETE" });
      setHistory((prev) => prev.filter((item) => item.id !== id));
      if (result?.id === id) setResult(null);
    } catch {
      // ignore
    }
  }

  function handleDownload() {
    if (!result?.markdown) return;
    const blob = new Blob([result.markdown], { type: "text/markdown;charset=utf-8" });
    const link = document.createElement("a");
    const baseName = result.sourceName.replace(/\.[^/.]+$/, "") || "extracted";
    link.href = URL.createObjectURL(blob);
    link.download = `${baseName}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  async function handleCopy() {
    if (!result?.markdown) return;
    await navigator.clipboard.writeText(result.markdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function onDrop(ev: React.DragEvent<HTMLLabelElement>) {
    ev.preventDefault();
    setDragActive(false);
    const dropped = ev.dataTransfer.files?.[0];
    if (dropped) setFile(dropped);
  }

  const isFormValid = useMemo(() => {
    if (mode === "upload") return !!file;
    return url.trim().length > 0;
  }, [mode, file, url]);

  return (
    <div className="mx-auto flex min-h-screen max-w-7xl flex-col gap-6 px-4 py-8 lg:px-8">
      <header className="flex flex-col gap-3 rounded-3xl border border-white/10 bg-gradient-to-l from-indigo-600/20 via-slate-900/40 to-slate-900/40 p-6 shadow-2xl backdrop-blur sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-medium text-indigo-300">مدعوم بواسطة Unstructured API</p>
          <h1 className="mt-1 text-2xl font-black text-white sm:text-3xl">
            مستخرج المستندات الذكي 📄➡️📝
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-300">
            ارفع أي ملف أو ضع رابطًا له، وسيقوم النظام بإرساله إلى Unstructured API لتحليله
            واستخراج بياناته بشكل منظم، ثم تحويلها إلى ملف Markdown جاهز للاستخدام.
          </p>
        </div>
        <button
          onClick={() => setSettingsOpen((s) => !s)}
          className="flex shrink-0 items-center gap-2 rounded-2xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-semibold text-slate-100 transition hover:bg-white/10"
        >
          ⚙️ إعدادات الاتصال بـ API
        </button>
      </header>

      {settingsOpen && (
        <div className="rounded-2xl border border-white/10 bg-slate-900/60 p-5 shadow-lg">
          {/* Provider Selection */}
          <div className="mb-5">
            <label className="mb-2 block text-sm font-semibold text-slate-200">
              مزود خدمة الاستخراج
            </label>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setProvider("unstructured")}
                className={`flex-1 rounded-xl border px-4 py-3 text-sm font-semibold transition ${
                  provider === "unstructured"
                    ? "border-indigo-500 bg-indigo-500/20 text-indigo-300"
                    : "border-white/10 bg-slate-950/40 text-slate-300 hover:border-white/20"
                }`}
              >
                <span className="block text-lg mb-1">📄</span>
                Unstructured API
                <span className="block text-xs font-normal text-slate-400 mt-1">
                  دعم 60+ صيغة • تقسيم ذكي
                </span>
              </button>
              <button
                type="button"
                onClick={() => setProvider("mistral")}
                className={`flex-1 rounded-xl border px-4 py-3 text-sm font-semibold transition ${
                  provider === "mistral"
                    ? "border-orange-500 bg-orange-500/20 text-orange-300"
                    : "border-white/10 bg-slate-950/40 text-slate-300 hover:border-white/20"
                }`}
              >
                <span className="block text-lg mb-1">🔥</span>
                Mistral OCR
                <span className="block text-xs font-normal text-slate-400 mt-1">
                  OCR متقدم • 40+ لغة
                </span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-semibold text-slate-200">
                {provider === "mistral" ? "مفتاح Mistral API" : "مفتاح Unstructured API"}
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="أدخل مفتاح الـ API الخاص بك"
                className="w-full rounded-xl border border-white/10 bg-slate-950/60 px-3 py-2.5 text-sm text-slate-100 outline-none ring-indigo-500 placeholder:text-slate-500 focus:ring-2"
                dir="ltr"
              />
              <p className="mt-1 text-xs text-slate-400">
                يُحفظ محليًا في متصفحك فقط.{" "}
                {provider === "mistral" ? (
                  <a href="https://console.mistral.ai/" target="_blank" rel="noreferrer" className="text-orange-400 hover:underline">
                    احصل على مفتاح Mistral
                  </a>
                ) : (
                  <a href="https://platform.unstructured.io/" target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline">
                    احصل على مفتاح Unstructured
                  </a>
                )}
              </p>
            </div>
            {provider === "unstructured" && (
              <div>
                <label className="mb-1 block text-sm font-semibold text-slate-200">
                  رابط API (اختياري)
                </label>
                <input
                  type="text"
                  value={apiUrl}
                  onChange={(e) => setApiUrl(e.target.value)}
                  placeholder="https://api.unstructuredapp.io/general/v0/general"
                  className="w-full rounded-xl border border-white/10 bg-slate-950/60 px-3 py-2.5 text-sm text-slate-100 outline-none ring-indigo-500 placeholder:text-slate-500 focus:ring-2"
                  dir="ltr"
                />
                <p className="mt-1 text-xs text-slate-400">
                  اتركه فارغًا لاستخدام نقطة النهاية الافتراضية.
                </p>
              </div>
            )}
            {provider === "mistral" && (
              <div className="flex items-center justify-center rounded-xl border border-orange-500/20 bg-orange-500/5 p-4">
                <p className="text-center text-sm text-orange-300">
                  🔥 Mistral OCR يدعم PDF والصور<br/>
                  <span className="text-xs text-slate-400">يُرجع Markdown مباشرة</span>
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[380px_1fr]">
        <aside className="flex flex-col gap-5">
          <form
            onSubmit={handleSubmit}
            className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-slate-900/60 p-5 shadow-lg"
          >
            <div className="flex rounded-xl border border-white/10 bg-slate-950/50 p-1 text-sm font-semibold">
              <button
                type="button"
                onClick={() => setMode("upload")}
                className={`flex-1 rounded-lg py-2 transition ${
                  mode === "upload" ? "bg-indigo-600 text-white shadow" : "text-slate-300"
                }`}
              >
                رفع ملف
              </button>
              <button
                type="button"
                onClick={() => setMode("url")}
                className={`flex-1 rounded-lg py-2 transition ${
                  mode === "url" ? "bg-indigo-600 text-white shadow" : "text-slate-300"
                }`}
              >
                رابط ملف
              </button>
            </div>

            {mode === "upload" ? (
              <label
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={onDrop}
                className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center text-sm transition ${
                  dragActive
                    ? "border-indigo-400 bg-indigo-500/10"
                    : "border-white/15 bg-slate-950/40 hover:border-indigo-400/60"
                }`}
              >
                <span className="text-3xl">📎</span>
                {file ? (
                  <div className="text-center">
                    <span className="font-semibold text-slate-100">{file.name}</span>
                    <span className="mt-1 block text-xs text-slate-400">
                      {(file.size / (1024 * 1024)).toFixed(2)} ميجابايت
                      {file.size > MAX_FILE_SIZE && (
                        <span className="text-rose-400"> (أكبر من الحد المسموح!)</span>
                      )}
                    </span>
                  </div>
                ) : (
                  <>
                    <span className="font-semibold text-slate-200">
                      اسحب وأفلت ملفًا هنا أو اضغط للاختيار
                    </span>
                    <span className="text-xs text-slate-400">
                      PDF, DOCX, PPTX, XLSX, HTML, صور (الحد الأقصى: 4 ميجابايت)
                    </span>
                  </>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  onChange={(e) => setFile(e.target.files?.[0] || null)}
                />
              </label>
            ) : (
              <div>
                <label className="mb-1 block text-sm font-semibold text-slate-200">
                  رابط الملف
                </label>
                <input
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://example.com/document.pdf"
                  className="w-full rounded-xl border border-white/10 bg-slate-950/60 px-3 py-2.5 text-sm text-slate-100 outline-none ring-indigo-500 placeholder:text-slate-500 focus:ring-2"
                  dir="ltr"
                />
              </div>
            )}

            {/* Show Unstructured-specific options only when using Unstructured */}
            {provider === "unstructured" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      استراتيجية التحليل
                    </label>
                    <select
                      value={strategy}
                      onChange={(e) => setStrategy(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-2 text-sm text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {STRATEGIES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      استراتيجية التقسيم
                    </label>
                    <select
                      value={chunkingStrategy}
                      onChange={(e) => setChunkingStrategy(e.target.value)}
                      className="w-full rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-2 text-sm text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      {CHUNKING_STRATEGIES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    لغات المستند (اختياري، مفصولة بفواصل)
                  </label>
                  <input
                    type="text"
                    value={languages}
                    onChange={(e) => setLanguages(e.target.value)}
                    placeholder="ara,eng"
                    className="w-full rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-2 text-sm text-slate-100 outline-none focus:ring-2 focus:ring-indigo-500"
                    dir="ltr"
                  />
                </div>
              </>
            )}

            {/* Show Mistral info when using Mistral */}
            {provider === "mistral" && (
              <div className="rounded-xl border border-orange-500/20 bg-orange-500/5 p-3 text-center">
                <p className="text-sm text-orange-300">
                  🔥 استخدام Mistral Document AI OCR
                </p>
                <p className="mt-1 text-xs text-slate-400">
                  يدعم PDF والصور • يُرجع Markdown مباشرة • 40+ لغة
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={loading || !isFormValid}
              className={`mt-1 flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold text-white shadow-lg transition disabled:cursor-not-allowed disabled:opacity-50 ${
                provider === "mistral"
                  ? "bg-orange-600 shadow-orange-900/40 hover:bg-orange-500"
                  : "bg-indigo-600 shadow-indigo-900/40 hover:bg-indigo-500"
              }`}
            >
              {loading ? (
                <>
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                  جارٍ الاستخراج...
                </>
              ) : (
                <>
                  {provider === "mistral" ? "🔥" : "🚀"} استخراج البيانات
                  {provider === "mistral" && <span className="text-xs opacity-75">(Mistral)</span>}
                </>
              )}
            </button>

            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-sm text-rose-300">
                {error}
              </div>
            )}
          </form>

          <div className="flex flex-1 flex-col gap-3 rounded-2xl border border-white/10 bg-slate-900/60 p-5 shadow-lg">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-100">السجل السابق</h2>
              <button
                onClick={refreshHistory}
                className="text-xs font-semibold text-indigo-300 hover:text-indigo-200"
              >
                تحديث ↻
              </button>
            </div>
            <div className="flex max-h-[520px] flex-col gap-2 overflow-y-auto pe-1">
              {history.length === 0 && (
                <p className="py-6 text-center text-xs text-slate-500">
                  لا توجد عمليات استخراج سابقة بعد.
                </p>
              )}
              {history.map((item) => (
                <button
                  key={item.id}
                  onClick={() => handleSelectHistory(item.id)}
                  className={`group flex flex-col gap-1.5 rounded-xl border px-3 py-2.5 text-start text-sm transition ${
                    result?.id === item.id
                      ? "border-indigo-400/60 bg-indigo-500/10"
                      : "border-white/10 bg-slate-950/40 hover:border-white/25"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-slate-100" title={item.sourceName}>
                      {item.sourceType === "url" ? "🔗" : "📄"} {item.sourceName}
                    </span>
                    <button
                      onClick={(e) => handleDeleteHistory(item.id, e)}
                      className="shrink-0 rounded-md px-1.5 py-0.5 text-xs text-slate-500 opacity-0 transition hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100"
                      title="حذف"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <StatusBadge status={item.status} />
                    <span>{formatDate(item.createdAt)}</span>
                    {item.pageCount ? <span>· {item.pageCount} صفحة</span> : null}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </aside>

        <main className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-slate-900/60 p-5 shadow-lg">
          {!result && !loading && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-24 text-center text-slate-400">
              <span className="text-5xl">🗂️</span>
              <p className="max-w-sm text-sm">
                ابدأ برفع ملف أو إدخال رابط، وستظهر هنا نتيجة الاستخراج بصيغة Markdown منظمة
                وجاهزة للتنزيل.
              </p>
            </div>
          )}

          {loading && !result && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 py-24 text-slate-300">
              <span className="h-10 w-10 animate-spin rounded-full border-4 border-indigo-500/30 border-t-indigo-500" />
              <p className="text-sm">جارٍ إرسال الملف إلى Unstructured API ومعالجته...</p>
            </div>
          )}

          {result && (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-4">
                <div>
                  <h2 className="text-lg font-bold text-white">{result.sourceName}</h2>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                    <StatusBadge status={result.status} />
                    <span>{formatDate(result.createdAt)}</span>
                    {result.pageCount ? <span>· {result.pageCount} صفحة</span> : null}
                    {result.elementCount ? <span>· {result.elementCount} عنصر</span> : null}
                    {result.fileSizeBytes ? (
                      <span>· {formatBytes(result.fileSizeBytes)}</span>
                    ) : null}
                    <span>· استراتيجية: {result.strategy}</span>
                  </div>
                </div>
                {result.markdown && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCopy}
                      className="rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:bg-white/10"
                    >
                      {copied ? "✓ تم النسخ" : "نسخ النص"}
                    </button>
                    <button
                      onClick={handleDownload}
                      className="rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500"
                    >
                      ⬇️ تنزيل Markdown
                    </button>
                  </div>
                )}
              </div>

              {result.status === "error" && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
                  {result.errorMessage || "حدث خطأ أثناء المعالجة."}
                </div>
              )}

              {result.markdown && (
                <>
                  <div className="flex w-fit rounded-lg border border-white/10 bg-slate-950/50 p-1 text-xs font-semibold">
                    <button
                      onClick={() => setViewMode("preview")}
                      className={`rounded-md px-3 py-1.5 transition ${
                        viewMode === "preview" ? "bg-indigo-600 text-white" : "text-slate-300"
                      }`}
                    >
                      معاينة
                    </button>
                    <button
                      onClick={() => setViewMode("raw")}
                      className={`rounded-md px-3 py-1.5 transition ${
                        viewMode === "raw" ? "bg-indigo-600 text-white" : "text-slate-300"
                      }`}
                    >
                      Markdown خام
                    </button>
                  </div>

                  <div className="max-h-[65vh] overflow-y-auto rounded-xl border border-white/10 bg-slate-950/40 p-5">
                    {viewMode === "preview" ? (
                      <div className="markdown-preview" dir="auto">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {result.markdown}
                        </ReactMarkdown>
                      </div>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words text-start text-xs leading-relaxed text-slate-300" dir="ltr">
                        {result.markdown}
                      </pre>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </main>
      </div>

      <footer className="pb-6 text-center text-xs text-slate-500">
        مدعوم بواسطة{" "}
        <a
          href="https://docs.unstructured.io/welcome"
          target="_blank"
          rel="noreferrer"
          className="text-indigo-400 hover:underline"
        >
          Unstructured API
        </a>
      </footer>
    </div>
  );
}
