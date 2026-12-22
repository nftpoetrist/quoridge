// Full rehearsal of the testnet deployment on local forks of Sepolia and QMS Testnet: deploy,
// check, run the official agents, transfer both ways, restart, transfer again. Sends nothing to
// the real networks. Prints the gas the real deployment needs.
// With a checkout of the version that is live now, it deploys and runs that version first and
// then upgrades it with this one. A transfer sent before the upgrade, without a delivery fee,
// must still arrive.
// Also tries the delivery fee: paying too little, not paying, paying later, the fee keeper.
// Usage: node attester/test/testnet-rehearsal.ts [folder with the live version]
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  createPublicClient, createWalletClient, encodeAbiParameters, formatEther, http, keccak256, pad, parseAbi, parseEther, parseEventLogs, toHex,
  type Address, type Hash, type Hex, type PublicClient,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { dispatchAbi, parseMessage } from '../src/message.ts';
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
  QUORIDGE_RPC_SEPOLIA: 'http://127.0.0.1:8747', QUORIDGE_RPC_QMSTESTNET: 'http://127.0.0.1:8748', QUORIDGE_FEE_KEEPER_SECONDS: '10',
};
const abi = parseAbi([
  'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)', 'function delivered(bytes32) view returns (bool)',
  'function hook() view returns (address)', 'function hooks(bytes) view returns (address[])', 'function setHook(address)',
  'function getAddress(address[]) view returns (address)', 'function deploy(address[]) returns (address)',
  'function quoteTransferRemote(uint32, bytes32, uint256) view returns ((address token, uint256 amount)[])',
  'function destinationGas(uint32) view returns (uint256)', 'function quoteGasPayment(uint32, uint256) view returns (uint256)',
  'function payForGas(bytes32, uint32, uint256, address) payable', 'function remoteGasData(uint32) view returns (uint128, uint128)',
]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(label: string, minutes: number, done: () => Promise<boolean>) {
  const begin = Date.now();
  while (!(await done())) {
    if (Date.now() - begin > minutes * 60_000) throw new Error(`Timed out: ${label}`);
    await sleep(2000);
  }
  return Math.round((Date.now() - begin) / 1000);
}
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
  // Transactions of the rehearsal itself, sent straight to a fork
  const send = async (i: number, from: Hex, to: Address, functionName: string, args: readonly unknown[], value = 0n): Promise<Hash> => {
    const wallet = createWalletClient({ account: privateKeyToAccount(from), transport: http(`http://127.0.0.1:${forks[i]!.port}`) });
    const hash = await wallet.writeContract({ chain: null, address: to, abi, functionName, args, value } as any);
    assert.equal((await clients[i]!.waitForTransactionReceipt({ hash })).status, 'success', `${functionName} ${hash}`);
    return hash;
  };
  const messageId = async (i: number, hash: Hash) => {
    const [log] = parseEventLogs({ abi: dispatchAbi, logs: (await clients[i]!.getTransactionReceipt({ hash })).logs });
    return parseMessage(log!.args.message).id;
  };
  let early: Hex | undefined;
  if (previous) {
    await script('testnet-deploy', ['--local'], { HYP_KEY: key }, previous);
    const old = services(previous);
    await script('testnet-transfer', [], {}, previous);
    // A transfer without a fee that the old services have not delivered when the routers start to charge.
    old.kill('SIGTERM');
    await ended(old);
    const { readDeployment: liveVersion, testerKeyFile, chains } = await importSettings();
    const tester = (await import('../src/keys.ts')).readSecretFile(testerKeyFile);
    const router = liveVersion().bridges.find((b) => b.id === 'ETH')!.routers.sepolia;
    const amount = parseEther('0.0003');
    early = await messageId(0, await send(0, tester, router, 'transferRemote', [chains.qmstestnet.domain, pad(privateKeyToAccount(tester).address), amount], amount));
  }
  await script('testnet-deploy', ['--local'], { HYP_KEY: key });
  const { assetIds, chains, coreAddress, indexes, keyFile, names, readDeployment, readState, relayerKeyFile, testerKeyFile } = await importSettings();
  const { readSecretFile } = await import('../src/keys.ts');
  const { CLAIM_AT, GAS_OVERHEAD, priceIsOff, gasPrice } = await import('../src/fees.ts');
  const { bridges, fees } = readDeployment();
  assert.deepEqual(bridges.map((b) => b.id), assetIds);
  assert.ok(fees, 'the delivery fee is not in place');
  if (early) assert.deepEqual(fees.unpaid, [early], 'the transfer sent before the fee is not recorded');
  else assert.deepEqual(fees.unpaid, []);
  // Forks report a gas price of about 1 gwei on both sides, so fees here are higher than on the real networks.
  for (const c of clients) {
    await c.request({ method: 'anvil_setBalance', params: [privateKeyToAccount(readSecretFile(testerKeyFile)).address, toHex(parseEther('10'))] } as any);
  }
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
        const feesFrom = BigInt(readState().fees![names[i]!]!.startBlock!);
        const step = r.to && !tx.input.slice(2) ? 'funding'
          : n >= feesFrom ? 'delivery fee'
          : previous ? 'live version'
          : bridges.filter((b) => BigInt(b.startBlock[names[i]!]) < n).at(-1)?.id ?? 'core, token and PQ module';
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

  const first = services();
  const mailbox = (n: number) => coreAddress(names[n]!, 'mailbox');
  const delivered = (n: number, id: Hex) => clients[n]!.readContract({ address: mailbox(n), abi, functionName: 'delivered', args: [id] });
  if (early) {
    const seconds = await until('the transfer sent before the fee', 10, () => delivered(1, early!));
    console.log(`PASS  a transfer sent before the routers charged arrived without a fee, ${seconds} s after the services started`);
  }
  for (const id of assetIds) await script('testnet-transfer', [id]);

  // Paying one wei too little is refused when sending; the exact quote is accepted.
  const tester = readSecretFile(testerKeyFile);
  const me = privateKeyToAccount(tester).address;
  const eth = bridges.find((b) => b.id === 'ETH')!.routers;
  const amount = parseEther('0.0001');
  const args = [chains.qmstestnet.domain, pad(me), amount] as const;
  const [quote] = await clients[0]!.readContract({ address: eth.sepolia, abi, functionName: 'quoteTransferRemote', args });
  assert.ok(quote!.amount > 0n);
  const simulate = (value: bigint) => clients[0]!.simulateContract({ account: me, address: eth.sepolia, abi, functionName: 'transferRemote', args, value });
  await assert.rejects(simulate(amount + quote!.amount - 1n), 'one wei too little was accepted');
  await simulate(amount + quote!.amount);
  console.log(`PASS  the delivery fee of ${formatEther(quote!.amount)} ETH must be paid in full when sending`);

  // A message that did not pay is not delivered, even when a later one is. Paying afterwards
  // delivers it. To send one, the owner removes the fee from the router for a moment.
  const charging = await clients[0]!.readContract({ address: eth.sepolia, abi, functionName: 'hook' });
  const free = (await clients[0]!.readContract({ address: charging, abi, functionName: 'hooks', args: ['0x'] })).slice(0, -1);
  const factory = coreAddress('sepolia', 'staticAggregationHookFactory');
  const freeHook = await clients[0]!.readContract({ address: factory, abi, functionName: 'getAddress', args: [free] });
  if (!await clients[0]!.getCode({ address: freeHook })) await send(0, key, factory, 'deploy', [free]);
  await send(0, key, eth.sepolia, 'setHook', [freeHook]);
  const unpaid = await messageId(0, await send(0, tester, eth.sepolia, 'transferRemote', args, amount));
  await send(0, key, eth.sepolia, 'setHook', [charging]);
  await script('testnet-transfer', ['ETH', '0.0002', '0']);
  assert.equal(await delivered(1, unpaid), false, 'a message without a fee was delivered');
  console.log('PASS  a message without a fee waits while a later one that paid arrives');
  const gas = await clients[0]!.readContract({ address: eth.sepolia, abi, functionName: 'destinationGas', args: [chains.qmstestnet.domain] }) + GAS_OVERHEAD.qmstestnet;
  const igp = fees.contracts.sepolia.igp;
  const due = await clients[0]!.readContract({ address: igp, abi, functionName: 'quoteGasPayment', args: [chains.qmstestnet.domain, gas] });
  await send(0, tester, igp, 'payForGas', [unpaid, chains.qmstestnet.domain, gas, me], due);
  const late = await until('the message paid for afterwards', 15, () => delivered(1, unpaid));
  console.log(`PASS  paying afterwards delivers it, ${late} s after the payment`);

  // The fee keeper puts a wrong gas price right. The QMS chain stores Sepolia's price.
  const oracle = fees.contracts.qmstestnet.oracle;
  const slot = keccak256(encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [BigInt(chains.sepolia.domain), 1n])); // remoteGasData is the second slot
  const [rate] = await clients[1]!.readContract({ address: oracle, abi, functionName: 'remoteGasData', args: [chains.sepolia.domain] });
  await clients[1]!.request({ method: 'anvil_setStorageAt', params: [oracle, slot, pad(toHex((1n << 128n) | rate))] } as any);
  assert.deepEqual(await clients[1]!.readContract({ address: oracle, abi, functionName: 'remoteGasData', args: [chains.sepolia.domain] }), [rate, 1n]);
  const fixed = await until('the fee keeper fixing the gas price', 3, async () => {
    const [, price] = await clients[1]!.readContract({ address: oracle, abi, functionName: 'remoteGasData', args: [chains.sepolia.domain] });
    return !priceIsOff(price, await gasPrice([env.QUORIDGE_RPC_SEPOLIA]));
  });
  console.log(`PASS  the fee keeper corrected a wrong gas price within ${fixed} s`);

  // Collected fees go to the relayer.
  const relayer = privateKeyToAccount(readSecretFile(relayerKeyFile)).address;
  const collected = CLAIM_AT * 10n;
  const held = await clients[0]!.getBalance({ address: relayer });
  await clients[0]!.request({ method: 'anvil_setBalance', params: [igp, toHex(collected)] } as any);
  await until('fees passed on to the relayer', 3, async () => await clients[0]!.getBalance({ address: igp }) === 0n);
  assert.equal(await clients[0]!.getBalance({ address: relayer }) - held, collected, 'the relayer did not get the fees');
  console.log('PASS  collected fees went to the relayer');

  // Validators must not publish anything about this computer.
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
