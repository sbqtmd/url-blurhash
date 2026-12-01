const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_URL_LENGTH = 2048;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

// Only raster formats needed by the browser canvas pipeline are accepted.
// SVG is intentionally excluded because it can contain active content.
const ALLOWED_IMAGE_TYPES = new Set([
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

const SPECIAL_USE_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".test",
  ".invalid",
  ".example",
  ".onion",
  ".arpa",
  ".home",
  ".lan",
  ".corp",
  ".intranet",
  ".private",
  ".svc",
];

const responseHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
  "X-Content-Type-Options": "nosniff",
};

function jsonError(message, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...responseHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function isIpLiteral(hostname) {
  // URL canonicalizes many non-standard IPv4 spellings before this check.
  // IPv6 literals are enclosed in brackets and therefore also rejected.
  return hostname.startsWith("[") ||
    hostname.includes(":") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
}

function isPublicHostname(hostname) {
  // A public image host must be a fully-qualified DNS name, not a local
  // single-label hostname. URL has already normalized IDNs to ASCII.
  if (!hostname.includes(".") || hostname.length > 253) return false;

  const labels = hostname.split(".");
  if (labels.some((label) =>
    !label ||
    label.length > 63 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)
  )) {
    return false;
  }

  if (/^\d+$/.test(labels[labels.length - 1])) return false;

  return !SPECIAL_USE_SUFFIXES.some((suffix) =>
    hostname === suffix.slice(1) || hostname.endsWith(suffix)
  );
}

function validateImageUrl(value) {
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH) {
    throw new Error("图片 URL 无效或过长。");
  }

  let url;
  try {
    url = value instanceof URL ? new URL(value.toString()) : new URL(value);
  } catch {
    throw new Error("图片 URL 格式无效。");
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("只支持 http 或 https 图片地址。");
  }

  if (url.username || url.password) {
    throw new Error("图片 URL 不能包含用户名或密码。");
  }

  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname || isIpLiteral(hostname)) {
    throw new Error("不允许直接请求 IP 地址，请使用公开网站域名。");
  }

  if (!isPublicHostname(hostname)) {
    throw new Error("不允许请求本机、内网或特殊用途域名。");
  }

  // Explicit ports are unnecessary for public image URLs and increase risk.
  if (url.port) {
    throw new Error("图片地址不能使用自定义端口。");
  }

  url.hash = "";
  return url;
}

async function readLimitedBody(body, maxBytes) {
  if (!body) return new Uint8Array();

  const reader = body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Image exceeds size limit").catch(() => {});
        throw Object.assign(new Error("图片超过 10MB。"), { status: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: responseHeaders,
  });
}

export async function onRequestGet({ request }) {
  let currentUrl;

  try {
    const requestUrl = new URL(request.url);
    const rawUrl = requestUrl.searchParams.get("url");
    if (!rawUrl) throw new Error("缺少 url 参数。");
    currentUrl = validateImageUrl(rawUrl);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "URL 参数无效。");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("Request timed out"), REQUEST_TIMEOUT_MS);

  try {
    let upstream;

    // Redirects are manual so every redirect destination receives the same validation.
    for (let redirectCount = 0; ; redirectCount += 1) {
      upstream = await fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/bmp",
        },
      });

      if (![301, 302, 303, 307, 308].includes(upstream.status)) break;

      const location = upstream.headers.get("Location");
      await upstream.body?.cancel();

      if (!location || redirectCount >= MAX_REDIRECTS) {
        return jsonError("远程图片重定向次数过多或目标无效。", 502);
      }

      try {
        const nextUrl = validateImageUrl(new URL(location, currentUrl).toString());
        if (currentUrl.protocol === "https:" && nextUrl.protocol === "http:") {
          return jsonError("不允许从 HTTPS 图片地址降级重定向到 HTTP。", 403);
        }
        currentUrl = nextUrl;
      } catch (error) {
        return jsonError(
          error instanceof Error ? error.message : "重定向目标不安全。",
          403,
        );
      }
    }

    if (!upstream.ok) {
      await upstream.body?.cancel();
      return jsonError(`远程图片返回 ${upstream.status}。`, 502);
    }

    const contentType = (upstream.headers.get("Content-Type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();

    if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
      await upstream.body?.cancel();
      return jsonError("远程地址必须返回 PNG、JPEG、GIF、WebP、AVIF 或 BMP 图片。", 415);
    }

    const contentLengthHeader = upstream.headers.get("Content-Length");
    if (contentLengthHeader !== null) {
      const contentLength = Number(contentLengthHeader);
      if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
        await upstream.body?.cancel();
        return jsonError("远程图片响应长度无效。", 502);
      }
      if (contentLength > MAX_IMAGE_BYTES) {
        await upstream.body?.cancel();
        return jsonError("图片超过 10MB，暂不处理过大的图片。", 413);
      }
    }

    // Buffer and validate the complete body before returning 200. This ensures
    // oversize and interrupted downloads become proper HTTP errors, not broken 200s.
    const imageBytes = await readLimitedBody(upstream.body, MAX_IMAGE_BYTES);
    if (imageBytes.byteLength === 0) {
      return jsonError("远程图片内容为空。", 502);
    }

    return new Response(imageBytes, {
      status: 200,
      headers: {
        ...responseHeaders,
        "Content-Type": contentType,
        "Content-Length": String(imageBytes.byteLength),
        "Cache-Control": "public, max-age=3600",
      },
    });
  } catch (error) {
    if (error && error.status === 413) {
      return jsonError(error.message, 413);
    }
    if (controller.signal.aborted) {
      return jsonError("远程图片请求超时。", 504);
    }
    return jsonError("远程图片请求失败或读取中断。", 502);
  } finally {
    clearTimeout(timeout);
  }
}
