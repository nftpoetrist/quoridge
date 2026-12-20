// Serves the site on this computer only: node web/serve.ts
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const port = Number(process.env.PORT ?? 4173);
const files: Record<string, [name: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/background.js": ["background.js", "text/javascript; charset=utf-8"],
  "/bridge.js": ["bridge.js", "text/javascript; charset=utf-8"],
  "/fonts/instrument-sans-latin.woff2": ["fonts/instrument-sans-latin.woff2", "font/woff2"],
  "/fonts/instrument-sans-latin-ext.woff2": ["fonts/instrument-sans-latin-ext.woff2", "font/woff2"],
};

createServer(async (req, res) => {
  const file = files[(req.url ?? "/").split("?")[0]];
  if (!file) {
    res.writeHead(404).end("Not found");
    return;
  }
  try {
    const body = await readFile(new URL(`public/${file[0]}`, import.meta.url));
    res.writeHead(200, { "content-type": file[1], "cache-control": "no-store" }).end(body);
  } catch {
    res.writeHead(500).end("Could not read the file");
  }
}).listen(port, "127.0.0.1", () => console.log(`http://localhost:${port}`));
