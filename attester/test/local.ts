// Settings shared by the local deployment and the end-to-end test.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';
import type { Address, Hex } from 'viem';
import { parseRouters, type AssetId } from '../src/assets.ts';
import type { Route } from '../src/attestation.ts';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const deploymentFile = `${root}.local/deployment.json`;
export const keyFile = (kind: 'pq' | 'ecdsa', origin: string, index: number) => `${root}.local/keys/${kind}-${origin}-${index}`;

/** Publicly known Anvil development key. Never use it on a real network. */
export const dev = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', { nonceManager });

export const chains = {
  localsepolia: { domain: 91001, rpc: 'http://127.0.0.1:8545' },
  localqms: { domain: 91002, rpc: 'http://127.0.0.1:8546' },
} as const;
export type ChainName = keyof typeof chains;
export const names = ['localsepolia', 'localqms'] as const;
export const pairs: [ChainName, ChainName][] = [['localsepolia', 'localqms'], ['localqms', 'localsepolia']];

export const SIGNERS = 3;
export const THRESHOLD = 2;
export const GATEWAY_PORT = 8650;

/** 60.48 tokens per day for every asset, so that the tests reach the limit quickly. */
export const LIMIT = 60_480_000_000_000_000_000n;
export const warpFile = (id: AssetId, kind: 'deploy' | 'config') => `${root}hyperlane/registry/deployments/warp_routes/${id}/local-${kind}.yaml`;
export const readRouters = (id: AssetId) => parseRouters(readFileSync(warpFile(id, 'config'), 'utf8'), names);

export interface LocalDeployment {
  token: Address; // tUSD
  routes: Record<ChainName, Route & { ism: Address }>; // keyed by origin
}
export const readDeployment = () => JSON.parse(readFileSync(deploymentFile, 'utf8')) as LocalDeployment;

/** Reads a top-level address from a Hyperlane registry file. */
export function coreAddress(chain: ChainName, name: string): Address {
  const yaml = readFileSync(`${root}hyperlane/registry/chains/${chain}/addresses.yaml`, 'utf8');
  const value = new RegExp(`^${name}: "?(0x[0-9a-fA-F]{40})"?`, 'm').exec(yaml)?.[1];
  if (!value) throw new Error(`${name} not found for ${chain}`);
  return value as Address;
}
export type { Hex };
