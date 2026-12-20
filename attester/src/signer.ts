import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, createPublicClient, hexToBytes, http, pad, type Address, type Hex, type PublicClient } from 'viem';
import { encodeAttestation, type Route } from './attestation.ts';
import { pqKeyFromSeed } from './keys.ts';
import { dispatchAbi, parseMessage } from './message.ts';

/** One direction of one asset: a token router and its counterpart on the other chain. */
export interface SignerPath {
  originRouter: Address;
  destinationRouter: Address;
  /** The routers were deployed no earlier than this block of the origin chain. */
  startBlock: bigint;
}

export interface SignerConfig {
  route: Route;
  /** Independent RPCs. More than half must give the same answer before anything is signed. */
  rpcUrls: string[];
  /** Sign when the RPCs call a block finalized, or when this many blocks are on top of it. */
  finality: 'finalized' | number;
  seed: Hex;
  /** Only messages from a router to its own counterpart are signed. */
  paths: SignerPath[];
  dataDir: string;
  port: number;
  pollMs: number;
  /** The public QMS RPC rejects log queries over more than 100 blocks. */
  maxLogRange: bigint;
}

interface State {
  nextBlock: string;
  /** The paths that were watched up to nextBlock. Missing in files from before there were several. */
  paths?: string[];
  signatures: Record<Hex, Hex>;
}

export interface RunningSigner {
  publicKey: Uint8Array;
  stop(): Promise<void>;
}

/**
 * Watches one origin chain, signs bridge messages once their block is deep enough and
 * serves the signatures. It never signs on request: the HTTP side is read-only.
 */
export async function startSigner(config: SignerConfig): Promise<RunningSigner> {
  const { route } = config;
  const { publicKey, secretKey } = pqKeyFromSeed(hexToBytes(config.seed));
  const clients = config.rpcUrls.map((url) => createPublicClient({
    // No retries here: a dead RPC must not hold up the others, and the next poll tries again.
    transport: http(url, { retryCount: 0, timeout: 5_000 }),
  }));
  const quorum = Math.floor(clients.length / 2) + 1;
  if (!config.paths.length) throw new Error('No token routers to watch');
  const firstBlock = config.paths.reduce((min, p) => (p.startBlock < min ? p.startBlock : min), config.paths[0]!.startBlock);
  const pathKey = (sender: Hex, recipient: Hex) => `${pad(sender)}:${pad(recipient)}`.toLowerCase();
  const allowed = new Set(config.paths.map((p) => pathKey(p.originRouter, p.destinationRouter)));
  const senders = config.paths.map((p) => p.originRouter);
  const recipients = config.paths.map((p) => pad(p.destinationRouter));
  const includes = (list: Hex[], value: Hex) => list.some((item) => pad(item).toLowerCase() === value);

  /** Asks every RPC and returns the answers of those that replied; fails below the quorum. */
  async function askAll<T>(ask: (client: PublicClient) => Promise<T>): Promise<T[]> {
    const results = await Promise.allSettled(clients.map((c) => ask(c)));
    const answers = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    if (answers.length < quorum) {
      const failed = results.find((r) => r.status === 'rejected')!;
      throw new Error(`Only ${answers.length} of ${clients.length} RPCs answered: ${String(failed.reason?.shortMessage ?? failed.reason)}`);
    }
    return answers;
  }

  for (const chainId of await askAll((c) => c.getChainId())) {
    if (chainId !== route.originDomain) throw new Error(`RPC serves chain ${chainId}, expected ${route.originDomain}`);
  }

  mkdirSync(config.dataDir, { recursive: true });
  const statePath = join(config.dataDir, 'state.json');
  const state = loadState(statePath, config.paths.map((p) => ({ key: pathKey(p.originRouter, p.destinationRouter), startBlock: p.startBlock })), firstBlock);
  let lastError: string | undefined;

  async function scan(): Promise<void> {
    const { finality } = config;
    const heights = await askAll(async (c) => finality === 'finalized'
      ? (await c.getBlock({ blockTag: 'finalized' })).number
      : (await c.getBlockNumber({ cacheTime: 0 })) - BigInt(finality));
    // The highest block that a quorum has reached, so one RPC alone cannot push it forward.
    const finalized = heights.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))[quorum - 1]!;
    let from = BigInt(state.nextBlock);
    if (from === firstBlock && finalized < from) return; // the start block is not final yet
    if (finalized + 1n < from && from - finalized <= 100n) return; // the RPCs are briefly behind
    if (finalized + 1n < from) {
      throw new Error(`Finalized block went back to ${finalized}. The chain was reset or the RPC is faulty; not signing.`);
    }
    while (from <= finalized && !stopped) {
      const last = from + config.maxLogRange - 1n;
      const to = last < finalized ? last : finalized;
      const answers = await askAll(async (c) => {
        const [logs, block] = await Promise.all([
          c.getLogs({
            address: route.originMailbox,
            event: dispatchAbi[0],
            args: { sender: senders, destination: route.destinationDomain, recipient: recipients },
            fromBlock: from,
            toBlock: to,
            strict: true,
          }),
          // Proves that this RPC has the whole range and is on the same chain as the others.
          c.getBlock({ blockNumber: to }),
        ]);
        return { logs, key: JSON.stringify([block.hash, logs.map((l) => [l.address, l.blockHash, l.args.message])]).toLowerCase() };
      });
      const agreed = answers.find((a) => answers.filter((b) => b.key === a.key).length >= quorum);
      if (!agreed) throw new Error(`The RPCs disagree about blocks ${from} to ${to}; not signing.`);
      for (const log of agreed.logs) {
        const message = parseMessage(log.args.message);
        // Do not rely on the RPC having applied the filter.
        const expected =
          log.address.toLowerCase() === route.originMailbox.toLowerCase() &&
          message.origin === route.originDomain &&
          message.destination === route.destinationDomain &&
          includes(senders, message.sender) &&
          includes(recipients, message.recipient);
        if (!expected) throw new Error(`RPC returned an unexpected message ${message.id}; not signing.`);
        // The filter also matches a router of one asset writing to a router of another asset.
        // That is never a transfer, and it must not stop the signer either.
        if (!allowed.has(pathKey(message.sender, message.recipient))) {
          console.error(`[signer :${config.port}] ${message.id} goes to the router of another asset; not signing it.`);
          continue;
        }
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

/**
 * A path that was not watched before is read from its own first block, even if the signer is
 * already past it. Otherwise transfers sent before the signer knew the path would wait forever.
 */
function loadState(path: string, paths: { key: string; startBlock: bigint }[], firstBlock: bigint): State {
  let state: State;
  try {
    state = JSON.parse(readFileSync(path, 'utf8')) as State;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    state = { nextBlock: firstBlock.toString(), signatures: {} };
  }
  for (const { key, startBlock } of paths) {
    if (!state.paths?.includes(key) && startBlock < BigInt(state.nextBlock)) state.nextBlock = startBlock.toString();
  }
  state.paths = paths.map((p) => p.key);
  return state;
}

/** Replaces the file in one step, so a crash cannot leave a half-written state. */
function saveState(path: string, state: State): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(state));
  renameSync(`${path}.tmp`, path);
}
