// The passport page: /passport?from=sepolia&tx=0x... checks that transfer for whoever opens the link.
import { paintSides } from './background.js';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Hash } from 'viem';
import { other } from './chains.ts';
import { glide } from './glide.ts';
import { Passport } from './passport.tsx';
import './press.ts';
import './visit.ts';

const query = new URLSearchParams(location.search);
const from = query.get('from') === 'qms' ? 'qms' : query.get('from') === 'sepolia' ? 'sepolia' : undefined;
const hash = /^0x[0-9a-fA-F]{64}$/.test(query.get('tx') ?? '') ? query.get('tx') as Hash : undefined;
const asked = query.has('from') || query.has('tx');

// The sending network is on the left, as on the passport.
if (from) paintSides(from, other(from));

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

const app = document.getElementById('app')!;
glide(app);
createRoot(app).render(<StrictMode>{page}</StrictMode>);
