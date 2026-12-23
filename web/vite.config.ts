import { existsSync, readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { chains, coreAddress, dir, readState } from '../attester/src/testnet.ts';
import { early, pages } from './pages.ts';

// The bridge code is the only source for RPCs and addresses (limits are read on chain), so the site cannot disagree
// with it. QUORIDGE_DIR and QUORIDGE_RPC_* also work here, for a site on local forks.
const state = readState();
// The assets the bridge page offers: the two coins. tUSD has routes too, but is not on the page.
const offered = ['ETH', 'QMS'] as const;
const routers = Object.fromEntries(offered.flatMap((id) => {
  const r = state.bridges[id]?.routers;
  return r ? [[id, { sepolia: r.sepolia, qms: r.qmstestnet }]] : [];
}));
// What the transfer passport trusts, all public and on chain. A constant of its own, because Vite writes a
// constant out wherever it is used: only the passport has it.
// - keys: the ML-DSA-44 public keys, by origin chain; the passport checks them against the chain.
// - routes: the PQ module that checks transfers from each chain, and the route its signatures are bound to.
// - routers: the two routers of every asset. A message between anything else is not a transfer of the bridge.
const pqKeysFile = `${dir}/pq-public-keys.json`;
const pqKeys = existsSync(pqKeysFile) ? JSON.parse(readFileSync(pqKeysFile, 'utf8')) : null;
const passport = state.routes.sepolia && state.routes.qmstestnet ? {
  keys: pqKeys ? { sepolia: pqKeys.sepolia, qms: pqKeys.qmstestnet } : null,
  routes: { sepolia: state.routes.sepolia, qms: state.routes.qmstestnet },
  routers: Object.values(state.bridges).flatMap((b) => (b?.routers ? [{ sepolia: b.routers.sepolia, qms: b.routers.qmstestnet }] : [])),
} : null;
const bridge = {
  rpcUrls: { sepolia: chains.sepolia.rpcUrls, qms: chains.qmstestnet.rpcUrls },
  // Missing until the bridge has been deployed from this computer. An asset without routes is not offered.
  contracts: Object.keys(routers).length ? {
    mailbox: { sepolia: coreAddress('sepolia', 'mailbox'), qms: coreAddress('qmstestnet', 'mailbox') },
    routers,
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

// The pages are linked as /docs and /passport, as web/serve.ts and the host serve them. The dev server
// would answer those with the bridge, so it gets the same mapping.
const shortPaths: Plugin = {
  name: 'short-paths',
  configureServer: (server) => {
    server.middlewares.use((req, _res, next) => { req.url = req.url?.replace(/^\/(docs|passport)(?=[?#]|$)/, '/$1.html'); next(); });
  },
};

export default defineConfig({
  resolve: { dedupe: ['viem'] }, // src/transfer.ts shares the message format with attester/
  plugins: [react(), pages, early, contentSecurityPolicy, shortPaths],
  build: { rolldownOptions: { input: ['index.html', 'docs.html', 'passport.html', '404.html'] } },
  define: { __BRIDGE__: JSON.stringify(bridge), __PASSPORT__: JSON.stringify(passport), __EXAMPLE__: JSON.stringify(example) },
  server: { host: '127.0.0.1', port: 4174, strictPort: true },
});
