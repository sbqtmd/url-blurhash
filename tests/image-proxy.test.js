import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/image.js";

const IMAGE_URL = "https://images.example.org/photo.jpg";

function makeRequest(url) {
  return new Request(
    `https://blurhash.example/api/image?url=${encodeURIComponent(url)}`,
  );
}

function withFetch(t, implementation) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = implementation;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
}

test("rejects missing and unsafe image URLs", async (t) => {
  for (const [url, expectedStatus] of [
    ["", 400],
    ["file:///etc/passwd", 400],
    ["http://127.0.0.1/image.png", 400],
    ["http://localhost/image.png", 400],
    ["https://example.org:8443/image.png", 400],
  ]) {
    const response = await onRequestGet({ request: makeRequest(url) });
    assert.equal(response.status, expectedStatus, url);
  }
});

test("rejects redirects to IP literals before fetching them", async (t) => {
  let calls = 0;
  withFetch(t, async () => {
    calls += 1;
    return new Response(null, {
      status: 302,
      headers: { Location: "http://127.0.0.1/private" },
    });
  });

  const response = await onRequestGet({ request: makeRequest(IMAGE_URL) });
  assert.equal(response.status, 403);
  assert.equal(calls, 1);
});

test("rejects non-image and SVG content types", async (t) => {
  for (const contentType of ["text/html", "image/svg+xml"]) {
    withFetch(t, async () => new Response("<svg/>", {
      status: 200,
      headers: { "Content-Type": contentType },
    }));

    const response = await onRequestGet({ request: makeRequest(IMAGE_URL) });
    assert.equal(response.status, 415, contentType);
  }
});

test("rejects declared bodies larger than 10 MB", async (t) => {
  withFetch(t, async () => new Response("too large", {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(10 * 1024 * 1024 + 1),
    },
  }));

  const response = await onRequestGet({ request: makeRequest(IMAGE_URL) });
  assert.equal(response.status, 413);
});

test("rejects streamed bodies that exceed 10 MB without Content-Length", async (t) => {
  withFetch(t, async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(10 * 1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  }), {
    status: 200,
    headers: { "Content-Type": "image/png" },
  }));

  const response = await onRequestGet({ request: makeRequest(IMAGE_URL) });
  assert.equal(response.status, 413);
});

test("returns validated image bytes with safe response headers", async (t) => {
  const expected = new Uint8Array([137, 80, 78, 71]);
  withFetch(t, async () => new Response(expected, {
    status: 200,
    headers: { "Content-Type": "image/png; charset=binary" },
  }));

  const response = await onRequestGet({ request: makeRequest(IMAGE_URL) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/png");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), expected);
});
