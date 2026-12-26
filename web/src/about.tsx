// What the bridge does, why it fits QMS, what it costs and what is missing. Every claim is in
// docs/ARCHITECTURE.md or docs/QMS-NETWORK.md, or was read from the chains on 20 December 2026.
import type { ReactNode } from 'react';
import { Film } from './film.tsx';
import * as scenes from './scenes.ts';

// The transactions of a real transfer, from example.json next to the deployment, see vite.config.ts.
// The burn and the release carry the same Hyperlane message, and their blocks are 41 seconds apart.
// Without the file the page leaves the links out.
declare const __EXAMPLE__: { burned: string; released: string; delivered: string } | null;
const example = __EXAMPLE__ && {
  burned: `https://testnet.qmsscan.io/tx/${__EXAMPLE__.burned}`,
  released: `https://sepolia.etherscan.io/tx/${__EXAMPLE__.released}`,
  delivered: `https://testnet.qmsscan.io/tx/${__EXAMPLE__.delivered}`,
};
// That delivery used 2,845,863 gas. The block gas limit of QMS Testnet is 36,000,000. scenes.ts draws the same share.
const SHARE = 2_845_863 / 36_000_000;

// Leaving QMS, because that is the direction in which QMS finality counts. The bridge waits for
// it, but does not verify the finalization proof itself. Do not claim more than that here.
const STEPS = [
  { where: 'QMS Testnet', title: 'Burn', detail: '0.0004 qETH' },
  { where: 'QMS finality', title: 'Finalize', detail: 'ML-DSA-44 + Ed25519' },
  { where: 'Quoridge', title: 'Sign', detail: 'ML-DSA-44 + ECDSA' },
  { where: 'Sepolia', title: 'Release', detail: '0.0004 SepoliaETH' },
];

const CHECKS = [
  { title: 'ECDSA', detail: '2 of 3 signers' },
  { title: 'ML-DSA-44', detail: '2 of 3 signers' },
  { title: 'Daily limit', detail: '1,000 SepoliaETH or 500 QMS each way' },
  { title: 'Emergency stop', detail: 'Halts deliveries' },
];

const LIMITS = [
  ['One operator runs all twelve signers', 'Independent signers'],
  ['QMS is read through one public RPC', 'A dedicated QMS node and verified finalization proofs'],
  ['The ML-DSA-44 verifier is unaudited research code', 'An independent audit'],
  ['Wallets and the owner key sign with ECDSA only', 'Post-quantum accounts on both chains'],
];

export function About() {
  return (
    <>
      <Section id="path" title="Two kinds of signatures." accent="Both must agree." card={
        <Film scene={scenes.path} title="From QMS Testnet to Sepolia" about="A coin is burned in a QMS block. When the block is final, two groups of signers sign the transfer, one with ECDSA and one with ML-DSA-44, two of three in each. Then the coin is released on Sepolia.">
          {(now) => <>
            <ol className="film-steps">
              {STEPS.map(({ where, title, detail }, i) => (
                <li key={title} className={now === `${i}` ? 'on' : ''}>
                  <span>{where}</span>
                  <strong>{title}</strong>
                  <span>{detail}</span>
                </li>
              ))}
            </ol>
            <p className="film-note">To QMS, SepoliaETH is locked and qETH is minted</p>
            <p className="proof">
              <span>Testnet transfer, 41 seconds</span>
              {example && <span className="links">
                <Explorer href={example.burned} name="QMSScan" about="the burn on QMS Testnet" />
                <Explorer href={example.released} name="Etherscan" about="the release on Sepolia" />
              </span>}
            </p>
          </>}
        </Film>
      }>
        <p>QMS finalizes blocks with a hybrid signature, <Pq /> and Ed25519, which is valid only if both parts verify. Quoridge applies the same principle to a test bridge between QMS Testnet and Sepolia.</p>
        <p>A transfer that leaves QMS first waits for finality. It then needs approval in <Pq /> and in ECDSA, each from at least two of three signers.</p>
      </Section>

      <Section id="checks" title="Four checks." accent="One failure stops the transfer." card={
        <Film scene={scenes.checks} title="On the destination chain" about="A valid transfer passes four gates and is delivered. Three others are each stopped at one gate: one made with all classical keys stolen at ML-DSA-44, one above the daily limit at the limit, and one while deliveries are paused at the emergency stop.">
          {(now) => {
            const passed = Number(now.match(/pass(\d)/)?.[1] ?? 0), stop = now.match(/stop(\d)/)?.[1];
            return <>
              <ul className="film-steps checks">
                {CHECKS.map(({ title, detail }, i) => <li key={title} className={stop === `${i}` ? 'stop' : i < passed ? 'on' : ''}><strong>{title}</strong><span>{detail}</span></li>)}
              </ul>
              <p className="proof"><span>Delivered only when all four pass</span></p>
            </>;
          }}
        </Film>
      }>
        <p>The signatures confirm that a transfer is genuine. The limit and the stop reduce the damage if the signers are ever compromised.</p>
        <p>Smart contracts enforce all four in both directions. Each asset has its own limit, which refills over 24 hours, and its own stop.</p>
      </Section>

      <Section id="cost" title="Post-quantum checks," accent="measured on chain." card={
        <Film scene={scenes.cost} title="One delivery on QMS Testnet" about="The points of a lattice line up as the 2,420 bytes of one ML-DSA-44 signature, next to the 65 bytes of an ECDSA signature. Then they stand for one block, and a delivery fills 8% of it.">
          {(now) => <>
            <p className={`figure ${now}`}><span><strong>2.85M</strong> gas</span> <span>{Math.round(SHARE * 100)}% of the block gas limit of 36M</span></p>
            <dl className="rows">
              <div><dt>Signatures verified</dt><dd>2 ML-DSA-44, 2 ECDSA</dd></div>
              <div><dt>One ML-DSA-44 verification</dt><dd>1.34M gas, simulated</dd></div>
            </dl>
            {example && <p className="proof">
              <span>Delivery transaction</span>
              <Explorer href={example.delivered} name="QMSScan" about="the delivery on QMS Testnet" />
            </p>}
          </>}
        </Film>
      }>
        <p>Each <Pq /> signature is verified by a smart contract, with no special support from the chain. These verifications account for most of the gas of a delivery.</p>
        <p>The QMS white paper lists a precompile for post-quantum signatures among its future directions. Bridges such as this one would benefit directly.</p>
      </Section>

      <Section id="limits" title="Known limits," accent="stated openly." card={
        <Film scene={scenes.limits} title="Open points" about="Four pictures, each with the state today and what it takes: twelve signers tied to one operator, then on their own; one public RPC, then a dedicated node; an unaudited verifier, then an audit of all of it; wallets with one kind of signature, then with two.">
          {(now) => (
            <table className="limits">
              <thead><tr><th scope="col">Today</th><th scope="col">What it takes</th></tr></thead>
              <tbody>{LIMITS.map(([today, next], i) => <tr key={today} className={now.startsWith(`row${i} `) ? now.slice(5) : ''}><td>{today}</td><td>{next}</td></tr>)}</tbody>
            </table>
          )}
        </Film>
      }>
        <p>Quoridge runs on testnets only and secures no real value. A bridge should say plainly what its users have to trust.</p>
        <p>These are the open points today, and what it takes to close each of them.</p>
      </Section>
    </>
  );
}

const Section = ({ id, title, accent, card, children }: { id: string; title: string; accent: string; card: ReactNode; children: ReactNode }) => (
  <section className="about-section" aria-labelledby={`about-${id}`}>
    <div className="about-text">
      <h2 id={`about-${id}`}>{title} <em>{accent}</em></h2>
      {children}
    </div>
    {card}
  </section>
);

const Explorer = ({ href, name, about }: { href: string; name: string; about: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">
    {name}<span className="visually-hidden">: {about} (opens in a new tab)</span>
    <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 8.5l5-5M4.5 3.5h4v4" /></svg>
  </a>
);

/** The name never breaks at its hyphens. */
const Pq = () => <span className="name-in-text">ML-DSA-44</span>;
