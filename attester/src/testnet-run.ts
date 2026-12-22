// Runs every service of the bridge: 6 validators, 6 PQ signers, the gateway, the relayer and the fee keeper.
// Restarts a service that exits. Stop it with SIGTERM or Ctrl-C.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { privateKeyToAccount } from 'viem/accounts';
import { agentConfig, gasPaymentEnforcement, relayerWhitelist } from './agents.ts';
import { startFeeKeeper } from './fees.ts';
import { startGateway } from './gateway.ts';
import { readSecretFile } from './keys.ts';
import { startSigner } from './signer.ts';
import {
  agentBin, chains, coreAddress, dir, feeChain, feeKeyFile, GATEWAY_PORT, indexes, keyFile, names, other, pairs, readDeployment, relayerKeyFile, THRESHOLD,
} from './testnet.ts';

const d = readDeployment();
const run = `${dir}/run`;
const pidFile = `${run}/pid`;
mkdirSync(`${run}/logs`, { recursive: true });
mkdirSync(`${run}/config`, { recursive: true }); // the agents require this folder; it stays empty

if (existsSync(pidFile)) {
  const pid = Number(readFileSync(pidFile, 'utf8'));
  // After a crash or reboot another program may have the old number, so look at what it runs.
  const command = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout;
  if (command.includes('testnet-run') && pid !== process.pid) throw new Error(`The services already run as process ${pid}`);
}
writeFileSync(pidFile, String(process.pid));

const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let stopping = false;
const stops: (() => Promise<void>)[] = [];
const children = new Map<string, ChildProcess>();

// Validators sign only what most RPCs agree on. The relayer cannot forge anything, so it just
// needs one that works.
for (const [file, rpcConsensus] of [['validator', 'quorum'], ['relayer', 'fallback']] as const) {
  writeFileSync(`${run}/agents-${file}.json`, JSON.stringify(agentConfig(names.map((n) => ({
    name: n, displayName: chains[n].displayName, domain: chains[n].domain, rpcUrls: chains[n].rpcUrls, rpcConsensus, finality: chains[n].finality, symbol: chains[n].symbol,
    blockTime: chains[n].blockTime, startBlock: d.startBlock[n],
    mailbox: coreAddress(n, 'mailbox'), merkleTreeHook: coreAddress(n, 'merkleTreeHook'), validatorAnnounce: coreAddress(n, 'validatorAnnounce'),
    interchainGasPaymaster: d.fees?.contracts[n].igp,
  }))), null, 2));
}

function agent(name: string, program: 'validator' | 'relayer', config: 'validator' | 'relayer', env: Record<string, string>): void {
  let delay = 5_000;
  const start = () => {
    if (stopping) return;
    const started = Date.now();
    const fd = openSync(`${run}/logs/${name}.log`, 'a');
    const child = spawn(`${agentBin}/${program}`, {
      // Validators publish their checkpoint path onchain for good. It is relative to this
      // folder so that no user name or home directory ends up there.
      cwd: run,
      stdio: ['ignore', fd, fd],
      env: { PATH: process.env.PATH, CONFIG_FILES: `${run}/agents-${config}.json`, HYP_LOG_FORMAT: 'compact', HYP_LOG_LEVEL: 'info', NO_COLOR: '1', ...env },
    });
    closeSync(fd);
    children.set(name, child);
    let ended = false;
    const restart = (reason: string) => {
      if (ended) return;
      ended = true;
      children.delete(name);
      if (stopping) return;
      delay = Date.now() - started > 600_000 ? 5_000 : Math.min(delay * 2, 300_000);
      log(`${name} stopped (${reason}), restarting in ${delay / 1000} s`);
      setTimeout(start, delay);
    };
    child.on('exit', (code, signal) => restart(signal ?? `code ${code}`));
    child.on('error', (e) => restart(e.message));
  };
  start();
}

async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  log('stopping');
  for (const c of children.values()) c.kill('SIGTERM');
  const kill = setTimeout(() => { for (const c of children.values()) c.kill('SIGKILL'); }, 15_000);
  await Promise.all(stops.map((s) => s()));
  while (children.size) await sleep(100);
  clearTimeout(kill);
  rmSync(pidFile, { force: true });
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// The network may be missing right after a restart or wake-up, so the first connection is retried.
async function patiently<T>(name: string, start: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await start(); } catch (error) {
      log(`${name} could not start: ${(error as Error).message.split('\n')[0]}; retrying`);
      await sleep(15_000);
    }
  }
}

const signers = await Promise.all(pairs.flatMap(([origin, destination], p) => indexes.map(async (i) => {
  const port = 8600 + p * 10 + i;
  const signer = await patiently(`pq-${origin}-${i}`, () => startSigner({
    route: d.routes[origin], rpcUrls: chains[origin].rpcUrls, finality: chains[origin].finality, seed: readSecretFile(keyFile('pq', origin, i)),
    paths: d.bridges.map((b) => ({ originRouter: b.routers[origin], destinationRouter: b.routers[destination], startBlock: BigInt(b.startBlock[origin]) })),
    dataDir: `${run}/pq-${origin}-${i}`, port, pollMs: 6_000, maxLogRange: 99n,
  }));
  stops.push(() => signer.stop());
  return { origin, url: `http://127.0.0.1:${port}`, publicKey: signer.publicKey };
})));
const gateway = await startGateway(
  pairs.map(([o]) => ({ ...d.routes[o], threshold: THRESHOLD, signers: signers.filter((s) => s.origin === o) })), GATEWAY_PORT,
);
stops.push(() => gateway.stop());

let metrics = 9100;
for (const [origin] of pairs) for (const i of indexes) {
  const key = readSecretFile(keyFile('ecdsa', origin, i));
  agent(`validator-${origin}-${i}`, 'validator', 'validator', {
    HYP_ORIGINCHAINNAME: origin, HYP_VALIDATOR_KEY: key, HYP_DB: `${run}/db-${origin}-${i}`, HYP_INTERVAL: '6',
    HYP_CHECKPOINTSYNCER_TYPE: 'localStorage', HYP_CHECKPOINTSYNCER_PATH: `checkpoints/${origin}-${i}`,
    [`HYP_CHAINS_${origin.toUpperCase()}_SIGNER_KEY`]: key, HYP_METRICSPORT: String(metrics++),
  });
}
agent('relayer', 'relayer', 'relayer', {
  HYP_RELAYCHAINS: names.join(','), HYP_DB: `${run}/db-relayer`, HYP_DEFAULTSIGNER_KEY: readSecretFile(relayerKeyFile),
  HYP_ALLOWLOCALCHECKPOINTSYNCERS: 'true', HYP_IGPINDEXINGENABLED: String(!!d.fees), HYP_GASPAYMENTENFORCEMENT: gasPaymentEnforcement(d.fees),
  HYP_WHITELIST: relayerWhitelist(d.bridges.flatMap((b) => pairs.map(([o, t]) => ({ origin: chains[o].domain, sender: b.routers[o], destination: chains[t].domain, recipient: b.routers[t] })))),
  HYP_METRICSPORT: String(metrics++),
});
if (d.fees) {
  const fees = d.fees.contracts;
  const keeper = startFeeKeeper({
    sides: names.map((n) => ({ chain: feeChain(n), remote: feeChain(other(n)), contracts: fees[n] })),
    account: privateKeyToAccount(readSecretFile(feeKeyFile)), log,
    intervalMs: Number(process.env.QUORIDGE_FEE_KEEPER_SECONDS ?? 300) * 1000,
  });
  stops.push(keeper.stop);
}
log(`started: ${signers.length} PQ signers, gateway, ${children.size} agents${d.fees ? ', fee keeper' : ''} for ${d.bridges.map((b) => b.id).join(', ')}`);

// Keep always-on logs from filling the disk.
setInterval(() => {
  for (const name of children.keys()) {
    const file = `${run}/logs/${name}.log`;
    if (existsSync(file) && statSync(file).size > 50_000_000) truncateSync(file, 0);
  }
}, 3_600_000);
