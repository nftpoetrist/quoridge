// Moves a small amount of tUSD from Sepolia to QMS Testnet and part of it back, with the
// throwaway test wallet. Usage: node testnet-transfer.ts [there] [back]
import assert from 'node:assert/strict';
import { createWalletClient, http, pad, parseAbi, parseEther, parseEventLogs, type Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readSecretFile } from './keys.ts';
import { dispatchAbi, parseMessage } from './message.ts';
import { chains, coreAddress, publicClient, readDeployment, testerKeyFile, type ChainName } from './testnet.ts';

const [there = '5', back = '2'] = process.argv.slice(2);
const DELIVERY_MINUTES = Number(process.env.QUORIDGE_DELIVERY_MINUTES ?? 60);
const abi = parseAbi([
  'function claim()', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)',
  'function totalSupply() view returns (uint256)', 'function transferRemote(uint32,bytes32,uint256) payable returns (bytes32)',
  'function delivered(bytes32) view returns (bool)',
]);
const d = readDeployment();
const account = privateKeyToAccount(readSecretFile(testerKeyFile));
const client = { sepolia: publicClient('sepolia'), qmstestnet: publicClient('qmstestnet') };

const read = (chain: ChainName, address: Address, functionName: string, args: unknown[] = []): Promise<any> =>
  client[chain].readContract({ address, abi, functionName, args } as any);
async function write(chain: ChainName, address: Address, functionName: string, args: unknown[] = []) {
  const wallet = createWalletClient({ account, transport: http(chains[chain].rpcUrls[0]) });
  const hash = await wallet.writeContract({ chain: null, address, abi, functionName, args } as any);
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
  const receipt = await write(origin, d.routers[origin], 'transferRemote', [chains[destination].domain, pad(account.address), amount]);
  const begin = Date.now();
  const [log] = parseEventLogs({ abi: dispatchAbi, logs: receipt.logs });
  const { id } = parseMessage(log!.args.message);
  console.log(`${chains[origin].displayName} -> ${chains[destination].displayName}: sent ${receipt.transactionHash}, message ${id}`);
  await until(`delivery of ${id}`, DELIVERY_MINUTES, () => read(destination, coreAddress(destination, 'mailbox'), 'delivered', [id]));
  console.log(`  delivered after ${Math.round((Date.now() - begin) / 1000)} s`);
}
const locked = () => read('sepolia', d.token, 'balanceOf', [d.routers.sepolia]) as Promise<bigint>;
const minted = () => read('qmstestnet', d.routers.qmstestnet, 'totalSupply') as Promise<bigint>;

const out = parseEther(there);
const home = parseEther(back);
if (await read('sepolia', d.token, 'balanceOf', [account.address]) < out) {
  await write('sepolia', d.token, 'claim');
  await until('claimed tokens', 2, async () => await read('sepolia', d.token, 'balanceOf', [account.address]) >= out);
}
await write('sepolia', d.token, 'approve', [d.routers.sepolia, out]);
const before = await read('qmstestnet', d.routers.qmstestnet, 'balanceOf', [account.address]) as bigint;
await transfer('sepolia', 'qmstestnet', out);
await until('minted tokens', 2, async () => await read('qmstestnet', d.routers.qmstestnet, 'balanceOf', [account.address]) === before + out);
if (home > 0n) await transfer('qmstestnet', 'sepolia', home);
await until('minted equals locked', 2, async () => (await locked()) === (await minted()));
console.log(`PASS  round trip complete; minted equals locked: ${await minted()}`);
