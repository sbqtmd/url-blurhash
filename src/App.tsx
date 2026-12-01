import { encode } from "blurhash";
import { Check, Clipboard, Copy, ImageIcon, Loader2, UploadCloud } from "lucide-react";
import { type ClipboardEvent, type DragEvent, type FormEvent, useEffect, useRef, useState } from "react";
import logo from "./logo.png";

const BLURHASH_COMPONENT_X = 4;
const BLURHASH_COMPONENT_Y = 3;
const MAX_CANVAS_SIZE = 512;
const MAX_IMAGE_PIXELS = 20_000_000;
const IMAGE_LOAD_TIMEOUT_MS = 20_000;
const MAX_BATCH_ITEMS = 20;
const MAX_LOCAL_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPTED_FILE_TYPES = new Set([
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

type Status = "idle" | "loading" | "success" | "error";
type ImageMeta = { url: string; width: number; height: number; fileName: string };
type GeneratedItem = { id: string; blurhash: string; meta: ImageMeta; previewUrl: string; markdown: string; fragment: string };

function normalizeImageUrl(value: string) {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("请先输入图片 URL。");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL 格式不正确，请输入完整的 http 或 https 地址。");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("只支持 http 或 https 图片地址。");
  }
  return parsed.toString();
}

function getScaledSize(width: number, height: number) {
  const scale = Math.min(1, MAX_CANVAS_SIZE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function getFileName(imageUrl: string) {
  try {
    const segments = new URL(imageUrl).pathname.split("/").filter(Boolean);
    if (!segments.length) return "image";
    try {
      return decodeURIComponent(segments[segments.length - 1]);
    } catch {
      return segments[segments.length - 1];
    }
  } catch {
    return "image";
  }
}

function buildFragmentUrl(imageUrl: string, blurhash: string, width: number, height: number) {
  const parsed = new URL(imageUrl);
  parsed.hash = "";
  parsed.hash = `blurhash=${encodeURIComponent(blurhash)}&width=${width}&height=${height}`;
  return parsed.toString();
}

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    const timeoutId = window.setTimeout(() => {
      image.onload = null;
      image.onerror = null;
      image.onabort = null;
      image.src = "";
      reject(new Error("图片加载超时（20 秒）。请检查网络或更换图片地址。"));
    }, IMAGE_LOAD_TIMEOUT_MS);
    const cleanup = () => window.clearTimeout(timeoutId);
    image.decoding = "async";
    image.crossOrigin = "anonymous";
    image.referrerPolicy = "no-referrer";
    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = () => {
      cleanup();
      reject(new Error("图片加载失败。远程图片必须允许跨域读取（CORS）；请检查图片地址或改用本地图片文件。"));
    };
    image.onabort = () => {
      cleanup();
      reject(new Error("图片加载已取消。"));
    };
    image.src = src;
  });
}

async function generateFromSource(src: string, label: string, markdownUrl?: string): Promise<GeneratedItem> {
  const image = await loadImage(src);
  const originalWidth = image.naturalWidth || image.width;
  const originalHeight = image.naturalHeight || image.height;
  if (!Number.isFinite(originalWidth) || !Number.isFinite(originalHeight) || originalWidth < 1 || originalHeight < 1) {
    throw new Error("无法读取图片尺寸。");
  }
  if (originalWidth * originalHeight > MAX_IMAGE_PIXELS) {
    throw new Error("图片尺寸过大（超过 2000 万像素）。请先缩小图片后重试。");
  }
  const size = getScaledSize(originalWidth, originalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("当前浏览器不支持 canvas，无法生成 BlurHash。");
  context.drawImage(image, 0, 0, size.width, size.height);
  let imageData: ImageData;
  try {
    imageData = context.getImageData(0, 0, size.width, size.height);
  } catch {
    throw new Error("浏览器禁止读取这张远程图片的像素。请确认图片源站已开放 CORS，或下载图片后改用本地文件。");
  }
  const blurhash = encode(imageData.data, size.width, size.height, BLURHASH_COMPONENT_X, BLURHASH_COMPONENT_Y);
  const meta = { url: markdownUrl || label, width: originalWidth, height: originalHeight, fileName: getFileName(markdownUrl || label) };
  const fragment = markdownUrl ? buildFragmentUrl(markdownUrl, blurhash, meta.width, meta.height) : "";
  const markdown = fragment ? `![${meta.fileName}](${fragment})` : "";
  return { id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, blurhash, meta, previewUrl: src, markdown, fragment };
}

function parseImageUrls(value: string) {
  const urls: string[] = [];
  for (const rawLine of value.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;

    const markdownPattern = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/gi;
    for (const match of line.matchAll(markdownPattern)) urls.push(match[1]);
    line = line.replace(markdownPattern, " ");

    const anglePattern = /<\s*(https?:\/\/[^>\s]+)\s*>/gi;
    for (const match of line.matchAll(anglePattern)) urls.push(match[1]);
    line = line.replace(anglePattern, " ");

    const barePattern = /https?:\/\/[^\s<>]+/gi;
    for (const match of line.matchAll(barePattern)) {
      urls.push(match[0].replace(/[)\]]+$/, ""));
    }
  }
  return [...new Set(urls.filter(Boolean))];
}

function extractImageUrlFromText(value: string) {
  return parseImageUrls(value)[0] || "";
}

function parseBatchUrls(value: string) {
  return parseImageUrls(value);
}


export default function App() {
  const [url, setUrl] = useState("");
  const [batchText, setBatchText] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [results, setResults] = useState<GeneratedItem[]>([]);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const objectUrlsRef = useRef<string[]>([]);

  useEffect(() => () => {
    objectUrlsRef.current.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
    objectUrlsRef.current = [];
  }, []);

  function releaseLocalPreviews() {
    objectUrlsRef.current.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
    objectUrlsRef.current = [];
  }

  async function generateUrls(values: string[]) {
    const uniqueUrls = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
    if (!uniqueUrls.length) {
      setStatus("error");
      setError("请至少输入一个图片 URL。");
      return;
    }
    if (uniqueUrls.length > MAX_BATCH_ITEMS) {
      setStatus("error");
      setError(`单次最多处理 ${MAX_BATCH_ITEMS} 个 URL，请分批提交。`);
      return;
    }

    releaseLocalPreviews();
    setStatus("loading");
    setError("");
    setResults([]);
    const nextResults: GeneratedItem[] = [];
    const failures: string[] = [];
    for (const rawUrl of uniqueUrls) {
      try {
        const normalizedUrl = normalizeImageUrl(rawUrl);
        const item = await generateFromSource(normalizedUrl, normalizedUrl, normalizedUrl);
        nextResults.push(item);
        setResults([...nextResults]);
      } catch (reason) {
        failures.push(`${rawUrl}: ${reason instanceof Error ? reason.message : "生成失败"}`);
      }
    }
    setStatus(nextResults.length ? "success" : "error");
    if (failures.length) setError(`以下项目处理失败：\n${failures.join("\n")}`);
    else setError("");
  }

  async function generateFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (files.length > MAX_BATCH_ITEMS) {
      setStatus("error");
      setError(`单次最多处理 ${MAX_BATCH_ITEMS} 张图片。`);
      return;
    }
    if (!files.length) return;
    releaseLocalPreviews();
    setStatus("loading");
    setError("");
    setResults([]);
    const nextResults: GeneratedItem[] = [];
    const failures: string[] = [];
    for (const file of files) {
      if (!ACCEPTED_FILE_TYPES.has(file.type)) {
        failures.push(`${file.name}: 不支持的图片格式`);
        continue;
      }
      if (file.size > MAX_LOCAL_FILE_BYTES) {
        failures.push(`${file.name}: 文件超过 10MB`);
        continue;
      }
      const objectUrl = URL.createObjectURL(file);
      try {
        const item = await generateFromSource(objectUrl, file.name);
        objectUrlsRef.current.push(objectUrl);
        nextResults.push(item);
        setResults([...nextResults]);
      } catch (reason) {
        URL.revokeObjectURL(objectUrl);
        failures.push(`${file.name}: ${reason instanceof Error ? reason.message : "生成失败"}`);
      }
    }
    setStatus(nextResults.length ? "success" : "error");
    setError(failures.length ? `部分文件未能处理：\n${failures.join("\n")}` : "");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const extractedUrl = extractImageUrlFromText(url);
    if (extractedUrl && extractedUrl !== url.trim()) setUrl(extractedUrl);
    await generateUrls([extractedUrl || url]);
  }

  async function handleBatchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await generateUrls(parseBatchUrls(batchText));
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const extractedUrl = extractImageUrlFromText(event.clipboardData.getData("text"));
    if (!extractedUrl) return;
    event.preventDefault();
    setUrl(extractedUrl);
    void generateUrls([extractedUrl]);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length) void generateFiles(event.dataTransfer.files);
  }

  async function copyText(key: string, value: string) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => current === key ? "" : current), 1800);
    } catch {
      setError("复制失败，请手动选中结果复制。");
    }
  }

  const allHashes = results.map((item) => item.blurhash).join("\n");
  const allMarkdown = results.filter((item) => item.markdown).map((item) => item.markdown).join("\n");

  return (
    <main className="page-shell">
      <section
        className={`tool-panel${dragging ? " is-dragging" : ""}`}
        aria-labelledby="page-title"
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
        onDrop={handleDrop}
      >
        <div className="title-block">
          <img className="brand-logo" src={logo} alt="" aria-hidden="true" />
          <div>
            <p className="eyebrow">URL to BlurHash</p>
            <h1 id="page-title">图片 URL 转 BlurHash</h1>
            <p className="title-copy">纯浏览器处理：支持单张、批量 URL 和本地图片拖放。</p>
          </div>
        </div>

        <form className="url-form" onSubmit={handleSubmit}>
          <label htmlFor="image-url">单张图片地址</label>
          <div className="input-row">
            <input id="image-url" inputMode="url" autoCapitalize="none" autoCorrect="off"
              placeholder="https://example.com/image.jpg" value={url}
              onChange={(event) => setUrl(event.target.value)} onPaste={handlePaste}
              disabled={status === "loading"} />
            <button className="primary-button" type="submit" disabled={status === "loading"}>
              {status === "loading" ? <Loader2 className="spin" size={20} /> : <ImageIcon size={20} />}
              <span>生成</span>
            </button>
          </div>
          <p className="helper-text">远程图片需允许 CORS；也可直接拖放本地图片，不会上传文件。</p>
        </form>

        <form className="batch-form" onSubmit={handleBatchSubmit}>
          <label htmlFor="batch-urls">批量图片地址 <span>最多 20 个，每行一个</span></label>
          <textarea id="batch-urls" rows={4} value={batchText}
            onChange={(event) => setBatchText(event.target.value)}
            placeholder={"https://example.com/one.jpg\nhttps://example.com/two.png"}
            disabled={status === "loading"} />
          <button className="secondary-button" type="submit" disabled={status === "loading"}>
            {status === "loading" ? "处理中…" : "批量生成"}
          </button>
        </form>

        <div className="drop-zone" onClick={() => fileInputRef.current?.click()} role="button" tabIndex={0}
          onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") fileInputRef.current?.click(); }}>
          <UploadCloud size={26} />
          <strong>拖放图片到这里，或点击选择文件</strong>
          <span>支持 PNG、JPEG、GIF、WebP、AVIF、BMP，单个文件最大 10MB</span>
          <input ref={fileInputRef} className="file-input" type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp"
            multiple onChange={(event) => { if (event.target.files) void generateFiles(event.target.files); event.target.value = ""; }} />
        </div>

        {status === "loading" && <p className="notice">正在处理图片，请稍候…</p>}
        {error && <p className="notice error" role="alert">{error}</p>}

        {results.length > 0 && (
          <section className="results-section" aria-label="生成结果">
            <div className="results-toolbar">
              <strong>生成结果（{results.length}）</strong>
              <div className="toolbar-actions">
                <button className="secondary-button" type="button" onClick={() => void copyText("all-hashes", allHashes)}>
                  {copied === "all-hashes" ? <Check size={16} /> : <Copy size={16} />} 复制全部 Hash
                </button>
                {allMarkdown && <button className="secondary-button" type="button" onClick={() => void copyText("all-markdown", allMarkdown)}>
                  {copied === "all-markdown" ? <Check size={16} /> : <Copy size={16} />} 复制全部 Markdown
                </button>}
              </div>
            </div>
            {results.map((item, index) => (
              <article className="result-card" key={item.id}>
                <div className="result-preview"><img src={item.previewUrl} alt={item.meta.fileName} /></div>
                <div className="result-details">
                  <div className="result-heading">
                    <span>{index + 1}. {item.meta.fileName}</span>
                    <span className="meta-chip">{item.meta.width} × {item.meta.height}</span>
                  </div>
                  <output className="hash-output">{item.blurhash}</output>
                  <div className="result-actions">
                    <button className="secondary-button" type="button" onClick={() => void copyText(`hash-${item.id}`, item.blurhash)}>
                      {copied === `hash-${item.id}` ? <Check size={16} /> : <Clipboard size={16} />} 复制 Hash
                    </button>
                    {item.markdown && <button className="secondary-button" type="button" onClick={() => void copyText(`md-${item.id}`, item.markdown)}>
                      {copied === `md-${item.id}` ? <Check size={16} /> : <Copy size={16} />} 复制 Markdown
                    </button>}
                    {item.fragment && <button className="secondary-button" type="button" onClick={() => void copyText(`fragment-${item.id}`, item.fragment)}>
                      {copied === `fragment-${item.id}` ? <Check size={16} /> : <Clipboard size={16} />} 复制 Fragment URL
                    </button>}
                  </div>
                </div>
              </article>
            ))}
          </section>
        )}
      </section>
    </main>
  );
}
