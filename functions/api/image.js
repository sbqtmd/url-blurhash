const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;

const responseHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
};

function jsonError(message, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      ...responseHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isIpLiteral(hostname) {
  // URL normalizes many non-canonical IPv4 forms; reject IPv4 and IPv6 literals.
  return hostname.startsWith("[") || hostname.includes(":") ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname);
}

function validateImageUrl(value) {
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
    throw new Error("为安全起见，不允许直接请求 IP 地址。请使用公开网站域名。");
  }

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".test") ||
    hostname.endsWith(".invalid")
  ) {
    throw new Error("不允许请求本机或内部网络域名。");
  }

  // Only standard web ports are needed for loading public images.
  if (url.port && url.port !== "80" && url.port !== "443") {
    throw new Error("只允许使用 HTTP/HTTPS 标准端口（80/443）。");
  }

  url.hash = "";
  return url;
}

function limitedBody(body, maxBytes) {
  if (!body) return null;

  const reader = body.getReader();
  let total = 0;

  return new ReadableStream({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }

        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel("Image exceeds size limit");
          controller.error(new Error("图片超过 10MB。"));
          return;
        }

        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: responseHeaders,
  });
}

export async function onRequestGet({ request }) {
  let imageUrl;
  try {
    const requestUrl = new URL(request.url);
    const rawUrl = requestUrl.searchParams.get("url");
    if (!rawUrl) throw new Error("缺少 url 参数。");
    imageUrl = validateImageUrl(rawUrl);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "URL 参数无效。");
  }

  let upstream;
  let currentUrl = imageUrl;

  try {
    // Redirects are handled manually so every destination is validated too.
    for (let redirectCount = 0; ; redirectCount += 1) {
      upstream = await fetch(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.9",
        },
      });

      if (![301, 302, 303, 307, 308].includes(upstream.status)) break;

      const location = upstream.headers.get("Location");
      await upstream.body?.cancel();

      if (!location || redirectCount >= MAX_REDIRECTS) {
        return jsonError("远程图片重定向次数过多或目标无效。", 502);
      }

      try {
        currentUrl = validateImageUrl(new URL(location, currentUrl));
      } catch (error) {
        return jsonError(
          error instanceof Error ? error.message : "重定向目标不安全。",
          403,
        );
      }
    }
  } catch {
    return jsonError("远程图片请求失败或超时。", 502);
  }

  if (!upstream.ok) {
    await upstream.body?.cancel();
    return jsonError(`远程图片返回 ${upstream.status}。`, 502);
  }

  const contentType = upstream.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    await upstream.body?.cancel();
    return jsonError("这个 URL 返回的不是图片。", 415);
  }

  const contentLengthHeader = upstream.headers.get("Content-Length");
  const contentLength = contentLengthHeader ? Number(contentLengthHeader) : 0;
  if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) {
    await upstream.body?.cancel();
    return jsonError("图片超过 10MB，暂不处理过大的图片。", 413);
  }

  return new Response(limitedBody(upstream.body, MAX_IMAGE_BYTES), {
    status: 200,
    headers: {
      ...responseHeaders,
      "Content-Type": contentType,
      "Cache-Control": "public, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
