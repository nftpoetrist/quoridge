// A fake browser wallet for the tests. It has no keys: transactions go to window.fakeSend, if there is one.

/** Runs in the page before the site does. It behaves like a wallet extension. */
export function installWallet({ chain, known, kind, A }: { chain: string; known: string[]; kind: string; A: string }) {
  // The wallet's own memory survives a reload, like a real extension.
  const saved = JSON.parse(sessionStorage.getItem('fake') ?? 'null');
  const state = saved ?? { chain, known, accounts: [A], allowed: false, calls: [] as unknown[] };
  const save = () => sessionStorage.setItem('fake', JSON.stringify(state));
  const listeners: Record<string, Set<(value: unknown) => void>> = {};
  const emit = (name: string, value: unknown) => listeners[name]?.forEach((listener) => listener(value));
  const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
  const wallet = { state, emit, save, reject: {} as Record<string, number> };
  const provider = {
    on(name: string, listener: (value: unknown) => void) { (listeners[name] ??= new Set()).add(listener); },
    removeListener(name: string, listener: (value: unknown) => void) { listeners[name]?.delete(listener); },
    async request({ method, params }: { method: string; params?: any[] }) {
      state.calls.push({ method, params });
      save();
      // A person needs a moment. RainbowKit never offers "Retry" when the answer comes within 0 ms.
      if (/request|switch|add|send/i.test(method)) await new Promise((resolve) => setTimeout(resolve, 150));
      const code = wallet.reject[method];
      if (code) throw fail(code, 'refused');
      const connect = () => { state.allowed = true; save(); return state.accounts; };
      switch (method) {
        case 'eth_chainId': return state.chain;
        case 'eth_accounts': return state.allowed ? state.accounts : [];
        case 'eth_requestAccounts': return connect();
        case 'wallet_requestPermissions': connect(); return [{ parentCapability: 'eth_accounts', caveats: [{ type: 'restrictReturnedAccounts', value: state.accounts }] }];
        case 'wallet_revokePermissions': state.allowed = false; save(); return null;
        case 'wallet_addEthereumChain': state.known.push(params![0].chainId); // adding also switches
        case 'wallet_switchEthereumChain':
          if (!state.known.includes(params![0].chainId)) throw fail(4902, 'Unrecognized chain');
          state.chain = params![0].chainId; save(); emit('chainChanged', state.chain); return null;
        case 'eth_sendTransaction': return (window as any).fakeSend(params![0], state.chain);
        case 'wallet_watchAsset': state.asset = params; save(); return true;
        default: throw fail(4200, `Unsupported: ${method}`);
      }
    },
  };
  Object.assign(window, { fake: wallet });
  if (kind === 'none') return;
  if (kind === 'legacy') { Object.assign(window, { ethereum: provider }); return; }
  const icon = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>';
  const names = kind === 'two' ? ['Fake One', 'Fake Two'] : ['Fake One'];
  const announce = () => names.forEach((name, i) => dispatchEvent(new CustomEvent('eip6963:announceProvider', {
    detail: Object.freeze({ info: { uuid: `uuid-${i}`, name, icon, rdns: `test.fake${i}` }, provider }),
  })));
  addEventListener('eip6963:requestProvider', announce);
  announce();
}
