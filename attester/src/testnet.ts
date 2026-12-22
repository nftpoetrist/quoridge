// Settings and file locations of the Sepolia <-> QMS Testnet deployment.
// The rehearsal runs the same code against local forks through QUORIDGE_DIR and QUORIDGE_RPC_*.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http, type Address, type Hex, type PublicClient } from 'viem';
import { assetIds, type AssetId } from './assets.ts';
import type { Route } from './attestation.ts';
import { GAS_OVERHEAD, type FeeChain, type FeeContracts } from './fees.ts';

export const root = fileURLToPath(new URL('../../', import.meta.url));
/** Keys, generated config and service data. Never committed. */
export const dir = process.env.QUORIDGE_DIR ?? `${root}.local/testnet`;
export const registry = `${dir}/registry`;
export const hyperlaneCli = `${homedir()}/.qms-bridge-tools/node_modules/.bin/hyperlane`;
export const agentBin = process.env.QUORIDGE_AGENTS ?? `${homedir()}/.qms-bridge-tools/agents/target/release`;

export const names = ['sepolia', 'qmstestnet'] as const;
export type ChainName = (typeof names)[number];
export const pairs: [ChainName, ChainName][] = [['sepolia', 'qmstestnet'], ['qmstestnet', 'sepolia']];

const override = (name: string) => process.env[`QUORIDGE_RPC_${name.toUpperCase()}`]?.split(',');
export const chains = {
  sepolia: {
    domain: 11155111, displayName: 'Sepolia', symbol: 'ETH', blockTime: 12,
    // Three providers, so that one lying or broken RPC can neither forge nor stop a transfer.
    rpcUrls: override('sepolia') ?? ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org', 'https://sepolia.gateway.tenderly.co'],
    // About 96 seconds instead of the ~16 minutes of full finality. A deeper reorg could leave
    // minted tokens without collateral; the rate limit caps that. Use 'finalized' for real value.
    finality: 8 as 'finalized' | number,
  },
  qmstestnet: {
    domain: 19480, displayName: 'QMS Testnet', symbol: 'QMS', blockTime: 11,
    rpcUrls: override('qmstestnet') ?? ['https://rpc.testnet.qms.finance'],
    // Final within about 35 seconds. Only one public RPC is known, so this side trusts it.
    finality: 'finalized' as 'finalized' | number,
  },
} satisfies Record<ChainName, object>;

export const SIGNERS = 3;
export const THRESHOLD = 2;
export const GATEWAY_PORT = 8650;
export const warpId = (id: AssetId) => `${id}/sepolia-qmstestnet`;

export const indexes = [...Array(SIGNERS).keys()];
export const keyFile = (kind: 'pq' | 'ecdsa', origin: ChainName, index: number) => `${dir}/keys/${kind}-${origin}-${index}`;
export const relayerKeyFile = `${dir}/keys/relayer`;
/** A throwaway user wallet for test transfers. */
export const testerKeyFile = `${dir}/keys/tester`;
/** The fee keeper: owns the gas price oracles and nothing else. */
export const feeKeyFile = `${dir}/keys/fees`;
/** The ML-DSA-44 public keys, by origin chain. Public: the site publishes them for the transfer passport. */
export const pqPublicKeysFile = `${dir}/pq-public-keys.json`;

export type PqRoute = Route & { ism: Address };
/** The token route of one asset. */
export interface Bridge {
  /** The route was deployed no earlier than these blocks; signers read its messages from here. */
  startBlock: Record<ChainName, number>;
  routers?: Record<ChainName, Address>;
}
export interface State {
  deployer?: Address;
  /** Hyperlane core started no earlier than this block; services index from here. */
  startBlock: Partial<Record<ChainName, number>>;
  core: Partial<Record<ChainName, true>>;
  token?: Address;
  routes: Partial<Record<ChainName, PqRoute>>; // keyed by origin
  bridges: Partial<Record<AssetId, Bridge>>;
  /** Delivery fees, by the chain that collects them. */
  fees?: Partial<Record<ChainName, FeeContracts>>;
  /** Sent before the routers charged a fee and not delivered then. Recorded once every router charges. */
  unpaid?: Hex[];
}

export function readState(): State {
  try {
    const { routers, ...state } = JSON.parse(readFileSync(`${dir}/state.json`, 'utf8')) as State & { routers?: Record<ChainName, Address> };
    // Files from before there were several assets hold only the tUSD routers.
    state.bridges ??= routers ? { tUSD: { routers, startBlock: state.startBlock as Record<ChainName, number> } } : {};
    return state;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { startBlock: {}, core: {}, routes: {}, bridges: {} };
  }
}
export function saveState(state: State): void {
  writeFileSync(`${dir}/state.json.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${dir}/state.json.tmp`, `${dir}/state.json`);
}

/** Like readState, but fails unless everything that at least one working route needs is recorded. */
export function readDeployment() {
  const { token, routes, startBlock, deployer, bridges, fees, unpaid } = readState();
  const deployed = assetIds.flatMap((id) => {
    const bridge = bridges[id];
    return bridge?.routers ? [{ id, routers: bridge.routers, startBlock: bridge.startBlock }] : [];
  });
  if (!token || !deployer || !deployed.length || names.some((n) => !routes[n] || startBlock[n] === undefined)) {
    throw new Error('The deployment is not complete');
  }
  const charged = unpaid !== undefined && names.every((n) => fees?.[n]?.oracle && fees[n].igp);
  return {
    token, deployer, bridges: deployed, missing: assetIds.filter((id) => !deployed.some((b) => b.id === id)),
    routes: routes as Record<ChainName, PqRoute>, startBlock: startBlock as Record<ChainName, number>,
    /** Absent until every router charges the delivery fee. */
    fees: charged ? { contracts: fees as Record<ChainName, Required<FeeContracts>>, unpaid } : undefined,
  };
}

export function publicClient(name: ChainName): PublicClient {
  return createPublicClient({ transport: http(chains[name].rpcUrls[0], { retryCount: 5, retryDelay: 1000 }), pollingInterval: 2000 });
}

export const other = (n: ChainName): ChainName => (n === 'sepolia' ? 'qmstestnet' : 'sepolia');
/** What the fee code needs to know about a chain. */
export const feeChain = (n: ChainName): FeeChain & { overhead: bigint } => ({
  name: n, domain: chains[n].domain, rpcUrls: chains[n].rpcUrls, mailbox: coreAddress(n, 'mailbox'), merkleTreeHook: coreAddress(n, 'merkleTreeHook'),
  proxyAdmin: coreAddress(n, 'proxyAdmin'), aggregationHookFactory: coreAddress(n, 'staticAggregationHookFactory'), overhead: GAS_OVERHEAD[n],
});

export function coreAddress(chain: ChainName, name: string): Address {
  const yaml = readFileSync(`${registry}/chains/${chain}/addresses.yaml`, 'utf8');
  const value = new RegExp(`^${name}: "?(0x[0-9a-fA-F]{40})"?`, 'm').exec(yaml)?.[1];
  if (!value) throw new Error(`${name} not found for ${chain}`);
  return value as Address;
}
