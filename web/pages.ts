// The HTML pages share parts/ and show the deployed addresses, filled in when the site is built.
import { readFileSync } from 'node:fs';
import { getAddress } from 'viem';
import type { Plugin } from 'vite';
import { coreAddress, readState } from '../attester/src/testnet.ts';
import { isNative, ROUTER, tokenIds, tokens } from './src/qwap.ts';

const part = (name: string) => readFileSync(new URL(`parts/${name}.html`, import.meta.url), 'utf8').trim();

/** True once every router charges the delivery fee. The docs describe it only from then on. */
function feesLive(): boolean {
  const { fees, unpaid } = readState();
  return !!(unpaid && fees?.sepolia?.igp && fees.qmstestnet?.igp);
}

/** Two tables of the bridge, one per network, or a sentence when it was not deployed from this computer. Then what swaps use, folded. */
function contracts(): string {
  const { bridges, routes, fees } = readState();
  const eth = bridges.ETH?.routers, qms = bridges.QMS?.routers;
  if (!eth || !routes.sepolia || !routes.qmstestnet) return '<p>This copy of the site was built without a deployment.</p>';
  // Listed once every router charges the delivery fee.
  const paymaster = (n: 'sepolia' | 'qmstestnet') => (feesLive() ? [['Gas paymaster', fees![n]!.igp!]] as const : []);
  // The routes of the QMS coin, if it was deployed: its vault is on QMS Testnet, its token on Sepolia.
  const coin = (label: string, n: 'sepolia' | 'qmstestnet') => (qms ? [[label, qms[n]]] as const : []);
  const networks = [
    { name: 'Sepolia', explorer: 'https://sepolia.etherscan.io', list: [
      ['SepoliaETH vault', eth.sepolia], ...coin('qQMS token', 'sepolia'), ['Mailbox', coreAddress('sepolia', 'mailbox')],
      ['QuoridgePqIsm', routes.qmstestnet.ism], // a module checks what comes from the other chain
      ...paymaster('sepolia'),
    ] },
    { name: 'QMS Testnet', explorer: 'https://testnet.qmsscan.io', list: [
      ['qETH token', eth.qmstestnet], ...coin('QMS vault', 'qmstestnet'), ['Mailbox', coreAddress('qmstestnet', 'mailbox')],
      ['QuoridgePqIsm', routes.sepolia.ism],
      ...paymaster('qmstestnet'),
    ] },
    { name: 'Qwap on QMS Testnet', explorer: 'https://testnet.qmsscan.io', list: [
      ['Router', ROUTER], ...tokenIds.filter((id) => !isNative(id)).map((id) => [id, tokens[id].address] as const),
    ] },
  ];
  const [onSepolia, onQms, onQwap] = networks.map(({ name, explorer, list }) => `<div class="sheet book"><h3 class="${name === 'Sepolia' ? 'on-sepolia' : 'on-qms'}">${name}</h3>
<dl class="tile addresses">
${list.map(([label, raw]) => {
    const address = getAddress(raw);
    return `<div><dt>${label}</dt><dd><a href="${explorer}/address/${address}" target="_blank" rel="noopener noreferrer">${address}<span class="visually-hidden"> (opens in a new tab)</span></a><button type="button" class="copy" data-copy="${address}" aria-label="Copy the ${label} address on ${name}"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" /><path d="M10.5 3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1" /></svg></button></dd></div>`;
  }).join('\n')}
</dl></div>`);
  return `${onSepolia}
${onQms}
<details class="deeper">
<summary>What swaps use<svg class="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5" /></svg></summary>
${onQwap}
</details>`;
}

export const pages: Plugin = {
  name: 'pages',
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html
      .replace(/<!-- part: (\w+) -->/g, (_, name: string) => part(name))
      .replace('<!-- contracts -->', contracts)
      // <!-- if fees -->...<!-- else -->...<!-- end -->: what is true of the deployment the site is built for
      .replace(/<!-- if fees -->([\s\S]*?)(?:<!-- else -->([\s\S]*?))?<!-- end -->/g, (_, live: string, before = '') => (feesLive() ? live : before))
      // Never breaks at its hyphens. Only in text: not inside a tag, where it would break an attribute such as the description.
      .replace(/ML-DSA-44(?![^<]*>)/g, '<span class="name-in-text">ML-DSA-44</span>'),
  },
};

/**
 * Scripts the first frame waits for, so that a press works as soon as something can be seen. The one of the docs is small.
 * The bridge's early.js decides whether to wait; it goes after the main script, which it looks up. Vite would move or bundle
 * it, and drops `blocking`, if they were in the pages themselves.
 */
export const early: Plugin = {
  name: 'early',
  transformIndexHtml: { order: 'post', handler: (html, { path }) => (path === '/index.html' ? html.replace('</head>', '  <script src="/early.js"></script>\n</head>')
    : path === '/docs.html' ? html.replace('<script type="module" crossorigin', '<script type="module" blocking="render" crossorigin') : html) },
};
