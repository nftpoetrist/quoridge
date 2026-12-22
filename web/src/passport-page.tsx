// The passport page: /passport?from=sepolia&tx=0x... checks that transfer for whoever opens the link.
import './background.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Hash } from 'viem';
import { Passport } from './passport.tsx';

const query = new URLSearchParams(location.search);
const from = query.get('from') === 'qms' ? 'qms' : query.get('from') === 'sepolia' ? 'sepolia' : undefined;
const hash = /^0x[0-9a-fA-F]{64}$/.test(query.get('tx') ?? '') ? query.get('tx') as Hash : undefined;
const asked = query.has('from') || query.has('tx');

const page = from && hash ? <Passport from={from} hash={hash} /> : (
  <div className="card passport">
    <div className="status">
      <h1>Transfer passport</h1>
      <p className={`about${asked ? ' error' : ''}`}>
        {asked ? 'This passport link is not complete. Open the transfer from the bridge, or ask for the link again' : 'Open a transfer from the bridge, or a passport link someone shared with you'}
      </p>
    </div>
  </div>
);

createRoot(document.getElementById('app')!).render(<StrictMode>{page}</StrictMode>);
