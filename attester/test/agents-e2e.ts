// Round trip on the local chains with Hyperlane's own validator and relayer binaries.
// Usage: node attester/test/agents-e2e.ts <directory with the binaries>
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, pad, parseAbi, parseEther, parseEventLogs, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createServer } from 'node:http';
import { agentConfig, relayerWhitelist } from '../src/agents.ts';
import { startGateway } from '../src/gateway.ts';
import { readSecretFile } from '../src/keys.ts';
import { dispatchAbi, parseMessage } from '../src/message.ts';
import { startSigner } from '../src/signer.ts';
import { chains, coreAddress, dev, GATEWAY_PORT, keyFile, pairs, readDeployment, root, SIGNERS, THRESHOLD, type ChainName } from './local.ts';

const bin = process.argv[2];
if (!bin) throw new Error('Usage: node attester/test/agents-e2e.ts <directory with validator and relayer>');
const dir = `${root}.local/agents`;
rmSync(dir, { recursive: true, force: true });
mkdirSync(`${dir}/logs`, { recursive: true });
mkdirSync(`${dir}/config`); // the agents require this folder; ours stays empty so no built-in chain is loaded

const abi = parseAbi([
  'function claim()', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)', 'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)',
]);
const names = Object.keys(chains) as ChainName[];
const client = Object.fromEntries(names.map((n) => [n, createPublicClient({ transport: http(chains[n].rpc), pollingInterval: 200 })])) as Record<ChainName, any>;
const wallet = Object.fromEntries(names.map((n) => [n, createWalletClient({ account: dev, transport: http(chains[n].rpc) })])) as Record<ChainName, any>;
async function write(chain: ChainName, address: Address, functionName: string, args: unknown[] = []) {
  const hash = await wallet[chain].writeContract({ chain: null, address, abi, functionName, args });
  const receipt = await client[chain].waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', functionName);
  return receipt;
}
const read = (chain: ChainName, address: Address, functionName: string, args: unknown[] = []): Promise<bigint> =>
  client[chain].readContract({ address, abi, functionName, args });
async function rpc(chain: ChainName, method: string, params: unknown[]) {
  await client[chain].request({ method, params });
}

const config = readFileSync(`${root}hyperlane/registry/deployments/warp_routes/tUSD/local-config.yaml`, 'utf8');
const field = (chain: ChainName, name: string) =>
  new RegExp(`(?:^|\\s)${name}: "(0x[0-9a-fA-F]{40})"`).exec(config.split(/^  - /m).find((p) => p.includes(`chainName: ${chain}`))!)![1] as Address;
const router = { localsepolia: field('localsepolia', 'addressOrDenom'), localqms: field('localqms', 'addressOrDenom') };
const token = field('localsepolia', 'collateralAddressOrDenom');
const { routes } = readDeployment();
const indexes = [...Array(SIGNERS).keys()];

writeFileSync(`${dir}/config.json`, JSON.stringify(agentConfig(names.map((n) => ({
  name: n, displayName: n, domain: chains[n].domain, rpcUrls: [proxyUrl(n)], symbol: n === 'localqms' ? 'QMS' : 'ETH', blockTime: 1, startBlock: 0,
  mailbox: coreAddress(n, 'mailbox'), merkleTreeHook: coreAddress(n, 'merkleTreeHook'), validatorAnnounce: coreAddress(n, 'validatorAnnounce'),
}))), null, 2));

/**
 * Anvil writes "custom error 0x<selector>: ..." into the error message and the relayer reads
 * the first hex value it finds there. QMS Testnet and Sepolia answer "execution reverted"
 * with the full data, so this proxy makes Anvil answer the same way.
 */
function proxyUrl(n: ChainName) { return `http://127.0.0.1:${chains[n].domain === chains.localsepolia.domain ? 8745 : 8746}`; }
const strip = (r: any) => {
  if (r?.error?.message?.startsWith('execution reverted: custom error')) r.error.message = 'execution reverted';
  return r;
};
async function startProxy(n: ChainName): Promise<() => Promise<void>> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    try {
      const upstream = await fetch(chains[n].rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
      const json = await upstream.json() as any;
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Array.isArray(json) ? json.map(strip) : strip(json)));
    } catch { res.writeHead(502).end(); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(Number(new URL(proxyUrl(n)).port), '127.0.0.1', resolve); });
  return async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); };
}

const children: ChildProcess[] = [];
let stopping = false;
let crashed: string | undefined;
function run(name: string, program: string, env: Record<string, string>) {
  const log = openSync(`${dir}/logs/${name}.log`, 'w');
  const child = spawn(`${bin}/${program}`, {
    cwd: dir,
    stdio: ['ignore', log, log],
    env: { PATH: process.env.PATH, CONFIG_FILES: `${dir}/config.json`, HYP_LOG_FORMAT: 'compact', HYP_LOG_LEVEL: 'info', NO_COLOR: '1', ...env },
  });
  closeSync(log);
  child.on('exit', (code) => { if (!stopping) crashed = `${name} exited with code ${code}, see .local/agents/logs/${name}.log`; });
  child.on('error', (e) => { crashed = `${name}: ${e.message}`; });
  children.push(child);
}
async function until(label: string, seconds: number, done: () => Promise<boolean>) {
  const begin = Date.now();
  while (!(await done())) {
    if (crashed) throw new Error(crashed);
    if (Date.now() - begin > seconds * 1000) throw new Error(`Timed out: ${label}. Logs are in .local/agents/logs`);
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log(`PASS  ${label} (${((Date.now() - begin) / 1000).toFixed(1)} s)`);
}

const stops: (() => Promise<void>)[] = [];
try {
  for (const n of names) { await rpc(n, 'evm_increaseTime', [90_000]); await rpc(n, 'evm_mine', []); }

  for (const n of names) stops.push(await startProxy(n));

  const started = await Promise.all(pairs.flatMap(([origin, destination], p) => indexes.map(async (i) => {
    const port = 8600 + p * 10 + i;
    const signer = await startSigner({
      route: routes[origin], rpcUrl: chains[origin].rpc, seed: readSecretFile(keyFile('pq', origin, i)),
      originRouter: router[origin], destinationRouter: router[destination], startBlock: 0n,
      dataDir: `${dir}/pq-${origin}-${i}`, port, pollMs: 500, maxLogRange: 100n,
    });
    stops.push(() => signer.stop());
    return { origin, url: `http://127.0.0.1:${port}`, publicKey: signer.publicKey };
  })));
  const gateway = await startGateway(pairs.map(([o]) => ({ ...routes[o], threshold: THRESHOLD, signers: started.filter((s) => s.origin === o) })), GATEWAY_PORT);
  stops.push(() => gateway.stop());

  let metrics = 9100;
  for (const [origin] of pairs) for (const i of indexes) {
    const key = readSecretFile(keyFile('ecdsa', origin, i));
    await rpc(origin, 'anvil_setBalance', [privateKeyToAccount(key).address, toHex(parseEther('1'))]);
    run(`validator-${origin}-${i}`, 'validator', {
      HYP_ORIGINCHAINNAME: origin, HYP_VALIDATOR_KEY: key, HYP_DB: `${dir}/db-${origin}-${i}`, HYP_INTERVAL: '1',
      HYP_CHECKPOINTSYNCER_TYPE: 'localStorage', HYP_CHECKPOINTSYNCER_PATH: `${dir}/checkpoints-${origin}-${i}`,
      [`HYP_CHAINS_${origin.toUpperCase()}_SIGNER_KEY`]: key, HYP_METRICSPORT: String(metrics++),
    });
  }
  const relayerKey = generatePrivateKey();
  const relayer = privateKeyToAccount(relayerKey).address;
  for (const n of names) await rpc(n, 'anvil_setBalance', [relayer, toHex(parseEther('10'))]);
  run('relayer', 'relayer', {
    HYP_RELAYCHAINS: names.join(','), HYP_DB: `${dir}/db-relayer`, HYP_DEFAULTSIGNER_KEY: relayerKey,
    HYP_ALLOWLOCALCHECKPOINTSYNCERS: 'true', HYP_IGPINDEXINGENABLED: 'false', HYP_GASPAYMENTENFORCEMENT: '[{"type":"none"}]',
    HYP_WHITELIST: relayerWhitelist(pairs.map(([o, d]) => ({ origin: chains[o].domain, sender: router[o], destination: chains[d].domain, recipient: router[d] }))),
    HYP_METRICSPORT: String(metrics++),
  });

  await write('localsepolia', token, 'claim');
  await write('localsepolia', token, 'approve', [router.localsepolia, 2n ** 256n - 1n]);

  // Follows this exact message, so a leftover from an earlier run cannot pass the test.
  async function transfer(origin: ChainName, destination: ChainName, amount: string, label: string) {
    const receipt = await write(origin, router[origin], 'transferRemote', [chains[destination].domain, pad(dev.address), parseEther(amount)]);
    const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
    const { id } = parseMessage((log as any).args.message);
    const delivered = () => client[destination].readContract({ address: coreAddress(destination, 'mailbox'), abi: parseAbi(['function delivered(bytes32) view returns (bool)']), functionName: 'delivered', args: [id] });
    assert.equal(await delivered(), false);
    await until(label, 60, delivered);
  }
  const supply = await read('localqms', router.localqms, 'totalSupply');
  await transfer('localsepolia', 'localqms', '20', '20 tUSD delivered to QMS by the official relayer');
  assert.equal(await read('localqms', router.localqms, 'totalSupply'), supply + parseEther('20'));
  await transfer('localqms', 'localsepolia', '12', '12 tUSD returned to Sepolia by the official relayer');
  assert.equal(await read('localqms', router.localqms, 'totalSupply'), supply + parseEther('8'));

  assert.equal(await read('localsepolia', token, 'balanceOf', [router.localsepolia]), await read('localqms', router.localqms, 'totalSupply'));
  console.log('PASS  minted equals locked\nAll checks passed.');
} finally {
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  await Promise.all(stops.map((s) => s()));
}
