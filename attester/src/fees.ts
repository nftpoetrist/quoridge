// Delivery fees. Whoever sends a transfer pays for its delivery on the other chain, the way
// Hyperlane's own routes work: an Interchain Gas Paymaster (IGP) on the sending chain quotes the
// fee and collects it, and the relayer only delivers messages whose delivery was paid for.
//
// What a fee is: (gas limit of the router + overhead) x gas price of the other chain x exchange rate.
// The overhead covers what the router's own limit leaves out, mostly the two ML-DSA verifications.
// The gas price is kept up to date by a small service with its own key, which can do nothing else.
import { readFileSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, encodeDeployData, encodeFunctionData, getAddress, http, keccak256, parseAbi, parseEventLogs, zeroAddress,
  type Abi, type Address, type Hex, type Log, type PrivateKeyAccount, type PublicClient,
} from 'viem';

/**
 * 1 SepoliaETH = 1 QMS. The IGP divides by 1e10, so 1e10 means one to one. Test coins have no
 * market price, so this is a choice, not a measurement.
 */
export const EXCHANGE_RATE = 10n ** 10n;
/**
 * Gas paid for on top of the router's own limit, by destination chain. Real deliveries used
 * 2.81M-2.85M gas on QMS Testnet and 3.01M-3.21M on Sepolia; this is the largest plus about 10%.
 */
export const GAS_OVERHEAD = { qmstestnet: 3_100_000n, sepolia: 3_500_000n };
/** The stored gas price is the real one plus 10%. It is replaced when the real one rises above it or falls 30% below it. */
export const storedPrice = (current: bigint) => (current * 11n) / 10n + 1n;
export const priceIsOff = (stored: bigint, current: bigint) => stored < current || stored * 10n > current * 13n;
/** Collected fees go to the relayer once this much has piled up, so that a claim never costs more than it moves. */
export const CLAIM_AT = 10n ** 15n; // 0.001 of the chain's coin

export const feeAbi = parseAbi([
  // StorageGasOracle
  'function setRemoteGasData((uint32 remoteDomain, uint128 tokenExchangeRate, uint128 gasPrice))',
  'function remoteGasData(uint32) view returns (uint128 tokenExchangeRate, uint128 gasPrice)',
  'function owner() view returns (address)', 'function transferOwnership(address)',
  // InterchainGasPaymaster
  'function initialize(address owner, address beneficiary)', 'function beneficiary() view returns (address)', 'function claim()',
  'function setTokenGasOracles((address feeToken, uint32 remoteDomain, address gasOracle)[])',
  'function tokenGasOracles(address, uint32) view returns (address)',
  'function setDestinationGasOverhead(uint32, uint256)', 'function destinationGasOverhead(uint32) view returns (uint256)',
  'function quoteGasPayment(uint32, uint256) view returns (uint256)',
  'function payForGas(bytes32 messageId, uint32 destinationDomain, uint256 gasLimit, address refundAddress) payable',
  'event GasPayment(bytes32 indexed messageId, uint32 indexed destinationDomain, uint256 gasAmount, uint256 payment)',
  // Hooks and routers
  'function deploy(address[]) returns (address)', 'function getAddress(address[]) view returns (address)',
  'function hooks(bytes) view returns (address[])', 'function hookType() view returns (uint8)',
  'function hook() view returns (address)', 'function setHook(address)',
  'function destinationGas(uint32) view returns (uint256)',
  'function quoteTransferRemote(uint32, bytes32, uint256) view returns ((address token, uint256 amount)[])',
  // Mailbox
  'event Dispatch(address indexed sender, uint32 indexed destination, bytes32 indexed recipient, bytes message)',
  'function delivered(bytes32) view returns (bool)',
]);
export const RATE_LIMITED = 10; // IPostDispatchHook.HookTypes

// Hyperlane's own build of version 12.4.0, the version of everything else we deployed.
const factories = new URL('../../hyperlane/node_modules/@hyperlane-xyz/core/dist/typechain/factories/', import.meta.url);
function bytecode(path: string): Hex {
  const found = /const _bytecode = "(0x[0-9a-fA-F]+)"/.exec(readFileSync(new URL(path, factories), 'utf8'))?.[1];
  if (!found) throw new Error(`No bytecode in ${path}`);
  return found as Hex;
}
const code = {
  oracle: { abi: [] as Abi, bytecode: bytecode('contracts/hooks/igp/StorageGasOracle__factory.js') },
  igp: { abi: [] as Abi, bytecode: bytecode('contracts/hooks/igp/InterchainGasPaymaster__factory.js') },
  proxy: {
    abi: parseAbi(['constructor(address logic, address admin, bytes data) payable']),
    bytecode: bytecode('@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol/TransparentUpgradeableProxy__factory.js'),
  },
};

/** One chain as seen by the fee setup: where it is, its core contracts and the other chain. */
export interface FeeChain {
  name: string;
  domain: number;
  rpcUrls: string[];
  mailbox: Address;
  merkleTreeHook: Address;
  proxyAdmin: Address;
  aggregationHookFactory: Address;
}
export interface FeeContracts { oracle?: Address; igp?: Address; startBlock?: number }

/**
 * Sends transactions one at a time and waits for each. Public RPCs can answer from a node that is a
 * block behind, so it waits for code and retries estimates. An address instead of a key is only for
 * test chains that sign for anybody.
 */
export function sender(rpcUrl: string, account: PrivateKeyAccount | Address) {
  const from = typeof account === 'string' ? account : account.address;
  const transport = http(rpcUrl, { retryCount: 5, retryDelay: 1000 });
  const client = createPublicClient({ transport, pollingInterval: 1000 });
  const wallet = createWalletClient({ account, transport });
  const pause = () => new Promise((resolve) => setTimeout(resolve, 3000));
  async function hasCode(address: Address) {
    for (let i = 0; i < 20; i++) {
      if (await client.getCode({ address })) return;
      await pause();
    }
    throw new Error(`No contract at ${address}`);
  }
  async function send(request: { to?: Address; data: Hex; value?: bigint }, label: string) {
    if (request.to) await hasCode(request.to);
    let gas: bigint | undefined;
    for (let i = 0; gas === undefined; i++) {
      try {
        gas = await client.estimateGas({ account: from, ...request });
      } catch (error) {
        if (i === 10) throw new Error(`${label}: ${(error as Error).message.split('\n')[0]}`);
        await pause();
      }
    }
    const hash = await wallet.sendTransaction({ chain: null, ...request, gas: (gas * 12n) / 10n });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`${label} failed: ${hash}`);
    return receipt;
  }
  return {
    client,
    send,
    call: (to: Address, functionName: string, args: unknown[], value?: bigint) =>
      send({ to, data: encodeFunctionData({ abi: feeAbi, functionName, args } as any), value }, functionName),
    deploy: async (data: Hex, label: string) => {
      const { contractAddress } = await send({ data }, `deploy ${label}`);
      if (!contractAddress) throw new Error(`deploy ${label}: no address`);
      await hasCode(contractAddress);
      return contractAddress;
    },
  };
}
export type Sender = ReturnType<typeof sender>;
/** Reads a contract. Retried, because a node a block behind answers "no data" for a contract it has not seen yet. */
async function read(client: PublicClient, address: Address, functionName: string, args: unknown[] = []): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      return await client.readContract({ address, abi: feeAbi, functionName, args } as any);
    } catch (error) {
      if (i === 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  }
}

/** The hooks a router should have: the Merkle tree the validators sign, its daily limit if it has one, then the fee. */
export async function wantedHooks(client: PublicClient, chain: FeeChain, router: Address, igp: Address): Promise<Address[]> {
  const current = await read(client, router, 'hook') as Address;
  const limits: Address[] = [];
  if (current !== zeroAddress) {
    for (const h of await read(client, current, 'hooks', ['0x']) as Address[]) {
      if (getAddress(h) === getAddress(igp) || getAddress(h) === getAddress(chain.merkleTreeHook)) continue;
      if (await read(client, h, 'hookType') !== RATE_LIMITED) throw new Error(`Unexpected hook ${h} on ${router}`);
      limits.push(h);
    }
  }
  return [chain.merkleTreeHook, ...limits, igp];
}

/**
 * Installs the fee on one chain: a price oracle, a gas paymaster behind a proxy, and a new hook on
 * each router. Every step looks at the chain first, so running it again only finishes what is missing.
 * Returns the addresses to record; `save` is called after each new contract.
 */
export async function installFees(o: {
  chain: FeeChain; remote: FeeChain & { overhead: bigint }; s: Sender; owner: Address; keeper: Address; relayer: Address;
  routers: Address[]; recorded: FeeContracts; save: (c: FeeContracts) => void; log: (text: string) => void;
}): Promise<Required<FeeContracts>> {
  const { chain, remote, s, owner, keeper, relayer } = o;
  const c = { ...o.recorded };
  c.startBlock ??= Number(await s.client.getBlockNumber());

  if (!c.oracle) {
    c.oracle = await s.deploy(code.oracle.bytecode, 'gas oracle');
    o.save(c);
  }
  const [rate] = await read(s.client, c.oracle, 'remoteGasData', [remote.domain]) as [bigint, bigint];
  if (rate === 0n) {
    const price = storedPrice(await gasPrice(remote.rpcUrls));
    await s.call(c.oracle, 'setRemoteGasData', [{ remoteDomain: remote.domain, tokenExchangeRate: EXCHANGE_RATE, gasPrice: price }]);
  }
  if (getAddress(await read(s.client, c.oracle, 'owner')) !== getAddress(keeper)) await s.call(c.oracle, 'transferOwnership', [keeper]);

  if (!c.igp) {
    const implementation = await s.deploy(code.igp.bytecode, 'gas paymaster');
    // Initialized in the same transaction that creates the proxy, so nobody can do it first.
    const init = encodeFunctionData({ abi: feeAbi, functionName: 'initialize', args: [owner, relayer] });
    c.igp = await s.deploy(encodeDeployData({ ...code.proxy, args: [implementation, chain.proxyAdmin, init] }), 'gas paymaster proxy');
    o.save(c);
  }
  if (getAddress(await read(s.client, c.igp, 'tokenGasOracles', [zeroAddress, remote.domain])) !== getAddress(c.oracle)) {
    await s.call(c.igp, 'setTokenGasOracles', [[{ feeToken: zeroAddress, remoteDomain: remote.domain, gasOracle: c.oracle }]]);
  }
  if (await read(s.client, c.igp, 'destinationGasOverhead', [remote.domain]) !== remote.overhead) {
    await s.call(c.igp, 'setDestinationGasOverhead', [remote.domain, remote.overhead]);
  }

  for (const router of o.routers) {
    const hooks = await wantedHooks(s.client, chain, router, c.igp);
    const hook = await read(s.client, chain.aggregationHookFactory, 'getAddress', [hooks]) as Address;
    // The factory makes the same address for the same list, and reuses it if it exists.
    if (!await s.client.getCode({ address: hook })) await s.call(chain.aggregationHookFactory, 'deploy', [hooks]);
    if (getAddress(await read(s.client, router, 'hook')) !== getAddress(hook)) {
      await s.call(router, 'setHook', [hook]);
      o.log(`${chain.name}: ${router} now charges the delivery fee`);
    }
  }
  return c as Required<FeeContracts>;
}

/**
 * Messages our routers sent before they charged a fee and that have not arrived yet. The relayer
 * delivers these without a payment; everything else must pay. Call it after every router charges.
 */
export async function unpaidMessages(o: {
  origin: FeeChain; destination: FeeChain; routers: Address[]; fromBlock: bigint; maxLogRange: bigint;
}): Promise<Hex[]> {
  // Some public RPCs drop old logs ("pruned history unavailable"), so each range is asked of every RPC in turn.
  const origins = o.origin.rpcUrls.map((url) => createPublicClient({ transport: http(url, { retryCount: 2, retryDelay: 1000 }) }));
  const destination = createPublicClient({ transport: http(o.destination.rpcUrls[0], { retryCount: 5, retryDelay: 1000 }) });
  const senders = new Set(o.routers.map((r) => getAddress(r)));
  const last = await origins[0]!.getBlockNumber();
  const ids: Hex[] = [];
  for (let from = o.fromBlock; from <= last; from += o.maxLogRange) {
    const to = from + o.maxLogRange - 1n < last ? from + o.maxLogRange - 1n : last;
    let logs: Log[] | undefined;
    const errors: string[] = [];
    for (const origin of origins) {
      try {
        logs = await origin.getLogs({ address: o.origin.mailbox, fromBlock: from, toBlock: to });
        break;
      } catch (error) {
        errors.push(((error as { details?: string }).details ?? (error as Error).message).split('\n')[0]!);
      }
    }
    if (!logs) throw new Error(`No RPC gave the logs of ${o.origin.name} blocks ${from}-${to}: ${errors.join('; ')}`);
    for (const e of parseEventLogs({ abi: feeAbi, logs, eventName: 'Dispatch' })) {
      if (senders.has(getAddress(e.args.sender))) ids.push(keccak256(e.args.message)); // a message's id is its hash
    }
  }
  const waiting: Hex[] = [];
  for (const id of ids) if (!await read(destination, o.destination.mailbox, 'delivered', [id])) waiting.push(id);
  return waiting;
}

/** The middle of what several RPCs say, so that one wrong answer cannot move the price. */
export async function gasPrice(rpcUrls: string[]): Promise<bigint> {
  const answers = await Promise.allSettled(rpcUrls.map((url) => createPublicClient({ transport: http(url, { timeout: 10_000 }) }).getGasPrice()));
  const prices = answers.flatMap((a) => (a.status === 'fulfilled' ? [a.value] : [])).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!prices.length) throw new Error('no RPC answered');
  return prices[Math.floor(prices.length / 2)]!;
}

/**
 * The fee keeper: every few minutes, sets the other chain's gas price where it is off, and passes
 * collected fees on to the relayer. It only logs failures; transfers keep working with the old price.
 */
export function startFeeKeeper(o: {
  sides: { chain: FeeChain; remote: FeeChain; contracts: Required<FeeContracts> }[];
  account: PrivateKeyAccount; intervalMs: number; log: (text: string) => void;
}): { stop: () => Promise<void> } {
  let stopped = false;
  let running: Promise<void> = Promise.resolve();
  const senders = o.sides.map((side) => sender(side.chain.rpcUrls[0]!, o.account));
  async function tick() {
    for (const [i, { chain, remote, contracts }] of o.sides.entries()) {
      const s = senders[i]!;
      try {
        const current = await gasPrice(remote.rpcUrls);
        const [, stored] = await read(s.client, contracts.oracle, 'remoteGasData', [remote.domain]) as [bigint, bigint];
        if (priceIsOff(stored, current)) {
          await s.call(contracts.oracle, 'setRemoteGasData', [{ remoteDomain: remote.domain, tokenExchangeRate: EXCHANGE_RATE, gasPrice: storedPrice(current) }]);
          o.log(`fee keeper: ${remote.name} gas price on ${chain.name} ${stored} -> ${storedPrice(current)} wei`);
        }
        const collected = await s.client.getBalance({ address: contracts.igp });
        if (collected >= CLAIM_AT) {
          await s.call(contracts.igp, 'claim', []);
          o.log(`fee keeper: passed ${collected} wei of fees on ${chain.name} to the relayer`);
        }
      } catch (error) {
        o.log(`fee keeper on ${chain.name}: ${(error as Error).message.split('\n')[0]}`);
      }
    }
  }
  const loop = async () => {
    while (!stopped) {
      running = tick();
      await running;
      for (let waited = 0; waited < o.intervalMs && !stopped; waited += 1000) await new Promise((r) => setTimeout(r, 1000));
    }
  };
  void loop();
  return { stop: async () => { stopped = true; await running; } };
}
