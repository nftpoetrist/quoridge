// Deploys the bridge to Sepolia and QMS Testnet. Reads the deployer key from HYP_KEY.
// Every finished step is recorded in state.json, so a failed run can simply be repeated.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { bytesToHex, createWalletClient, formatEther, hexToBytes, http, parseEther, type Address, type Hex } from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import { artifact, deployPqIsm } from './deploy-pq.ts';
import { pqKeyFromSeed, readSecretFile } from './keys.ts';
import {
  chains, coreAddress, DAILY_LIMIT, dir, GATEWAY_PORT, hyperlaneCli, indexes, keyFile, names, pairs, publicClient,
  readState, registry, relayerKeyFile, root, saveState, testerKeyFile, THRESHOLD, WARP_ID, type ChainName,
} from './testnet.ts';

const key = process.env.HYP_KEY as Hex | undefined;
delete process.env.HYP_KEY; // only the Hyperlane CLI gets it back, explicitly
if (!key) throw new Error('HYP_KEY is not set');
const account = privateKeyToAccount(key, { nonceManager });
const owner = account.address;
const client = { sepolia: publicClient('sepolia'), qmstestnet: publicClient('qmstestnet') };

const state = readState();
if (state.deployer && state.deployer !== owner) throw new Error(`This deployment was started by ${state.deployer}`);
state.deployer = owner;

/** Gas money for the services. Validators announce themselves once; the relayer pays for deliveries. */
const FUNDING: Record<ChainName, { relayer: bigint; validator: bigint; tester: bigint }> = {
  sepolia: { relayer: parseEther('0.1'), validator: parseEther('0.005'), tester: parseEther('0.02') },
  qmstestnet: { relayer: parseEther('1'), validator: parseEther('0.05'), tester: parseEther('0.2') },
};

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

// With --confirm, show what is about to happen and wait for a typed yes.
if (process.argv.includes('--confirm')) {
  const gwei = 10n ** 9n;
  console.log(`\nSigner and owner: ${owner}\nPlan for each chain: Hyperlane core, PQ security module, token route and gas money for the services. Sepolia also gets tUSD.`);
  let enough = true;
  for (const n of names) {
    const price = await client[n].getGasPrice();
    const fees = 65_000_000n * (price > gwei ? price : gwei); // gas measured in the rehearsal; tips were about 1 gwei
    const services = FUNDING[n].relayer + FUNDING[n].tester + FUNDING[n].validator * BigInt(indexes.length);
    console.log(`${chains[n].displayName}: about ${formatEther(fees)} ${chains[n].symbol} in fees (if nothing is deployed yet) + ${formatEther(services)} ${chains[n].symbol} to our own service wallets`);
    // A repeated run has already paid for most of this.
    if (!state.core[n] && before[n] < services + fees + fees / 2n) { enough = false; console.log('  Balance is too low.'); }
  }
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

// 4. Token route. All four checks must pass.
if (!state.routers) {
  const validator = (origin: ChainName, i: number) => privateKeyToAccount(readSecretFile(keyFile('ecdsa', origin, i))).address;
  const security = (origin: ChainName) => `
  interchainSecurityModule:
    type: staticAggregationIsm
    threshold: 4
    modules:
      - type: messageIdMultisigIsm
        threshold: ${THRESHOLD}
        validators: [${indexes.map((i) => `'${validator(origin, i)}'`).join(', ')}]
      - '${state.routes[origin]!.ism}'
      - type: rateLimitedIsm
        maxCapacity: '${DAILY_LIMIT}'
        owner: '${owner}'
      - type: pausableIsm
        owner: '${owner}'
        paused: false`;
  const base = `${registry}/deployments/warp_routes/${WARP_ID}`;
  mkdirSync(`${base}/..`, { recursive: true });
  writeFileSync(`${base}-deploy.yaml`, `sepolia:
  type: collateral
  token: '${state.token}'
  owner: '${owner}'${security('qmstestnet')}
qmstestnet:
  type: synthetic
  name: Quoridge Test USD
  symbol: qtUSD
  decimals: 18
  owner: '${owner}'${security('sepolia')}
`);
  await hyperlane('warp.log', ['warp', 'deploy', '-w', WARP_ID]);
  const entries = readFileSync(`${base}-config.yaml`, 'utf8').split(/^  - /m);
  const router = (n: ChainName): Address => {
    const found = /addressOrDenom: "(0x[0-9a-fA-F]{40})"/.exec(entries.find((e) => e.includes(`chainName: ${n}\n`)) ?? '')?.[1];
    if (!found) throw new Error(`No router for ${n} in the route config`);
    return found as Address;
  };
  state.routers = { sepolia: router('sepolia'), qmstestnet: router('qmstestnet') };
  saveState(state);
}
console.log(`Token routers: sepolia ${state.routers.sepolia}, qmstestnet ${state.routers.qmstestnet}`);

// 5. Gas money. Tops up to the target, so repeating this step does not pay twice.
for (const n of names) {
  const wallet = createWalletClient({ account, transport: http(chains[n].rpcUrls[0]) });
  const targets: [string, bigint][] = [
    [relayerKeyFile, FUNDING[n].relayer], [testerKeyFile, FUNDING[n].tester],
    ...indexes.map((i): [string, bigint] => [keyFile('ecdsa', n, i), FUNDING[n].validator]),
  ];
  for (const [file, target] of targets) {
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
