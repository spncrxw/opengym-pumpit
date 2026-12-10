// What the Worker adds to every response, the signed-out page, and the one change it makes to the
// app's document (the media switch, and the hashes of upstream's inline boot script for the CSP).

const BASE_CSP = [
  "default-src 'self'",
  // React sets inline style attributes everywhere; nothing else inline is allowed.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // The portals frame the app on their own origin (R210); nobody else may.
  "frame-ancestors 'self'",
];

/** The policy, with `script-src` allowing the given inline-script hashes ('sha256-…') beside 'self'. */
export function contentSecurityPolicy(scriptHashes: ReadonlyArray<string>): string {
  return [...BASE_CSP, ["script-src 'self'", ...scriptHashes.map((hash) => `'${hash}'`)].join(" ")].join("; ");
}

/**
 * The headers every response carries besides the CSP (R177): HSTS, no indexing, nosniff, same-origin
 * referrers, and a Permissions-Policy that leaves the app only the camera and microphone it uses
 * (photo and scan capture, voice notes) and switches off the rest it never touches. Kept short:
 * a long header block is what R202's WebKit HTTP/3 bug trips on. The same lines are in `_headers`.
 */
export const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ["Strict-Transport-Security", "max-age=31536000"],
  ["Permissions-Policy", "camera=(self), microphone=(self), geolocation=(), payment=(), usb=(), display-capture=()"],
  ["X-Robots-Tag", "noindex, nofollow, noarchive"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "same-origin"],
];

/** Every response: CSP and SECURITY_HEADERS. No X-Frame-Options: DENY, since the portals frame this app. */
export function withSecurityHeaders(response: Response, scriptHashes: ReadonlyArray<string> = []): Response {
  const out = new Response(response.body, response);

  out.headers.set("Content-Security-Policy", contentSecurityPolicy(scriptHashes));
  SECURITY_HEADERS.forEach(([name, value]) => out.headers.set(name, value));
  out.headers.delete("X-Frame-Options");

  return out;
}

/** "Open Training again from the portal": nothing about why beyond that. */
export function signedOutPage(): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>Pump It Training</title>
<style>
:root{color-scheme:dark light}
body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;background:Canvas;color:CanvasText;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}
h1{font-size:20px;margin:0 0 8px}p{margin:0;opacity:.7}
</style></head><body><main>
<h1>Signed out of Training</h1>
<p>Open Training again from the portal.</p>
</main></body></html>`;

  return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

const INLINE_SCRIPT = /<script>([\s\S]*?)<\/script>/g;

async function sha256Base64(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

  return `sha256-${btoa(String.fromCharCode(...digest))}`;
}

/** The CSP hashes of the document's inline scripts (upstream's boot watchdog), so they may run and nothing else inline may. */
export async function inlineScriptHashes(html: string): Promise<string[]> {
  return Promise.all([...html.matchAll(INLINE_SCRIPT)].map((match) => sha256Base64(match[1] ?? "")));
}

/** The document with `<meta name="pumpit-media">`, which the app reads before it draws a single exercise. */
export function withMediaMeta(html: string, media: boolean): string {
  return html.replace("</head>", `<meta name="pumpit-media" content="${media ? "on" : "off"}">\n</head>`);
}
