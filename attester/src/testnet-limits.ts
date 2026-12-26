// Sets the daily limits of assets.ts on the deployed contracts. Reads the owner's key from HYP_KEY.
// Every direction has up to two limits: a hook counts what is sent, a security module on the other
// chain counts what arrives. Only those that differ are changed, so a failed run can simply be repeated.
// Always shows the plan and waits for a typed yes. `--plan` only shows it and needs no key;
// it ends with code 3 when there is nothing to change. `--local` skips the question, on this computer only.
import { createInterface } from 'node:readline/promises';
import { encodeFunctionData, formatEther, formatGwei, getAddress, parseAbi, type Address, type Hex } from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import { asset } from './assets.ts';
import { RATE_LIMITED, sender } from './fees.ts';
import { chains, names, pairs, publicClient, readDeployment, type ChainName } from './testnet.ts';

const abi = parseAbi([
  'function hook() view returns (address)', 'function hooks(bytes) view returns (address[])', 'function hookType() view returns (uint8)',
  'function interchainSecurityModule() view returns (address)', 'function modulesAndThreshold(bytes) view returns (address[], uint8)',
  'function owner() view returns (address)', 'function sender() view returns (address)', 'function recipient() view returns (address)',
  'function DURATION() view returns (uint256)', 'function refillRate() view returns (uint256)', 'function filledLevel() view returns (uint256)',
  'function lastUpdated() view returns (uint256)', 'function setRefillRate(uint256) returns (uint256)',
]);
const DAY = 86_400n;

const key = process.env.HYP_KEY as Hex | undefined;
delete process.env.HYP_KEY;
const planOnly = process.argv.includes('--plan');
const local = process.argv.includes('--local');
const remoteRpc = names.flatMap((n) => chains[n].rpcUrls).find((url) => new URL(url).hostname !== '127.0.0.1');
if (local && remoteRpc) throw new Error(`--local is only for chains on this computer, not for ${remoteRpc}`);
if (!key && !planOnly) throw new Error('HYP_KEY is not set');

const d = readDeployment();
const owner = d.deployer;
const account = key && !planOnly ? privateKeyToAccount(key, { nonceManager }) : undefined;
if (account && account.address !== getAddress(owner)) throw new Error('This key is not the owner of the deployment');
const client = { sepolia: publicClient('sepolia'), qmstestnet: publicClient('qmstestnet') };
const read = (chain: ChainName, address: Address, functionName: string, args: unknown[] = []): Promise<any> =>
  client[chain].readContract({ address, abi, functionName, args } as any);

for (const n of names) {
  const id = await client[n].getChainId();
  if (id !== chains[n].domain) throw new Error(`${n} RPC serves chain ${id}`);
}

interface Limit { chain: ChainName; side: 'sending' | 'receiving'; address: Address; label: string; capacity: bigint; rate: bigint; target: bigint; now: bigint; after: bigint }

/** The limits of one asset in one direction, read from its routers, never from a list of addresses. */
async function limitsOf(bridge: (typeof d.bridges)[number], origin: ChainName, destination: ChainName): Promise<Limit[]> {
  const { limitOnSend, dailyLimit } = asset(bridge.id);
  const capacity = dailyLimit * 10n ** 18n;
  const { [origin]: from, [destination]: to } = bridge.routers;

  const hooks = await read(origin, await read(origin, from, 'hook'), 'hooks', ['0x']) as Address[];
  const types = await Promise.all(hooks.map((h) => read(origin, h, 'hookType')));
  const sending = hooks.filter((_, i) => types[i] === RATE_LIMITED);
  if (sending.length !== (limitOnSend ? 1 : 0)) throw new Error(`${bridge.id}: ${sending.length} limits when sending from ${origin}`);

  const [modules] = await read(destination, await read(destination, to, 'interchainSecurityModule'), 'modulesAndThreshold', ['0x']) as [Address[], number];
  // Only the limit has a DURATION. The others answer with a revert; anything else is a broken RPC and must stop this.
  const limited = await Promise.all(modules.map((m) => read(destination, m, 'DURATION').then(() => true, (error: Error) => {
    if (/reverted|returned no data/.test(error.message)) return false;
    throw error;
  })));
  const receiving = modules.filter((_, i) => limited[i]);
  if (receiving.length !== 1) throw new Error(`${bridge.id}: ${receiving.length} limits when receiving on ${destination}`);

  const describe = async (chain: ChainName, side: Limit['side'], address: Address): Promise<Limit> => {
    const label = `${bridge.id}, ${chains[origin].displayName} -> ${chains[destination].displayName}, ${side}`;
    const [duration, rate, level, updated, controller, router, block] = await Promise.all([
      read(chain, address, 'DURATION'), read(chain, address, 'refillRate'), read(chain, address, 'filledLevel'), read(chain, address, 'lastUpdated'),
      read(chain, address, 'owner'), read(chain, address, side === 'sending' ? 'sender' : 'recipient'), client[chain].getBlock(),
    ]);
    if (duration !== DAY) throw new Error(`${label}: refills over ${duration} seconds, not over a day`);
    if (getAddress(controller) !== getAddress(owner)) throw new Error(`${label}: owned by ${controller}`);
    if (getAddress(router) !== getAddress(side === 'sending' ? from : to)) throw new Error(`${label}: belongs to ${router}`);
    // The new rate also counts for the time since the last transfer, so what is free jumps at once.
    const free = (perSecond: bigint) => {
      const filled = level + (block.timestamp - updated) * perSecond;
      return filled < perSecond * DAY ? filled : perSecond * DAY;
    };
    const target = capacity / DAY; // the contract keeps whole wei per second
    return { chain, side, address, label, capacity, rate, target, now: free(rate), after: free(target) };
  };
  return Promise.all([...sending.map((a) => describe(origin, 'sending', a)), ...receiving.map((a) => describe(destination, 'receiving', a))]);
}

const all = (await Promise.all(d.bridges.flatMap((b) => pairs.map(([o, t]) => limitsOf(b, o, t))))).flat();
const raised = (l: Limit) => l.target > l.rate;
// What is sent must always fit on the other side, or it waits there. So the receiving side is
// raised before the sending side, and lowered after it.
const rank = (l: Limit) => (raised(l) === (l.side === 'receiving') ? 0 : 1);
const changes = all.filter((l) => l.rate !== l.target).sort((a, b) => rank(a) - rank(b));
const amount = (wei: bigint) => formatEther(wei).replace(/(\.\d{0,4})\d*$/, '$1').replace(/\.?0+$/, '');

console.log(`${all.length} limits read, ${all.length - changes.length} are as they should be.`);
if (!changes.length) { console.log('Nothing to change.'); process.exit(planOnly ? 3 : 0); }

const calldata = (l: Limit) => encodeFunctionData({ abi, functionName: 'setRefillRate', args: [l.capacity] });
console.log(`\nOwner: ${owner}\nTo change, in this order, one transaction each: setRefillRate(uint256)`);
const gas: Record<ChainName, bigint> = { sepolia: 0n, qmstestnet: 0n };
for (const [i, l] of changes.entries()) {
  const used = await client[l.chain].estimateGas({ account: owner, to: l.address, data: calldata(l) }); // fails here if the contract would refuse
  gas[l.chain] += used;
  console.log(`  ${i + 1}. ${l.label}\n     ${l.address} on ${chains[l.chain].displayName}, ${used} gas\n     per day ${amount(l.rate * DAY)} -> ${amount(l.target * DAY)}, free right now ${amount(l.now)} -> ${amount(l.after)}`);
}
let enough = true;
for (const n of names) {
  if (!gas[n]) continue;
  const [price, balance] = await Promise.all([client[n].getGasPrice(), client[n].getBalance({ address: owner })]);
  console.log(`${chains[n].displayName}: ${gas[n]} gas, about ${formatEther(gas[n] * price)} ${chains[n].symbol} at ${formatGwei(price)} gwei; the owner has ${amount(balance)}`);
  if (balance < gas[n] * price * 3n) { enough = false; console.log('  The balance is too low.'); } // the price may rise, and the gas limit is 20% higher
}
if (planOnly) process.exit(0);
if (!enough) process.exit(1);
if (!local) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question('\nSend these transactions to the real testnets? Type "yes" to continue: ');
  prompt.close();
  if (answer.trim().toLowerCase() !== 'yes') { console.log('Nothing was sent.'); process.exit(1); }
}

const s = { sepolia: sender(chains.sepolia.rpcUrls[0]!, account!), qmstestnet: sender(chains.qmstestnet.rpcUrls[0]!, account!) };
for (const l of changes) {
  const receipt = await s[l.chain].send({ to: l.address, data: calldata(l) }, l.label);
  // A public RPC can answer from a node that is a block behind.
  for (let i = 0; await read(l.chain, l.address, 'refillRate') !== l.target; i++) {
    if (i === 10) throw new Error(`${l.label}: sent in ${receipt.transactionHash}, but the limit did not change`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  console.log(`Set: ${l.label}, ${amount(l.target * DAY)} per day, ${receipt.gasUsed} gas, ${receipt.transactionHash}`);
}
console.log('The limits are set.');
