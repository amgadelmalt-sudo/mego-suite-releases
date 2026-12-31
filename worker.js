// Mego Suite site worker: /download streams the current installer from
// Drive behind the scenes, so visitors download from the site itself
// (no Drive warning page, no email, no GitHub) without R2.
// Update VERSION and DRIVE_ID together with index.html on every release.
// Published 2.9.53 after Amgad tested it licensed and approved publishing.
const VERSION = "2.9.53";
const DRIVE_ID = "1a0kDm2pIXiVoT8EN6KqxsgK33yREx9Gt";
const FILENAME = `MegoSuite-Setup-${VERSION}.exe`;
const DRIVE_URL =
  `https://drive.usercontent.google.com/download?id=${DRIVE_ID}` +
  "&export=download&confirm=t";
const COUNTER_URL = "https://mego-licenses.amgadelmalt.workers.dev/api/downloads";

// A fresh download is a GET with no Range, or a Range starting at byte 0
// (some download managers open that way). Resume requests start later
// and must not bump the counter again.
function isFreshDownload(request) {
  if (request.method !== "GET") return false;
  const range = request.headers.get("range");
  return !range || /^bytes=0-/.test(range.trim());
}

async function handleDownload(request, env, ctx) {
  const upstreamHeaders = new Headers();
  const range = request.headers.get("range");
  if (range) upstreamHeaders.set("range", range);
  const ifRange = request.headers.get("if-range");
  if (ifRange) upstreamHeaders.set("if-range", ifRange);

  let upstream;
  try {
    upstream = await fetch(DRIVE_URL, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "follow",
    });
  } catch {
    return Response.redirect(DRIVE_URL, 302);
  }

  const contentType = upstream.headers.get("content-type") || "";
  const okStatus = upstream.status === 200 || upstream.status === 206;
  if (!okStatus || contentType.includes("text/html")) {
    // Source fell over or served a web page instead of the file:
    // fall back to the plain Drive link rather than deliver a bad file.
    if (upstream.body) await upstream.body.cancel().catch(() => {});
    return Response.redirect(DRIVE_URL, 302);
  }

  if (isFreshDownload(request)) {
    // Service binding: a plain fetch to another workers.dev subdomain
    // on the same account does not reach it, so the counter never moved.
    // Send only a SHA-256 hash of IP + browser for approximate unique
    // downloaders in Amgad's admin page; never send the raw IP.
    const ip = request.headers.get("cf-connecting-ip") || "";
    const ua = request.headers.get("user-agent") || "";
    const bump = (async () => {
      const headers = {};
      if (ip) {
        const buf = await crypto.subtle.digest(
          "SHA-256", new TextEncoder().encode("mego-download:" + ip + "|" + ua));
        headers["x-download-visitor"] =
          [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
      }
      return env.LICENSES
        ? env.LICENSES.fetch(COUNTER_URL, { method: "POST", headers })
        : fetch(COUNTER_URL, { method: "POST", headers });
    })();
    ctx.waitUntil(bump.catch(() => {}));
  }

  const headers = new Headers({
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="${FILENAME}"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
  });
  for (const name of ["content-length", "content-range", "etag"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }

  // Stream the body through chunk by chunk; never buffer the ~112MB
  // installer in worker memory.
  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/download" || url.pathname === "/download/") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: { allow: "GET, HEAD" },
        });
      }
      return handleDownload(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
