import { createServer } from 'node:http';

/**
 * Anvil writes "custom error 0x<selector>: ..." into the error message and the relayer reads
 * the first hex value it finds there. QMS Testnet and Sepolia answer "execution reverted"
 * with the full data, so this proxy makes Anvil answer the same way.
 */
const strip = (r: any) => {
  if (r?.error?.message?.startsWith('execution reverted: custom error')) r.error.message = 'execution reverted';
  return r;
};

export async function startProxy(target: string, port: number): Promise<() => Promise<void>> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    try {
      const upstream = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
      const json = await upstream.json() as any;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Array.isArray(json) ? json.map(strip) : strip(json)));
    } catch { res.writeHead(502).end(); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(port, '127.0.0.1', resolve); });
  return async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); };
}
