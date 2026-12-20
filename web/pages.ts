// The HTML pages share parts/ and show the deployed addresses, filled in when the site is built.
import { readFileSync } from 'node:fs';
import { getAddress } from 'viem';
import type { Plugin } from 'vite';
import { coreAddress, readState } from '../attester/src/testnet.ts';

const part = (name: string) => readFileSync(new URL(`parts/${name}.html`, import.meta.url), 'utf8').trim();

/** Two tables, one per network, or a sentence when the bridge was not deployed from this computer. */
function contracts(): string {
  const { bridges, routes } = readState();
  const eth = bridges.ETH?.routers;
  if (!eth || !routes.sepolia || !routes.qmstestnet) return '<p>This copy of the site was built without a deployment.</p>';
  const networks = [
    { name: 'Sepolia', explorer: 'https://sepolia.etherscan.io', list: [
      ['SepoliaETH vault', eth.sepolia], ['Mailbox', coreAddress('sepolia', 'mailbox')],
      ['QuoridgePqIsm', routes.qmstestnet.ism], // a module checks what comes from the other chain
    ] },
    { name: 'QMS Testnet', explorer: 'https://testnet.qmsscan.io', list: [
      ['qETH token', eth.qmstestnet], ['Mailbox', coreAddress('qmstestnet', 'mailbox')],
      ['QuoridgePqIsm', routes.sepolia.ism],
    ] },
  ] as const;
  return networks.map(({ name, explorer, list }) => `<h3>${name}</h3>
<dl class="facts-list addresses">
${list.map(([label, raw]) => {
    const address = getAddress(raw);
    return `<div><dt>${label}</dt><dd><a href="${explorer}/address/${address}" target="_blank" rel="noopener noreferrer">${address}<span class="visually-hidden"> (opens in a new tab)</span></a><button type="button" class="copy" data-copy="${address}" aria-label="Copy the ${label} address on ${name}"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="2" /><path d="M10.5 3.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1" /></svg></button></dd></div>`;
  }).join('\n')}
</dl>`).join('\n');
}

export const pages: Plugin = {
  name: 'pages',
  transformIndexHtml: {
    order: 'pre',
    handler: (html) => html
      .replace(/<!-- part: (\w+) -->/g, (_, name: string) => part(name))
      .replace('<!-- contracts -->', contracts)
      .replaceAll('ML-DSA-44', '<span class="name-in-text">ML-DSA-44</span>'), // never breaks at its hyphens
  },
};

/** Goes after the main script, which it looks up. Vite would move or bundle it if it were in index.html. */
export const early: Plugin = {
  name: 'early',
  transformIndexHtml: { order: 'post', handler: (html, { path }) => (path === '/index.html' ? html.replace('</head>', '  <script src="/early.js"></script>\n</head>') : html) },
};
