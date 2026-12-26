import '@rainbow-me/rainbowkit/styles.css';
import './background.js';
import { darkTheme, RainbowKitProvider, type Theme } from '@rainbow-me/rainbowkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useConnectors, WagmiProvider } from 'wagmi';
import { About } from './about.tsx';
import { fromDocs } from './arrival.ts';
import { Navbar } from './navbar.tsx';
import { Panel } from './panel.tsx';
import './press.ts';
import './visit.ts';
import { Followers } from './status.tsx';
import { SwapFollowers } from './swap-status.tsx';
import { config } from './wallet.ts';

// The wallet windows use the colors and shapes of the bridge card. RainbowKit drops any value
// with a slash, so transparent colors need the old rgba() form.
const base = darkTheme({ accentColor: '#7a5cff', accentColorForeground: '#fff', borderRadius: 'large', overlayBlur: 'small' });
const theme: Theme = {
  ...base,
  colors: {
    ...base.colors,
    modalBackground: '#15112a',
    modalBorder: 'rgba(255, 255, 255, 0.08)',
    modalText: '#f4f3fb',
    modalTextSecondary: '#a5a2c2',
    modalTextDim: '#a5a2c2',
    modalBackdrop: 'rgba(4, 2, 12, 0.6)',
    menuItemBackground: 'rgba(255, 255, 255, 0.07)',
    profileForeground: '#1e1938',
    profileAction: '#2a2447',
    profileActionHover: '#342c58',
    closeButton: '#a5a2c2',
    closeButtonBackground: 'rgba(255, 255, 255, 0.08)',
  },
  fonts: { body: '"Instrument Sans", system-ui, sans-serif' },
  shadows: { ...base.shadows, dialog: '0 24px 64px rgba(4, 2, 12, 0.55)' },
};

function App() {
  // RainbowKit would open an empty window when there is no wallet, so the card says it instead.
  const connectors = useConnectors();
  const [missing, setMissing] = useState(false);
  const connect = (open: (() => void) | undefined) => {
    setMissing(!connectors.length);
    if (connectors.length) open?.();
  };
  return (
    <>
      <Navbar connect={connect} />
      <Followers />
      <SwapFollowers />
      <main><Panel connect={connect} noWallet={missing && !connectors.length} /></main>
      {/* Below the bridge and its grid, see index.html. */}
      {createPortal(<About />, document.getElementById('about')!)}
    </>
  );
}

// At once and not in a later task, so that the first frame already shows the bridge.
const app = document.getElementById('app')!;
flushSync(() => createRoot(app).render(
  <StrictMode>
    <WagmiProvider config={config}>
      <QueryClientProvider client={new QueryClient()}>
        <RainbowKitProvider theme={theme} modalSize="compact" locale="en-US" appInfo={{ appName: 'Quoridge' }}>
          <App />
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  </StrictMode>,
));

// The background and the bridge fade in as one picture, or the middle line would shine through the card.
// Only opacity and position change, so the browser can run it on its own.
if (!fromDocs && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const timing = { duration: 600, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' };
  document.querySelector('.stage')!.animate({ opacity: [0, 1] }, timing);
  app.animate({ transform: ['translateY(10px)', 'none'] }, timing);
}
