import { createServer, type IncomingMessage } from 'node:http';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { decodeFunctionData, encodeAbiParameters, hexToBytes, isHex, parseAbi, type Hex } from 'viem';
import { encodeAttestation, type Route } from './attestation.ts';
import { parseMessage } from './message.ts';

const gatewayAbi = parseAbi([
  'function getAttestations(bytes message) view returns (uint256[] signerIndexes, bytes[] signatures)',
]);
const MAX_BODY = 64 * 1024;

export interface GatewayRoute extends Route {
  threshold: number;
  /** In the same order as the keys in QuoridgePqIsm. */
  signers: { url: string; publicKey: Uint8Array }[];
}

/**
 * Collects attestations for the relayer (EIP-3668). It holds no keys and cannot forge
 * anything: the contract checks every signature again.
 */
export async function startGateway(routes: GatewayRoute[], port: number): Promise<{ stop(): Promise<void> }> {
  async function collect(message: Hex): Promise<Hex | undefined> {
    const { id, origin, destination } = parseMessage(message);
    const route = routes.find((r) => r.originDomain === origin && r.destinationDomain === destination);
    if (!route) return undefined;
    const signedData = encodeAttestation(route, id);

    const answers = await Promise.all(
      route.signers.map(async (signer, index) => {
        try {
          const res = await fetch(`${signer.url}/attestations/${id}`, { signal: AbortSignal.timeout(3000) });
          if (!res.ok) return undefined;
          const { signature } = (await res.json()) as { signature: Hex };
          // Drop bad signatures here, so one faulty signer cannot block deliveries.
          return ml_dsa44.verify(hexToBytes(signature), signedData, signer.publicKey) ? { index, signature } : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    const valid = answers.filter((a) => a !== undefined).slice(0, route.threshold);
    if (valid.length < route.threshold) return undefined;
    return encodeAbiParameters(
      [{ type: 'uint256[]' }, { type: 'bytes[]' }],
      [valid.map((a) => BigInt(a.index)), valid.map((a) => a.signature)],
    );
  }

  const server = createServer(async (req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (req.method !== 'POST') return reply(405, { message: 'Method not allowed' });
    let message: Hex;
    try {
      const { data } = JSON.parse(await readBody(req)) as { data?: unknown };
      if (!isHex(data)) throw new Error('data must be hex');
      [message] = decodeFunctionData({ abi: gatewayAbi, data }).args;
      parseMessage(message);
    } catch {
      return reply(400, { message: 'Invalid request' });
    }
    const data = await collect(message);
    // Hyperlane's relayer retries quickly when the body says "pending".
    return data ? reply(200, { data }) : reply(404, { status: 'pending', message: 'Not enough attestations yet' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(port, '127.0.0.1', resolve);
  });
  return {
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > MAX_BODY) throw new Error('Request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
