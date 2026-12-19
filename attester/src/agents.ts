import type { Address } from 'viem';

/** What Hyperlane's validator and relayer need to know about one chain. */
export interface AgentChain {
  name: string;
  displayName: string;
  domain: number;
  rpcUrls: string[];
  symbol: string;
  blockTime: number;
  startBlock: number;
  mailbox: Address;
  merkleTreeHook: Address;
  validatorAnnounce: Address;
}

export function agentConfig(chains: AgentChain[]): object {
  return {
    chains: Object.fromEntries(
      chains.map((c) => [c.name, {
        name: c.name,
        displayName: c.displayName,
        chainId: c.domain,
        domainId: c.domain,
        protocol: 'ethereum',
        isTestnet: true,
        rpcUrls: c.rpcUrls.map((http) => ({ http })),
        nativeToken: { name: c.symbol, symbol: c.symbol, decimals: 18 },
        // Validators sign, and the relayer acts, only on finalized blocks.
        blocks: { confirmations: 1, estimateBlockTime: c.blockTime, reorgPeriod: 'finalized' },
        // The public QMS RPC rejects log queries over more than 100 blocks.
        index: { from: c.startBlock, chunk: 99, mode: 'block' },
        mailbox: c.mailbox,
        merkleTreeHook: c.merkleTreeHook,
        validatorAnnounce: c.validatorAnnounce,
        // Unused: the bridge charges no relay fee on testnet.
        interchainGasPaymaster: '0x0000000000000000000000000000000000000000',
      }]),
    ),
  };
}

/** Limits the relayer to our own token routers. */
export function relayerWhitelist(routes: { origin: number; sender: Address; destination: number; recipient: Address }[]): string {
  return JSON.stringify(
    routes.map((r) => ({
      originDomain: r.origin, senderAddress: r.sender, destinationDomain: r.destination, recipientAddress: r.recipient,
    })),
  );
}
