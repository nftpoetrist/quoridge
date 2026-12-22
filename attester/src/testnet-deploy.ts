// Deploys the bridge to Sepolia and QMS Testnet. Reads the deployer key from HYP_KEY.
// Every finished step is recorded in state.json, so a failed run can simply be repeated.
// Always shows the plan and waits for a typed yes. Only --local skips that, and it refuses to run
// unless every RPC is on this computer.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { bytesToHex, createWalletClient, formatEther, hexToBytes, http, parseEther, type Hex } from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import { asset, assetIds, parseRouters, routeConfig, type RouteSide } from './assets.ts';
import { artifact, deployPqIsm } from './deploy-pq.ts';
import { installFees, sender, unpaidMessages } from './fees.ts';
import { pqKeyFromSeed, readSecretFile } from './keys.ts';
import {
  chains, coreAddress, dir, feeChain, feeKeyFile, GATEWAY_PORT, hyperlaneCli, indexes, keyFile, names, other, pairs, pqPublicKeysFile, publicClient,
  readState, registry, relayerKeyFile, root, saveState, testerKeyFile, THRESHOLD, warpId, type ChainName,
} from './testnet.ts';

const key = process.env.HYP_KEY as Hex | undefined;
delete process.env.HYP_KEY; // only the Hyperlane CLI gets it back, explicitly
if (!key) throw new Error('HYP_KEY is not set');
const account = privateKeyToAccount(key, { nonceManager });
const owner = account.address;
const local = process.argv.includes('--local');
const remoteRpc = names.flatMap((n) => chains[n].rpcUrls).find((url) => new URL(url).hostname !== '127.0.0.1');
if (local && remoteRpc) throw new Error(`--local is only for chains on this computer, not for ${remoteRpc}`);
const client = { sepolia: publicClient('sepolia'), qmstestnet: publicClient('qmstestnet') };

const state = readState();
if (state.deployer && state.deployer !== owner) throw new Error(`This deployment was started by ${state.deployer}`);
state.deployer = owner;

/**
 * Gas money for the services. Validators announce themselves once; the relayer pays for deliveries
 * and gets the delivery fees back; the fee keeper pays for price updates and fee claims, measured
 * on a Sepolia fork at 35,559 and 36,997 gas, so 0.0005 SepoliaETH covers about 13 of them at 1 gwei
 * and millions at the few thousand wei Sepolia has lately cost. If the keeper runs dry, transfers still
 * go through: the relayer checks the gas paid for, not the price, and the keeper only logs the failure.
 */
const FUNDING: Record<ChainName, { relayer: bigint; validator: bigint; tester: bigint; fees: bigint }> = {
  sepolia: { relayer: parseEther('0.1'), validator: parseEther('0.005'), tester: parseEther('0.02'), fees: parseEther('0.0005') },
  qmstestnet: { relayer: parseEther('1'), validator: parseEther('0.05'), tester: parseEther('0.2'), fees: parseEther('0.05') },
};
/** The wallets to pay on one chain, as key file and target balance. */
function fundingTargets(n: ChainName): [string, bigint][] {
  return [
    [relayerKeyFile, FUNDING[n].relayer], [testerKeyFile, FUNDING[n].tester], [feeKeyFile, FUNDING[n].fees],
    ...indexes.map((i): [string, bigint] => [keyFile('ecdsa', n, i), FUNDING[n].validator]),
  ];
}

function hyperlane(log: string, args: string[]): Promise<void> {
  const fd = openSync(`${dir}/${log}`, 'a');
  return new Promise((resolve, reject) => {
    const child = spawn(hyperlaneCli, [...args, '-r', registry, '-y'], { stdio: ['ignore', fd, fd], env: { ...process.env, HYP_KEY: key } });
    closeSync(fd);
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`hyperlane ${args[0]} ${args[1]} failed, see ${log}`))));
  });
}

const before = {} as Record<ChainName, bigint>;
for (const n of names) {
  const id = await client[n].getChainId();
  if (id !== chains[n].domain) throw new Error(`${n} RPC serves chain ${id}`);
  before[n] = await client[n].getBalance({ address: owner });
  console.log(`${chains[n].displayName}: ${formatEther(before[n])} ${chains[n].symbol}`);
}

/** Gas of each step, rounded up from the rehearsal. Sepolia charges far more for new contracts (EIP-8037). The delivery fee measured 39.5M and 6.0M. */
const GAS: Record<ChainName, { core: bigint; token: bigint; pq: bigint; route: bigint; fees: bigint }> = {
  sepolia: { core: 200_000_000n, token: 10_000_000n, pq: 180_000_000n, route: 80_000_000n, fees: 45_000_000n },
  qmstestnet: { core: 30_000_000n, token: 0n, pq: 25_000_000n, route: 12_000_000n, fees: 7_000_000n },
};
/** The delivery fee is in place once every router charges it and the messages sent before are known. */
const feesDone = () => state.unpaid !== undefined;

// Show what is about to happen and wait for a typed yes.
if (!local) {
  const missing = assetIds.filter((id) => !state.bridges[id]?.routers);
  console.log(`\nSigner and owner: ${owner}`);
  console.log(`Records and keys: ${dir}`);
  let enough = true;
  let steps = 0;
  for (const n of names) {
    const plan: [string, bigint][] = [];
    if (!state.core[n]) plan.push(['Hyperlane core', GAS[n].core]);
    if (n === 'sepolia' && !state.token) plan.push(['tUSD test token', GAS[n].token]);
    if (!state.routes[pairs.find(([, destination]) => destination === n)![0]]) plan.push(['PQ security module', GAS[n].pq]);
    for (const id of missing) {
      const { home, symbol, dailyLimit } = asset(id);
      plan.push([names[home] === n ? `${id} vault, at most ${dailyLimit} ${id} per day and direction` : `${symbol} token for ${id}`, GAS[n].route]);
    }
    if (!feesDone()) plan.push([`delivery fee: gas price oracle, gas paymaster, fee hook on ${assetIds.length} routers`, GAS[n].fees]);
    let services = 0n;
    for (const [file, target] of fundingTargets(n)) {
      const balance = await client[n].getBalance({ address: privateKeyToAccount(readSecretFile(file)).address });
      if (balance < target / 2n) services += target - balance;
    }
    const gas = plan.reduce((sum, [, g]) => sum + g, 0n);
    const fees = gas * await client[n].getGasPrice();
    steps += plan.length + (services ? 1 : 0);
    console.log(`\n${chains[n].displayName}, through ${new URL(chains[n].rpcUrls[0]!).host}`);
    for (const [what, g] of plan) console.log(`  deploy ${what} (~${g / 1_000_000n}M gas)`);
    if (!plan.length) console.log('  nothing to deploy');
    console.log(`  fees: about ${formatEther(fees)} ${chains[n].symbol} at the current gas price`);
    console.log(`  to our own service wallets: ${formatEther(services)} ${chains[n].symbol}`);
    if (before[n] < services + fees * 2n) { enough = false; console.log('  The balance is too low.'); } // the price may double meanwhile
  }
  if (!steps) { console.log('\nEverything is already deployed.'); process.exit(0); }
  if (!enough) process.exit(1);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('\nSend these transactions to the real testnets? Type "yes" to continue: ');
  prompt.close();
  if (answer.trim().toLowerCase() !== 'yes') { console.log('Nothing was sent.'); process.exit(1); }
}

// 1. Hyperlane core. The default security module is paused, so it rejects every message:
// a contract that forgets to choose its own module fails closed.
mkdirSync(registry, { recursive: true });
for (const n of names) {
  mkdirSync(`${registry}/chains/${n}`, { recursive: true });
  const yaml = readFileSync(`${root}hyperlane/registry/chains/${n}/metadata.yaml`, 'utf8');
  const urls = chains[n].rpcUrls.map((u) => `  - http: ${u}\n`).join('');
  writeFileSync(`${registry}/chains/${n}/metadata.yaml`, yaml.replace(/^rpcUrls:\n(?:  .*\n)+/m, `rpcUrls:\n${urls}`));
}
writeFileSync(`${dir}/core.yaml`, `owner: '${owner}'
defaultIsm:
  type: pausableIsm
  owner: '${owner}'
  paused: true
defaultHook:
  type: merkleTreeHook
requiredHook:
  type: protocolFee
  maxProtocolFee: '1000000000000000000'
  protocolFee: '0'
  beneficiary: '${owner}'
  owner: '${owner}'
`);
for (const n of names) state.startBlock[n] ??= Number(await client[n].getBlockNumber());
saveState(state);
const results = await Promise.allSettled(names.filter((n) => !state.core[n]).map(async (n) => {
  await hyperlane(`core-${n}.log`, ['core', 'deploy', '--chain', n, '-o', `${dir}/core.yaml`]);
  state.core[n] = true;
  saveState(state);
}));
for (const r of results) if (r.status === 'rejected') throw r.reason;
console.log(`Hyperlane core: ${names.map((n) => `${n} ${coreAddress(n, 'mailbox')}`).join(', ')}`);

// 2. Test token
if (!state.token) {
  const wallet = createWalletClient({ account, transport: http(chains.sepolia.rpcUrls[0]) });
  const hash = await wallet.deployContract({ chain: null, ...artifact('TestUSD') });
  const receipt = await client.sepolia.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`TestUSD deployment failed: ${hash}`);
  state.token = receipt.contractAddress;
  saveState(state);
}
console.log(`tUSD: ${state.token}`);

// 3. Post-quantum modules, one per direction, on the destination chain
for (const [origin, destination] of pairs) {
  if (!state.routes[origin]) {
    const route = {
      deploymentId: bytesToHex(randomBytes(32)),
      originDomain: chains[origin].domain,
      originMailbox: coreAddress(origin, 'mailbox'),
      destinationDomain: chains[destination].domain,
    };
    const { ism } = await deployPqIsm({
      rpcUrl: chains[destination].rpcUrls[0]!, account, route, threshold: THRESHOLD, owner,
      publicKeys: indexes.map((i) => pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin, i)))).publicKey),
      gatewayUrl: `http://127.0.0.1:${GATEWAY_PORT}/`,
    });
    state.routes[origin] = { ...route, ism };
    saveState(state);
  }
  console.log(`PQ security module on ${destination}: ${state.routes[origin].ism}`);
}
// The site publishes the public keys for the transfer passport, which trusts each one only when it
// matches the key in the module above. Derived from the seeds, so writing it again changes nothing.
const pqPublicKey = (origin: ChainName, i: number) => bytesToHex(pqKeyFromSeed(hexToBytes(readSecretFile(keyFile('pq', origin, i)))).publicKey);
writeFileSync(pqPublicKeysFile, `${JSON.stringify(Object.fromEntries(names.map((n) => [n, indexes.map((i) => pqPublicKey(n, i))])), null, 1)}\n`);

// 4. Token routes, one per asset
const side = (chain: ChainName, origin: ChainName): RouteSide => ({
  chain, pqIsm: state.routes[origin]!.ism, merkleTreeHook: coreAddress(chain, 'merkleTreeHook'),
  validators: indexes.map((i) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin, i))).address),
});
for (const id of assetIds) {
  if (!state.bridges[id]?.routers) {
    // Recorded first: signers must not miss a transfer that is sent right after the deployment.
    const [a, b] = await Promise.all(names.map(async (n) => Number(await client[n].getBlockNumber())));
    const bridge = state.bridges[id] ??= { startBlock: { sepolia: a!, qmstestnet: b! } };
    saveState(state);
    const base = `${registry}/deployments/warp_routes/${warpId(id)}`;
    mkdirSync(dirname(base), { recursive: true });
    writeFileSync(`${base}-deploy.yaml`, routeConfig(id, [side('sepolia', 'qmstestnet'), side('qmstestnet', 'sepolia')], {
      owner, threshold: THRESHOLD, limit: asset(id).dailyLimit * 10n ** 18n, token: asset(id).native ? undefined : state.token,
    }));
    await hyperlane(`warp-${id}.log`, ['warp', 'deploy', '-w', warpId(id)]);
    bridge.routers = parseRouters(readFileSync(`${base}-config.yaml`, 'utf8'), names);
    saveState(state);
  }
  const { sepolia, qmstestnet } = state.bridges[id]!.routers!;
  console.log(`${id} routers: sepolia ${sepolia}, qmstestnet ${qmstestnet}`);
}

// 5. Delivery fees. The routers charge from the moment their hook changes. Messages sent before
// that are recorded, so that the relayer still delivers them without a payment.
if (!feesDone()) {
  const keeper = privateKeyToAccount(readSecretFile(feeKeyFile)).address;
  const relayer = privateKeyToAccount(readSecretFile(relayerKeyFile)).address;
  state.fees ??= {};
  for (const n of names) {
    const routers = assetIds.map((id) => state.bridges[id]!.routers![n]);
    const done = await installFees({
      chain: feeChain(n), remote: feeChain(other(n)), s: sender(chains[n].rpcUrls[0]!, account), owner, keeper, relayer, routers,
      recorded: state.fees[n] ?? {}, save: (c) => { state.fees![n] = c; saveState(state); }, log: console.log,
    });
    state.fees[n] = done;
    saveState(state);
    console.log(`Delivery fee on ${n}: oracle ${done.oracle}, gas paymaster ${done.igp}`);
  }
  const unpaid: Hex[] = [];
  for (const [origin, destination] of pairs) {
    unpaid.push(...await unpaidMessages({
      origin: feeChain(origin), destination: feeChain(destination), routers: assetIds.map((id) => state.bridges[id]!.routers![origin]),
      fromBlock: BigInt(state.startBlock[origin]!), maxLogRange: 99n,
    }));
  }
  state.unpaid = unpaid;
  saveState(state);
  console.log(`Sent before the fee and not delivered yet: ${unpaid.length} (delivered without a payment)`);
}

// 6. Gas money. Tops up to the target, so repeating this step does not pay twice.
for (const n of names) {
  const wallet = createWalletClient({ account, transport: http(chains[n].rpcUrls[0]) });
  for (const [file, target] of fundingTargets(n)) {
    const to = privateKeyToAccount(readSecretFile(file)).address;
    const balance = await client[n].getBalance({ address: to });
    if (balance >= target / 2n) continue;
    const hash = await wallet.sendTransaction({ chain: null, to, value: target - balance });
    const receipt = await client[n].waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`Funding failed: ${hash}`);
  }
}

for (const n of names) {
  const now = await client[n].getBalance({ address: owner });
  console.log(`${chains[n].displayName}: spent ${formatEther(before[n] - now)} ${chains[n].symbol}, ${formatEther(now)} left`);
}
console.log('Deployment complete.');
