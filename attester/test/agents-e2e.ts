// Round trip on the local chains with Hyperlane's own validator and relayer binaries.
// Usage: node attester/test/agents-e2e.ts <directory with the binaries>
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { asset, assetIds, type AssetId } from '../src/assets.ts';
import { createPublicClient, createWalletClient, http, pad, parseAbi, parseEther, parseEventLogs, toHex, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { agentConfig, relayerWhitelist } from '../src/agents.ts';
import { startGateway } from '../src/gateway.ts';
import { readSecretFile } from '../src/keys.ts';
import { dispatchAbi, parseMessage } from '../src/message.ts';
import { startSigner } from '../src/signer.ts';
import { startProxy } from './anvil-proxy.ts';
import { chains, coreAddress, dev, GATEWAY_PORT, keyFile, names, pairs, readDeployment, readRouters, root, SIGNERS, THRESHOLD, type ChainName } from './local.ts';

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
const client = Object.fromEntries(names.map((n) => [n, createPublicClient({ transport: http(chains[n].rpc), pollingInterval: 200 })])) as Record<ChainName, any>;
const wallet = Object.fromEntries(names.map((n) => [n, createWalletClient({ account: dev, transport: http(chains[n].rpc) })])) as Record<ChainName, any>;
async function write(chain: ChainName, address: Address, functionName: string, args: unknown[] = [], value = 0n) {
  const hash = await wallet[chain].writeContract({ chain: null, address, abi, functionName, args, value });
  const receipt = await client[chain].waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', functionName);
  return receipt;
}
const read = (chain: ChainName, address: Address, functionName: string, args: unknown[] = []): Promise<bigint> =>
  client[chain].readContract({ address, abi, functionName, args });
async function rpc(chain: ChainName, method: string, params: unknown[]) {
  await client[chain].request({ method, params });
}

const { routes, token } = readDeployment();
const routers = Object.fromEntries(assetIds.map((id) => [id, readRouters(id)])) as Record<AssetId, Record<ChainName, Address>>;
const indexes = [...Array(SIGNERS).keys()];

writeFileSync(`${dir}/config.json`, JSON.stringify(agentConfig(names.map((n) => ({
  name: n, displayName: n, domain: chains[n].domain, rpcUrls: [proxyUrl(n)], rpcConsensus: 'fallback', finality: 'finalized', symbol: n === 'localqms' ? 'QMS' : 'ETH', blockTime: 1, startBlock: 0,
  mailbox: coreAddress(n, 'mailbox'), merkleTreeHook: coreAddress(n, 'merkleTreeHook'), validatorAnnounce: coreAddress(n, 'validatorAnnounce'),
}))), null, 2));

function proxyUrl(n: ChainName) { return `http://127.0.0.1:${n === 'localsepolia' ? 8745 : 8746}`; }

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

  for (const n of names) stops.push(await startProxy(chains[n].rpc, Number(new URL(proxyUrl(n)).port)));

  const started = await Promise.all(pairs.flatMap(([origin, destination], p) => indexes.map(async (i) => {
    const port = 8600 + p * 10 + i;
    const signer = await startSigner({
      route: routes[origin], rpcUrls: [chains[origin].rpc], finality: 'finalized', seed: readSecretFile(keyFile('pq', origin, i)),
      paths: assetIds.map((id) => ({ originRouter: routers[id][origin], destinationRouter: routers[id][destination], startBlock: 0n })),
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
    HYP_WHITELIST: relayerWhitelist(assetIds.flatMap((id) => pairs.map(([o, d]) => ({ origin: chains[o].domain, sender: routers[id][o], destination: chains[d].domain, recipient: routers[id][d] })))),
    HYP_METRICSPORT: String(metrics++),
  });

  await write('localsepolia', token, 'claim');
  await write('localsepolia', token, 'approve', [routers.tUSD.localsepolia, 2n ** 256n - 1n]);

  // Follows this exact message, so a leftover from an earlier run cannot pass the test.
  async function transfer(id: AssetId, origin: ChainName, destination: ChainName, amount: string) {
    const wei = parseEther(amount);
    const receipt = await write(origin, routers[id][origin], 'transferRemote', [chains[destination].domain, pad(dev.address), wei], asset(id).native && names[asset(id).home] === origin ? wei : 0n);
    const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
    const { id: messageId } = parseMessage((log as any).args.message);
    const delivered = () => client[destination].readContract({ address: coreAddress(destination, 'mailbox'), abi: parseAbi(['function delivered(bytes32) view returns (bool)']), functionName: 'delivered', args: [messageId] });
    assert.equal(await delivered(), false);
    await until(`${amount} ${id} from ${origin} to ${destination}, delivered by the official relayer`, 60, delivered);
  }
  // All assets at the same time, as on the real bridge.
  await Promise.all(assetIds.map(async (id) => {
    const home = names[asset(id).home], remote = names[1 - asset(id).home]!;
    const state = async () => {
      const locked = asset(id).native ? await client[home].getBalance({ address: routers[id][home] }) : await read(home, token, 'balanceOf', [routers[id][home]]);
      return { locked: locked as bigint, minted: await read(remote, routers[id][remote], 'totalSupply') };
    };
    const before = await state();
    await transfer(id, home, remote, '20');
    assert.equal((await state()).minted, before.minted + parseEther('20'));
    await transfer(id, remote, home, '12');
    const after = await state();
    assert.deepEqual(after, { locked: before.locked + parseEther('8'), minted: before.minted + parseEther('8') });
    assert.ok(after.minted <= after.locked);
    console.log(`PASS  ${id}: minted and locked moved together`);
  }));
  console.log('All checks passed.');
} finally {
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  await Promise.all(stops.map((s) => s()));
}
