// The two networks and the bridge's addresses, without any wallet code, so that pages that only
// read the chains (the passport) do not load RainbowKit.
import { createPublicClient, defineChain, fallback, http, type Address, type PublicClient } from 'viem';
import { sepolia as viemSepolia } from 'viem/chains';

export type Side = 'sepolia' | 'qms';
/** The assets the bridge page offers. Each one is a network's own coin, locked at home and minted on the other side. */
export type AssetId = 'ETH' | 'QMS';

/** Filled in by vite.config.ts from the bridge's own settings. */
declare const __BRIDGE__: {
  rpcUrls: Record<Side, string[]>;
  /** Routers only for the assets that are deployed. */
  contracts: { mailbox: Record<Side, Address>; routers: Partial<Record<AssetId, Record<Side, Address>>> } | null;
  confirmations: number | 'finalized';
};
// Vite writes the constant out wherever it appears, so it appears once.
const bridge = __BRIDGE__;
/** Null when the site was built without a deployment. A router on the side where its asset is minted is also that token. */
export const { contracts, confirmations, rpcUrls } = bridge;

export const sepolia = defineChain({
  ...viemSepolia,
  nativeCurrency: { name: 'Sepolia Ether', symbol: 'SepoliaETH', decimals: 18 }, // not "ETH", so that nobody takes it for real ETH
  rpcUrls: { default: { http: rpcUrls.sepolia } },
});
export const qms = defineChain({
  id: 19480,
  name: 'QMS Testnet',
  nativeCurrency: { name: 'QMS', symbol: 'QMS', decimals: 18 },
  rpcUrls: { default: { http: rpcUrls.qms } },
  blockExplorers: { default: { name: 'QMSScan', url: 'https://testnet.qmsscan.io' } },
  /** Several reads in one request. At the same address on nearly every network; wagmi then bundles what is read at the same moment. */
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
  testnet: true,
});
export const chainOf = { sepolia, qms };
export const other = (side: Side): Side => (side === 'sepolia' ? 'qms' : 'sepolia');

/** Reads one network through all of our RPCs, the next one taking over when one fails. */
export const readOnly = (side: Side) => createPublicClient({ chain: chainOf[side], transport: fallback(rpcUrls[side].map((url) => http(url))) });

// One client per RPC. An RPC that has pruned old data (publicnode keeps receipts for about two days), or
// is a block behind, answers "nothing" instead of failing, so a fallback would stop there.
const singles: Partial<Record<Side, PublicClient[]>> = {};
const each = (side: Side) => (singles[side] ??= rpcUrls[side].map((url) => createPublicClient({ chain: chainOf[side], transport: http(url, { retryCount: 1 }) })));
/** Asks each RPC in turn for the first answer that is not "nothing". Undefined if every RPC that answered had nothing; an error if none answered. */
export async function fromAny<T>(side: Side, read: (client: PublicClient) => Promise<T | undefined>): Promise<T | undefined> {
  let failure: unknown, answered = false;
  for (const client of each(side)) {
    try {
      const value = await read(client);
      if (value !== undefined) return value;
      answered = true;
    } catch (error) { failure = error; }
  }
  if (answered) return undefined;
  throw failure;
}
/** Turns viem's "not found" error into "nothing", for fromAny. */
export const missing = (kind: new (...args: any[]) => Error) => (error: unknown) => { if (error instanceof kind) return undefined; throw error; };
