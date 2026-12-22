// Moves a small amount of an asset to the other chain and part of it back, with the throwaway
// test wallet. Pays the delivery fee with 10% too much and checks that the rest comes back and
// that the gas paid for covers what the delivery really used.
// Usage: node testnet-transfer.ts [asset] [there] [back]
import assert from 'node:assert/strict';
import { createWalletClient, formatEther, getAddress, http, pad, parseAbi, parseEther, parseEventLogs, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { asset, parseAssetId, type AssetId } from './assets.ts';
import { feeAbi } from './fees.ts';
import { readSecretFile } from './keys.ts';
import { dispatchAbi, parseMessage } from './message.ts';
import { chains, coreAddress, names, publicClient, readDeployment, testerKeyFile, type ChainName } from './testnet.ts';

const AMOUNTS: Record<AssetId, [string, string]> = { tUSD: ['5', '2'], ETH: ['0.001', '0.0004'], QMS: ['0.01', '0.004'] };
const id = parseAssetId(process.argv[2] ?? 'tUSD');
const [there, back] = [process.argv[3] ?? AMOUNTS[id][0], process.argv[4] ?? AMOUNTS[id][1]];
const DELIVERY_MINUTES = Number(process.env.QUORIDGE_DELIVERY_MINUTES ?? 60);
const abi = parseAbi([
  'function claim()', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)', 'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)',
  'function delivered(bytes32) view returns (bool)', 'function processedAt(bytes32) view returns (uint48)',
  'function quoteTransferRemote(uint32, bytes32, uint256) view returns ((address token, uint256 amount)[])',
  'event ProcessId(bytes32 indexed messageId)',
]);
const d = readDeployment();
const routers = d.bridges.find((b) => b.id === id)?.routers;
if (!routers) throw new Error(`${id} is not deployed yet`);
const { native } = asset(id);
const home = names[asset(id).home], remote = names[1 - asset(id).home]!;
const account = privateKeyToAccount(readSecretFile(testerKeyFile));
const client = { sepolia: publicClient('sepolia'), qmstestnet: publicClient('qmstestnet') };

const read = (chain: ChainName, address: Address, functionName: string, args: unknown[] = []): Promise<any> =>
  client[chain].readContract({ address, abi, functionName, args } as any);
async function write(chain: ChainName, address: Address, functionName: string, args: unknown[] = [], value = 0n) {
  const wallet = createWalletClient({ account, transport: http(chains[chain].rpcUrls[0]) });
  const hash = await wallet.writeContract({ chain: null, address, abi, functionName, args, value } as any);
  const receipt = await client[chain].waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, 'success', `${functionName} ${hash}`);
  return receipt;
}
/** Waits for a state a load-balanced RPC may show a little late. */
async function until(label: string, minutes: number, done: () => Promise<boolean>): Promise<void> {
  const begin = Date.now();
  while (!(await done())) {
    if (Date.now() - begin > minutes * 60_000) throw new Error(`Timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
async function transfer(origin: ChainName, destination: ChainName, amount: bigint) {
  const args = [chains[destination].domain, pad(account.address), amount];
  const [quote] = await read(origin, routers![origin], 'quoteTransferRemote', args) as { token: Address; amount: bigint }[];
  assert.equal(quote!.token, zeroAddress, 'the fee is paid in the chain\'s own coin');
  const fee = quote!.amount;
  const sent = native && origin === home ? amount : 0n;
  const receipt = await write(origin, routers![origin], 'transferRemote', args, sent + fee + fee / 10n);
  const begin = Date.now();
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
  const { id } = parseMessage(log!.args.message);
  console.log(`${chains[origin].displayName} -> ${chains[destination].displayName}: sent ${receipt.transactionHash}, message ${id}`);
  const igp = d.fees?.contracts[origin].igp;
  const payment = parseEventLogs({ abi: feeAbi, logs: receipt.logs, eventName: 'GasPayment' }).find((l) => igp && getAddress(l.address) === getAddress(igp));
  if (igp) {
    assert.ok(payment, 'no delivery fee was paid');
    assert.equal(payment.args.payment, fee, 'paid something else than the quote');
    // The only transaction of this wallet in its block, so the balance shows exactly what it cost.
    const [before, after] = await Promise.all([receipt.blockNumber - 1n, receipt.blockNumber].map((blockNumber) => client[origin].getBalance({ address: account.address, blockNumber })));
    assert.equal(before! - after!, sent + fee + receipt.gasUsed * receipt.effectiveGasPrice, 'the extra 10% did not come back');
    console.log(`  delivery fee ${formatEther(fee)} ${chains[origin].symbol} for ${payment.args.gasAmount} gas, the extra 10% came back`);
  } else assert.equal(fee, 0n, 'a fee without a gas paymaster we know');
  const mailbox = coreAddress(destination, 'mailbox');
  await until(`delivery of ${id}`, DELIVERY_MINUTES, () => read(destination, mailbox, 'delivered', [id]));
  console.log(`  delivered after ${Math.round((Date.now() - begin) / 1000)} s`);
  if (payment) {
    // A node a block behind can still answer 0 here, and have no logs for that block yet.
    let processed: { transactionHash: Hex | null } | undefined;
    await until(`the delivery transaction of ${id}`, 2, async () => {
      const block = BigInt(await read(destination, mailbox, 'processedAt', [id]));
      if (block === 0n) return false;
      [processed] = await client[destination].getContractEvents({ address: mailbox, abi, eventName: 'ProcessId', args: { messageId: id }, fromBlock: block, toBlock: block });
      return !!processed?.transactionHash;
    });
    const { gasUsed } = await client[destination].getTransactionReceipt({ hash: processed!.transactionHash! });
    assert.ok(payment.args.gasAmount >= gasUsed, `paid for ${payment.args.gasAmount} gas, the delivery used ${gasUsed}`);
    console.log(`  the delivery used ${gasUsed} gas of the ${payment.args.gasAmount} paid for`);
  }
}
const coins = (chain: ChainName) => client[chain].getBalance({ address: account.address });
const locked = (): Promise<bigint> => (native
  ? client[home].getBalance({ address: routers[home] })
  : read(home, d.token, 'balanceOf', [routers[home]]));
const minted = (): Promise<bigint> => read(remote, routers[remote], 'totalSupply');

const out = parseEther(there);
const returned = parseEther(back);
if (native) {
  if (await coins(home) <= out) throw new Error(`The test wallet ${account.address} has too little ${chains[home].symbol}`);
} else {
  if (await read(home, d.token, 'balanceOf', [account.address]) < out) {
    await write(home, d.token, 'claim');
    await until('claimed tokens', 2, async () => await read(home, d.token, 'balanceOf', [account.address]) >= out);
  }
  await write(home, d.token, 'approve', [routers[home], out]);
}
const before = await read(remote, routers[remote], 'balanceOf', [account.address]) as bigint;
await transfer(home, remote, out);
await until('minted tokens', 2, async () => await read(remote, routers[remote], 'balanceOf', [account.address]) === before + out);
if (returned > 0n) {
  const held = native ? await coins(home) : 0n;
  await transfer(remote, home, returned);
  if (native) await until('released coins', 2, async () => await coins(home) === held + returned);
}
// Coins that someone sends straight to the vault stay there, so it may hold more.
await until('every minted token is backed', 2, async () => (await minted()) <= (await locked()));
console.log(`PASS  ${id} round trip complete: ${formatEther(await minted())} minted, ${formatEther(await locked())} locked`);
