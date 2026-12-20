// Networks and wallets. Browser wallets announce themselves (EIP-6963) and wagmi picks them up.
// There is no WalletConnect yet: it needs a project ID, its servers in the security policy and
// a check that phone wallets accept QMS Testnet.
import { connectorsForWallets } from '@rainbow-me/rainbowkit';
import { injectedWallet } from '@rainbow-me/rainbowkit/wallets';
import { defineChain, type Address } from 'viem';
import { createConfig, fallback, http } from 'wagmi';
import { sepolia as viemSepolia } from 'wagmi/chains';

/** Filled in by vite.config.ts from the bridge's own settings. */
declare const __BRIDGE__: {
  rpcUrls: Record<Side, string[]>;
  contracts: Record<Side, { router: Address; mailbox: Address }> | null;
  confirmations: number | 'finalized';
};
export type Side = 'sepolia' | 'qms';
/** Null when the site was built without a deployment. The router on QMS is also the qETH token. */
export const { contracts, confirmations } = __BRIDGE__;

export const sepolia = defineChain({
  ...viemSepolia,
  nativeCurrency: { name: 'Sepolia Ether', symbol: 'SepoliaETH', decimals: 18 }, // not "ETH", so that nobody takes it for real ETH
  rpcUrls: { default: { http: __BRIDGE__.rpcUrls.sepolia } },
});
export const qms = defineChain({
  id: 19480,
  name: 'QMS Testnet',
  nativeCurrency: { name: 'QMS', symbol: 'QMS', decimals: 18 },
  rpcUrls: { default: { http: __BRIDGE__.rpcUrls.qms } },
  blockExplorers: { default: { name: 'QMSScan', url: 'https://testnet.qmsscan.io' } },
  testnet: true,
});

// Wallets answer this request at once. Older ones only set window.ethereum; they are offered as
// "Browser Wallet", but only when nothing announced itself, because it would be the same wallet twice.
let announced = false;
const onAnnounce = () => { announced = true; };
addEventListener('eip6963:announceProvider', onAnnounce);
dispatchEvent(new Event('eip6963:requestProvider'));
removeEventListener('eip6963:announceProvider', onAnnounce);
const legacyWallet = () => ({ ...injectedWallet(), hidden: () => announced || !('ethereum' in window) });

export const config = createConfig({
  chains: [sepolia, qms],
  connectors: connectorsForWallets(
    [{ groupName: 'Installed', wallets: [legacyWallet] }],
    { appName: 'Quoridge', projectId: '' }, // used by WalletConnect only
  ),
  transports: {
    [sepolia.id]: fallback(__BRIDGE__.rpcUrls.sepolia.map((url) => http(url))),
    [qms.id]: fallback(__BRIDGE__.rpcUrls.qms.map((url) => http(url))),
  },
});
declare module 'wagmi' {
  interface Register { config: typeof config }
}
