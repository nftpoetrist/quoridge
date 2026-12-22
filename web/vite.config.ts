import { existsSync, readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { chains, coreAddress, dir, readState } from '../attester/src/testnet.ts';
import { early, pages } from './pages.ts';

// The bridge code is the only source for RPCs and addresses (limits are read on chain), so the site cannot disagree
// with it. QUORIDGE_DIR and QUORIDGE_RPC_* also work here, for a site on local forks.
const routers = readState().bridges.ETH?.routers;
// The ML-DSA-44 public keys, by origin chain. Public; the passport checks them against the chain.
// A constant of their own, because Vite writes a constant out wherever it is used: only the passport has them.
const pqKeysFile = `${dir}/pq-public-keys.json`;
const pqKeys = existsSync(pqKeysFile) ? JSON.parse(readFileSync(pqKeysFile, 'utf8')) : null;
const pqPublicKeys = pqKeys ? { sepolia: pqKeys.sepolia, qms: pqKeys.qmstestnet } : null;
const bridge = {
  rpcUrls: { sepolia: chains.sepolia.rpcUrls, qms: chains.qmstestnet.rpcUrls },
  // Missing until the bridge has been deployed from this computer.
  contracts: routers ? {
    sepolia: { router: routers.sepolia, mailbox: coreAddress('sepolia', 'mailbox') },
    qms: { router: routers.qmstestnet, mailbox: coreAddress('qmstestnet', 'mailbox') },
  } : null,
  /** Blocks the signers wait for on Sepolia. QMS has its own finality. */
  confirmations: chains.sepolia.finality,
};

// A real transfer for the About section: three transaction hashes. Optional and not committed.
const exampleFile = `${dir}/example.json`;
const example = existsSync(exampleFile) ? JSON.parse(readFileSync(exampleFile, 'utf8')) : null;

// Only our own files run, and the page can talk to nothing but the RPCs. Wallet extensions are
// not affected. 'unsafe-inline' is for styles only: RainbowKit writes its theme into the page.
const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src ${[...bridge.rpcUrls.sepolia, ...bridge.rpcUrls.qms].map((url) => new URL(url).origin).join(' ')}`,
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');
const contentSecurityPolicy: Plugin = {
  name: 'content-security-policy',
  apply: 'build', // the dev server needs inline scripts
  transformIndexHtml: () => [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }],
};

export default defineConfig({
  resolve: { dedupe: ['viem'] }, // src/transfer.ts shares the message format with attester/
  plugins: [react(), pages, early, contentSecurityPolicy],
  build: { rolldownOptions: { input: ['index.html', 'docs.html', 'passport.html', '404.html'] } },
  define: { __BRIDGE__: JSON.stringify(bridge), __PQ_KEYS__: JSON.stringify(pqPublicKeys), __EXAMPLE__: JSON.stringify(example) },
  server: { host: '127.0.0.1', port: 4174, strictPort: true },
});
