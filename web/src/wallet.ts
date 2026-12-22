// Networks and wallets. Browser wallets announce themselves (EIP-6963) and wagmi picks them up.
// There is no WalletConnect yet: it needs a project ID, its servers in the security policy and
// a check that phone wallets accept QMS Testnet.
import { connectorsForWallets } from '@rainbow-me/rainbowkit';
import { injectedWallet } from '@rainbow-me/rainbowkit/wallets';
import { createConfig, fallback, http } from 'wagmi';
import { qms, rpcUrls, sepolia } from './chains.ts';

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
    [sepolia.id]: fallback(rpcUrls.sepolia.map((url) => http(url))),
    [qms.id]: fallback(rpcUrls.qms.map((url) => http(url))),
  },
});
declare module 'wagmi' {
  interface Register { config: typeof config }
}
