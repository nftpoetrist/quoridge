// Serves the built site on this computer only: npm run build, then node web/serve.ts
// A new build shows up after a reload; the server does not need a restart.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.env.PORT ?? 4173);
const root = fileURLToPath(new URL("dist/", import.meta.url));
const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

createServer(async (req, res) => {
  try {
    // The URL parser resolves "..", so the path cannot leave dist/. Escapes stay escaped.
    // It throws on addresses such as "//", so it has to be inside the try.
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    const path = pathname === "/" ? "/index.html" : pathname === "/docs" ? "/docs.html" : pathname;
    const type = types[extname(path)];
    if (!type) throw new Error("Unknown file type");
    const body = await readFile(join(root, path));
    res.writeHead(200, {
      "content-type": type,
      // Files in assets/ have a hash of their content in the name, so a new build brings new names.
      // Everything else is asked for again every time.
      "cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
      // Other sites cannot put this page in a frame and trick someone into clicking. The rest of
      // the policy is inside the page, see vite.config.ts.
      "content-security-policy": "frame-ancestors 'none'",
      "referrer-policy": "no-referrer",
    }).end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
