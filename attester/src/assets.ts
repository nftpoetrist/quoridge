// The assets the bridge carries. The local tests and the testnet deployment build their
// token routes from this one list.
import type { Address } from 'viem';

export interface Asset {
  /** The chain where the real asset lives and is locked: 0 is Sepolia, 1 is QMS. */
  home: 0 | 1;
  /** A chain's own coin is locked as it is. Anything else is an ERC-20 and needs its address. */
  native: boolean;
  /** The token minted on the other chain. */
  name: string;
  symbol: string;
  /**
   * Whole tokens per direction. The contract refills it evenly over 24 hours.
   * After a change here, `scripts/testnet.sh limits` sets it on the deployed contracts.
   */
  dailyLimit: bigint;
  /**
   * Also apply the limit when sending. Without it, an amount above the whole limit is locked
   * but can never be delivered. tUSD was deployed before this existed.
   */
  limitOnSend: boolean;
}

export const assets = {
  tUSD: { home: 0, native: false, name: 'Quoridge Test USD', symbol: 'qtUSD', dailyLimit: 10_000n, limitOnSend: false },
  ETH: { home: 0, native: true, name: 'Quoridge Sepolia ETH', symbol: 'qETH', dailyLimit: 1_000n, limitOnSend: true },
  QMS: { home: 1, native: true, name: 'Quoridge QMS', symbol: 'qQMS', dailyLimit: 500n, limitOnSend: true },
} satisfies Record<string, Asset>;

export type AssetId = keyof typeof assets;
export const assetIds = Object.keys(assets) as AssetId[];
export const asset = (id: AssetId): Asset => assets[id];
export function parseAssetId(text: string): AssetId {
  const id = assetIds.find((a) => a.toLowerCase() === text.toLowerCase());
  if (!id) throw new Error(`Unknown asset ${text}. Choose one of: ${assetIds.join(', ')}`);
  return id;
}

/** One chain's part of a route. The checks protect what arrives on this chain. */
export interface RouteSide {
  chain: string;
  /** Validators and PQ module for messages that come from the other chain. */
  validators: Address[];
  pqIsm: Address;
  merkleTreeHook: Address;
}

/** Hyperlane's deployment config for one asset. All four checks must pass. */
export function routeConfig(id: AssetId, sides: readonly [RouteSide, RouteSide], options: {
  owner: Address; threshold: number; limit: bigint; token?: Address | undefined;
}): string {
  const { home, native, name, symbol, limitOnSend } = asset(id);
  const { owner, threshold, limit, token } = options;
  if (!native && !token) throw new Error(`${id} needs a token address`);
  return sides.map((side, i) => {
    const type = i !== home
      ? `  type: synthetic\n  name: ${name}\n  symbol: ${symbol}\n  decimals: 18`
      : native ? '  type: native' : `  type: collateral\n  token: '${token}'`;
    // A router's own hook replaces the Mailbox default, so the Merkle tree that the
    // validators sign has to be listed again.
    const hook = !limitOnSend ? '' : `
  hook:
    type: aggregationHook
    hooks:
      - '${side.merkleTreeHook}'
      - type: rateLimitedHook
        maxCapacity: '${limit}'
        owner: '${owner}'`;
    return `${side.chain}:
${type}
  owner: '${owner}'${hook}
  interchainSecurityModule:
    type: staticAggregationIsm
    threshold: 4
    modules:
      - type: messageIdMultisigIsm
        threshold: ${threshold}
        validators: [${side.validators.map((v) => `'${v}'`).join(', ')}]
      - '${side.pqIsm}'
      - type: rateLimitedIsm
        maxCapacity: '${limit}'
        owner: '${owner}'
      - type: pausableIsm
        owner: '${owner}'
        paused: false
`;
  }).join('');
}

/** Reads the router addresses from the file the Hyperlane CLI writes after a deployment. */
export function parseRouters<Chain extends string>(yaml: string, chains: readonly Chain[]): Record<Chain, Address> {
  const entries = yaml.split(/^  - /m);
  return Object.fromEntries(chains.map((chain) => {
    const found = /addressOrDenom: "(0x[0-9a-fA-F]{40})"/.exec(entries.find((e) => e.includes(`chainName: ${chain}\n`)) ?? '')?.[1];
    if (!found) throw new Error(`No router for ${chain} in the route config`);
    return [chain, found];
  })) as Record<Chain, Address>;
}
