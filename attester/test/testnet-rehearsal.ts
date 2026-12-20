// Full rehearsal of the testnet deployment on local forks of Sepolia and QMS Testnet: deploy,
// check, run the official agents, transfer both ways, restart, transfer again. Sends nothing to
// the real networks. Prints the gas the real deployment needs.
// Usage: node attester/test/testnet-rehearsal.ts <deployer address whose real balance to use>
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { createPublicClient, formatEther, http, isAddress, parseAbi, toHex, type PublicClient } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { startProxy } from './anvil-proxy.ts';

const funder = process.argv[2];
if (!funder || !isAddress(funder)) throw new Error('Usage: node attester/test/testnet-rehearsal.ts <deployer address>');
const root = new URL('../../', import.meta.url).pathname;
const dir = `${root}.local/rehearsal`;
rmSync(dir, { recursive: true, force: true }); // only ever holds rehearsal data
mkdirSync(dir, { recursive: true, mode: 0o700 });

const forks = [
  { name: 'sepolia', symbol: 'ETH', live: 'https://ethereum-sepolia-rpc.publicnode.com', port: 8547, proxy: 8747 },
  { name: 'qmstestnet', symbol: 'QMS', live: 'https://rpc.testnet.qms.finance', port: 8548, proxy: 8748 },
];
const env = {
  ...process.env, QUORIDGE_DIR: dir, QUORIDGE_DELIVERY_MINUTES: '3',
  QUORIDGE_RPC_SEPOLIA: 'http://127.0.0.1:8747', QUORIDGE_RPC_QMSTESTNET: 'http://127.0.0.1:8748',
};
const children: ChildProcess[] = [];
const stops: (() => Promise<void>)[] = [];
const script = (name: string, extra: Record<string, string> = {}) => new Promise<void>((resolve, reject) => {
  console.log(`--- ${name}`);
  spawn('node', [`${root}attester/src/${name}.ts`], { stdio: 'inherit', env: { ...env, ...extra } })
    .on('error', reject).on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${name} failed`))));
});
function services(): ChildProcess {
  const out = openSync(`${dir}/services.log`, 'a');
  const child = spawn('node', [`${root}attester/src/testnet-run.ts`], { stdio: ['ignore', out, out], env });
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
    const live = createPublicClient({ transport: http(f.live) });
    children.push(spawn(`${homedir()}/.foundry/bin/anvil`, [
      '--fork-url', f.live, '--port', String(f.port), '--hardfork', 'osaka', '--enable-tx-gas-limit', '--block-time', '1', '--slots-in-an-epoch', '1', '--silent',
    ], { stdio: ['ignore', 'inherit', 'inherit'] }));
    const client = createPublicClient({ transport: http(`http://127.0.0.1:${f.port}`, { retryCount: 60, retryDelay: 500 }) });
    start.push(await client.getBlockNumber());
    await client.request({ method: 'anvil_setBalance', params: [deployer, toHex(await live.getBalance({ address: funder }))] } as any);
    stops.push(await startProxy(`http://127.0.0.1:${f.port}`, f.proxy));
    clients.push(client);
  }

  await script('testnet-keys');
  await script('testnet-deploy', { HYP_KEY: key });
  for (const [i, f] of forks.entries()) {
    const client = clients[i]!;
    let gas = 0n, cost = 0n, biggest = 0n, count = 0;
    for (let n = start[i]! + 1n, last = await client.getBlockNumber(); n <= last; n++) {
      const block = await client.getBlock({ blockNumber: n, includeTransactions: true });
      for (const tx of block.transactions) {
        if (tx.from.toLowerCase() !== deployer.toLowerCase()) continue;
        const r = await client.getTransactionReceipt({ hash: tx.hash });
        assert.equal(r.status, 'success', tx.hash);
        gas += r.gasUsed; cost += r.gasUsed * r.effectiveGasPrice; count++;
        if (r.gasUsed > biggest) biggest = r.gasUsed;
      }
    }
    console.log(`GAS ${f.name}: ${count} transactions, ${gas} gas, largest ${biggest}, fees ${formatEther(cost)} ${f.symbol} on the fork`);
  }
  // A second run must find everything done and send nothing.
  const nonces = () => Promise.all(clients.map((c) => c.getTransactionCount({ address: deployer })));
  const before = await nonces();
  await script('testnet-deploy', { HYP_KEY: key });
  assert.deepEqual(await nonces(), before, 'a repeated deployment must not send transactions');
  await script('testnet-check');

  const first = services();
  await script('testnet-transfer');
  // Validators must not publish anything about this computer.
  const { coreAddress, indexes, keyFile, names } = await importSettings();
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
  await script('testnet-transfer');
  console.log('PASS  services continue after a restart\nRehearsal complete.');
} finally {
  for (const c of children.reverse()) { c.kill('SIGTERM'); await ended(c); }
  await Promise.all(stops.map((s) => s()));
}

async function importSettings() {
  Object.assign(process.env, env);
  return import('../src/testnet.ts');
}
