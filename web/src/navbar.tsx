import { useAccountModal, useConnectModal } from '@rainbow-me/rainbowkit';
import { useLayoutEffect, useRef } from 'react';
import { useAccount } from 'wagmi';
import { Fade } from './fade.tsx';
import { still } from './glide.ts';
import { useMenu } from './menu.ts';

export type Connect = (open: (() => void) | undefined) => void;

export function Navbar({ connect }: { connect: Connect }) {
  const { address, status } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { openAccountModal } = useAccountModal();
  // The address is shorter than "Connect wallet", so what is left of it moves over, instead of jumping there.
  const bar = useRef<HTMLElement>(null), before = useRef<{ width: number; lefts: number[] }>(undefined);
  useLayoutEffect(() => {
    const parts = [...bar.current!.children].slice(1), was = before.current;
    const lefts = parts.map((part) => part.getBoundingClientRect().left);
    before.current = { width: innerWidth, lefts };
    if (!was || was.width !== innerWidth || still()) return;
    parts.forEach((part, i) => { const way = was.lefts[i]! - lefts[i]!; if (Math.abs(way) >= 1) part.animate({ transform: [`translateX(${way}px)`, 'none'] }, { duration: 420, easing: 'cubic-bezier(0.4, 0, 0.1, 1)' }); });
  }, [address]);
  return (
    <header className="navbar" ref={bar}>
      <a className="wordmark" href="/"><img src="/logo.svg" width="35" height="30" alt="" />Quoridge</a>
      <a className="nav-link about-link" href="#about">About</a>
      <a className="nav-link" href="/docs">Docs</a>
      <Faucets />
      {address ? (
        <button type="button" className="connect account" onClick={openAccountModal} aria-label={`Wallet ${address}`}>
          <Fade of={address}>{address.slice(0, 4)}<span>{address.slice(4, 6)}</span>…{address.slice(-4)}</Fade>
        </button>
      ) : (
        // "reconnecting" lasts a moment after a reload, without any wallet window.
        <button type="button" className="connect" disabled={status === 'reconnecting'} onClick={() => connect(openConnectModal)}>
          <Fade of="connect">Connect<span> wallet</span></Fade>
        </button>
      )}
    </header>
  );
}

// For Sepolia we chose the PoW faucet: several others want real ETH in the wallet first. It is
// listed on ethereum.org, and the official QMS faucet is built on the same software.
const FAUCETS = [
  { coin: 'SepoliaETH', network: 'Sepolia', url: 'https://sepolia-faucet.pk910.de' },
  { coin: 'QMS', network: 'QMS Testnet', url: 'https://faucet.testnet.qms.finance' },
];

function Faucets() {
  const { open, toggle, close, button, list } = useMenu();
  return (
    <div className="faucets">
      <button type="button" className="nav-link" ref={button} aria-expanded={open} aria-controls="faucets" onClick={toggle}>
        Faucet<svg className="chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5" /></svg>
      </button>
      <ul id="faucets" ref={list} aria-label="Faucets" hidden={!open}>
        {FAUCETS.map(({ coin, network, url }) => (
          <li key={url}><a href={url} target="_blank" rel="noopener noreferrer" onClick={close}>
            <span className="name"><strong>{coin}</strong> {network}<span className="visually-hidden"> faucet (opens in a new tab)</span></span>
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 8.5l5-5M4.5 3.5h4v4" /></svg>
          </a></li>
        ))}
      </ul>
    </div>
  );
}
