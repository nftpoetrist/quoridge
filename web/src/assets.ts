// The assets the bridge page offers, taken from the bridge's own list (attester/src/assets.ts), so that
// the page cannot disagree with the deployment about which side an asset lives on or what its token is called.
// Both are a network's own coin: locked as it is at home, minted as a token of the bridge on the other side.
// All of them have 18 decimals.
import type { Address } from 'viem';
import { assets as bridgeAssets } from '../../attester/src/assets.ts';
import { chainOf, contracts, type AssetId, type Side } from './chains.ts';

/** In the order of the asset list. SepoliaETH comes first: the page opens with it. */
export const offered: AssetId[] = ['ETH', 'QMS'];

const home = (asset: AssetId): Side => (bridgeAssets[asset].home === 0 ? 'sepolia' : 'qms');
/**
 * On its home side the asset is the network's own coin and travels as the value of the transaction,
 * which also carries the fees. On the other side it is the bridge's token, and the router is that token.
 */
export const isCoin = (asset: AssetId, side: Side) => home(asset) === side;
export const symbol = (asset: AssetId, side: Side) => (isCoin(asset, side) ? chainOf[side].nativeCurrency.symbol : bridgeAssets[asset].symbol);
/** The line under the symbol in the asset list. */
export const title = (asset: AssetId, side: Side) => (isCoin(asset, side) ? chainOf[side].name : bridgeAssets[asset].name);
/** A symbol in parts/symbols.html. A bridge token is its coin in the colour of the network it was minted on. */
export const icon = (asset: AssetId, side: Side) => ({ ETH: { sepolia: 'eth', qms: 'qeth' }, QMS: { sepolia: 'qqms', qms: 'qms' } })[asset][side];

/** Undefined when the asset was not deployed. */
export const routerOf = (asset: AssetId, side: Side): Address | undefined => contracts?.routers[asset]?.[side];
/** The assets that can be sent. One that is not deployed stays in the list, disabled. */
export const available = offered.filter((asset) => !!contracts?.routers[asset]);
export const isAsset = (value: unknown): value is AssetId => offered.includes(value as AssetId);
