// Full rehearsal of the testnet deployment on local forks of Sepolia and QMS Testnet: deploy,
// check, run the official agents, transfer both ways, restart, transfer again. Sends nothing to
// the real networks. Prints the gas the real deployment needs.
// With a checkout of the version that is live now, it deploys and runs that version first and
// then adds the missing routes with this one, while the old services are still running.
// Usage: node attester/test/testnet-rehearsal.ts [folder with the live version]
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { createPublicClient, formatEther, http, parseAbi, parseEther, toHex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startProxy } from './anvil-proxy.ts';

const root = new URL('../../', import.meta.url).pathname;
const previous = process.argv[2];
const dir = `${root}.local/rehearsal`;
rmSync(dir, { recursive: true, force: true }); // only ever holds rehearsal data
mkdirSync(dir, { recursive: true, mode: 0o700 });

const forks = [
  { name: 'sepolia', symbol: 'ETH', live: 'https://ethereum-sepolia-rpc.publicnode.com', port: 8547, proxy: 8747, rules: 'amsterdam' },
  { name: 'qmstestnet', symbol: 'QMS', live: 'https://rpc.testnet.qms.finance', port: 8548, proxy: 8748, rules: 'osaka' },
];
const env = {
  ...process.env, QUORIDGE_DIR: dir, QUORIDGE_DELIVERY_MINUTES: '3',
  QUORIDGE_RPC_SEPOLIA: 'http://127.0.0.1:8747', QUORIDGE_RPC_QMSTESTNET: 'http://127.0.0.1:8748',
};
const children: ChildProcess[] = [];
const stops: (() => Promise<void>)[] = [];
const script = (name: string, args: string[] = [], extra: Record<string, string> = {}, from = root) => new Promise<void>((resolve, reject) => {
  console.log(`--- ${name} ${args.join(' ')}${from === root ? '' : ' (live version)'}`);
  spawn('node', [`${from}/attester/src/${name}.ts`, ...args], { stdio: 'inherit', env: { ...env, ...extra } })
    .on('error', reject).on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${name} failed`))));
});
function services(from = root): ChildProcess {
  const out = openSync(`${dir}/services.log`, 'a');
  const child = spawn('node', [`${from}/attester/src/testnet-run.ts`], { stdio: ['ignore', out, out], env });
  children.push(child);
  return child;
}
const ended = (c: ChildProcess) => (c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((r) => c.once('exit', r)));

try {
  const key = generatePrivateKey();
  const deployer = privateKeyToAccount(key).address;
  const clients: PublicClient[] = [];
  const start: bigint[] = [];
  for (const f of forks) {
    children.push(spawn(`${homedir()}/.foundry/bin/anvil`, [
      '--fork-url', f.live, '--port', String(f.port), '--hardfork', f.rules, '--enable-tx-gas-limit', '--block-time', '1', '--slots-in-an-epoch', '1', '--silent',
    ], { stdio: ['ignore', 'inherit', 'inherit'] }));
    const client = createPublicClient({ transport: http(`http://127.0.0.1:${f.port}`, { retryCount: 60, retryDelay: 500 }) });
    start.push(await client.getBlockNumber());
    await client.request({ method: 'anvil_setBalance', params: [deployer, toHex(parseEther('100'))] } as any);
    stops.push(await startProxy(`http://127.0.0.1:${f.port}`, f.proxy));
    clients.push(client);
  }

  await script('testnet-keys');
  let old: ChildProcess | undefined;
  if (previous) {
    await script('testnet-deploy', ['--local'], { HYP_KEY: key }, previous);
    old = services(previous);
    await script('testnet-transfer', [], {}, previous);
  }
  await script('testnet-deploy', ['--local'], { HYP_KEY: key });
  const { assetIds, coreAddress, indexes, keyFile, names, readDeployment } = await importSettings();
  const { bridges } = readDeployment();
  assert.deepEqual(bridges.map((b) => b.id), assetIds);
  for (const [i, f] of forks.entries()) {
    const client = clients[i]!;
    const steps = new Map<string, bigint>();
    let biggest = 0n;
    for (let n = start[i]! + 1n, last = await client.getBlockNumber(); n <= last; n++) {
      const block = await client.getBlock({ blockNumber: n, includeTransactions: true });
      for (const tx of block.transactions) {
        if (tx.from.toLowerCase() !== deployer.toLowerCase()) continue;
        const r = await client.getTransactionReceipt({ hash: tx.hash });
        assert.equal(r.status, 'success', tx.hash);
        // Routes are deployed one after the other, so the last one that had started is the one.
        const step = r.to && !tx.input.slice(2) ? 'funding'
          : bridges.filter((b) => (b.id !== 'tUSD' || !previous) && BigInt(b.startBlock[names[i]!]) < n).at(-1)?.id ?? (previous ? 'live version' : 'core, token and PQ module');
        steps.set(step, (steps.get(step) ?? 0n) + r.gasUsed);
        if (r.gasUsed > biggest) biggest = r.gasUsed;
      }
    }
    const price = await createPublicClient({ transport: http(f.live) }).getGasPrice();
    for (const [step, gas] of steps) console.log(`GAS ${f.name}, ${step}: ${gas}, ${formatEther(gas * price)} ${f.symbol} at the live gas price`);
    console.log(`GAS ${f.name}: largest transaction ${biggest}`);
  }
  // A second run must find everything done and send nothing.
  const nonces = () => Promise.all(clients.map((c) => c.getTransactionCount({ address: deployer })));
  const before = await nonces();
  await script('testnet-deploy', ['--local'], { HYP_KEY: key });
  assert.deepEqual(await nonces(), before, 'a repeated deployment must not send transactions');
  await script('testnet-check');

  if (old) {
    // Someone uses the new route before the services know it. The old signers pass that block;
    // after the upgrade the transfer must still arrive.
    const early = script('testnet-transfer', ['ETH']);
    early.catch(() => {}); // awaited below
    await new Promise((resolve) => setTimeout(resolve, 45_000));
    const nextBlock = async () => ((await (await fetch('http://127.0.0.1:8600/health')).json()) as { nextBlock: string }).nextBlock;
    assert.ok(BigInt(await nextBlock()) > BigInt(bridges.find((b) => b.id === 'ETH')!.startBlock.sepolia), 'the old signers are not past the new route');
    old.kill('SIGTERM');
    await ended(old);
    old = services();
    await early;
    console.log('PASS  a transfer sent before the upgrade arrived after it');
  }
  const first = old ?? services();
  for (const id of assetIds) if (id !== 'ETH' || !previous) await script('testnet-transfer', [id]);
  // Validators must not publish anything about this computer.
  const { readSecretFile } = await import('../src/keys.ts');
  for (const [i, n] of names.entries()) {
    const locations = await clients[i]!.readContract({
      address: coreAddress(n, 'validatorAnnounce'),
      abi: parseAbi(['function getAnnouncedStorageLocations(address[]) view returns (string[][])']), functionName: 'getAnnouncedStorageLocations',
      args: [indexes.map((j) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', n, j))).address)],
    });
    assert.deepEqual(locations, indexes.map((j) => [`file://checkpoints/${n}-${j}`]));
  }
  console.log('PASS  announced locations contain no personal data');

  first.kill('SIGTERM');
  await ended(first);
  services();
  await script('testnet-transfer', ['ETH']);
  console.log('PASS  services continue after a restart\nRehearsal complete.');
} finally {
  for (const c of children.reverse()) { c.kill('SIGTERM'); await ended(c); }
  await Promise.all(stops.map((s) => s()));
}

async function importSettings() {
  Object.assign(process.env, env);
  return { ...await import('../src/testnet.ts'), ...await import('../src/assets.ts') };
}
