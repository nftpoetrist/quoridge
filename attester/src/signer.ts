import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, createPublicClient, hexToBytes, http, pad, type Address, type Hex } from 'viem';
import { encodeAttestation, type Route } from './attestation.ts';
import { pqKeyFromSeed } from './keys.ts';
import { dispatchAbi, parseMessage } from './message.ts';

export interface SignerConfig {
  route: Route;
  rpcUrl: string;
  seed: Hex;
  /** Only messages between these two token routers are signed. */
  originRouter: Address;
  destinationRouter: Address;
  startBlock: bigint;
  dataDir: string;
  port: number;
  pollMs: number;
  /** The public QMS RPC rejects log queries over more than 100 blocks. */
  maxLogRange: bigint;
}

interface State {
  nextBlock: string;
  signatures: Record<Hex, Hex>;
}

export interface RunningSigner {
  publicKey: Uint8Array;
  stop(): Promise<void>;
}

/**
 * Watches one origin chain, signs bridge messages once their block is finalized and
 * serves the signatures. It never signs on request: the HTTP side is read-only.
 */
export async function startSigner(config: SignerConfig): Promise<RunningSigner> {
  const { route } = config;
  const { publicKey, secretKey } = pqKeyFromSeed(hexToBytes(config.seed));
  const client = createPublicClient({ transport: http(config.rpcUrl) });

  const chainId = await client.getChainId();
  if (chainId !== route.originDomain) throw new Error(`RPC serves chain ${chainId}, expected ${route.originDomain}`);

  mkdirSync(config.dataDir, { recursive: true });
  const statePath = join(config.dataDir, 'state.json');
  const state = loadState(statePath, config.startBlock);
  let lastError: string | undefined;

  async function scan(): Promise<void> {
    const finalized = (await client.getBlock({ blockTag: 'finalized' })).number;
    let from = BigInt(state.nextBlock);
    if (from === config.startBlock && finalized < from) return; // the start block is not final yet
    if (finalized + 1n < from) {
      throw new Error(`Finalized block went back to ${finalized}. The chain was reset or the RPC is faulty; not signing.`);
    }
    while (from <= finalized && !stopped) {
      const last = from + config.maxLogRange - 1n;
      const to = last < finalized ? last : finalized;
      const logs = await client.getLogs({
        address: route.originMailbox,
        event: dispatchAbi[0],
        args: { sender: config.originRouter, destination: route.destinationDomain, recipient: pad(config.destinationRouter) },
        fromBlock: from,
        toBlock: to,
        strict: true,
      });
      for (const log of logs) {
        const message = parseMessage(log.args.message);
        // Do not rely on the RPC having applied the filter.
        const expected =
          log.address.toLowerCase() === route.originMailbox.toLowerCase() &&
          message.origin === route.originDomain &&
          message.destination === route.destinationDomain &&
          message.sender === pad(config.originRouter).toLowerCase() &&
          message.recipient === pad(config.destinationRouter).toLowerCase();
        if (!expected) throw new Error(`RPC returned an unexpected message ${message.id}; not signing.`);
        state.signatures[message.id] ??= bytesToHex(ml_dsa44.sign(encodeAttestation(route, message.id), secretKey));
      }
      from = to + 1n;
      state.nextBlock = from.toString();
      saveState(statePath, state);
    }
  }

  let stopped = false;
  let wake = () => {};
  const loop = (async () => {
    while (!stopped) {
      try {
        await scan();
        lastError = undefined;
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (text !== lastError) console.error(`[signer :${config.port}] ${text}`);
        lastError = text;
      }
      if (!stopped) await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, config.pollMs); });
    }
  })();

  const server = createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    };
    if (req.method !== 'GET') return reply(405, { error: 'Method not allowed' });
    if (req.url === '/health') {
      return reply(lastError ? 503 : 200, { ok: !lastError, nextBlock: state.nextBlock, originDomain: route.originDomain });
    }
    const id = /^\/attestations\/(0x[0-9a-f]{64})$/.exec(req.url ?? '')?.[1] as Hex | undefined;
    const signature = id && Object.hasOwn(state.signatures, id) ? state.signatures[id] : undefined;
    return signature ? reply(200, { signature }) : reply(404, { error: 'Not signed' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(config.port, '127.0.0.1', resolve);
  });

  return {
    publicKey,
    async stop() {
      stopped = true;
      wake();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await loop;
    },
  };
}

function loadState(path: string, startBlock: bigint): State {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as State;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { nextBlock: startBlock.toString(), signatures: {} };
  }
}

/** Replaces the file in one step, so a crash cannot leave a half-written state. */
function saveState(path: string, state: State): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(state));
  renameSync(`${path}.tmp`, path);
}
