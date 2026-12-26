# QMS Network: notes

Last checked: 20 December 2026. "Measured" = we queried it ourselves. "Docs" = docs.qms.finance. "Unverified" = from a shared summary.

## Connection
| | |
|---|---|
| Chain ID | 19480 (`0x4c18`), measured |
| RPC | https://rpc.testnet.qms.finance · wss://rpc.testnet.qms.finance |
| Explorer | https://testnet.qmsscan.io (Blockscout) |
| Faucet | https://faucet.testnet.qms.finance (10 QMS per request, 4 requests per 24 hours: unverified) |
| Status | https://status.testnet.qms.finance |
| Docs | https://docs.qms.finance · LLM version: https://docs.qms.finance/llms-full.txt |
| Node | https://github.com/qmsfinance/qms-testnet |

## Technical facts
- EVM compatible (Reth fork), Osaka hard fork. Solidity target `prague` or `osaka`. (docs)
- Target block time 10 s (docs); explorer average 11.3 s (measured).
- `finalized` is 2-3 blocks, 23-35 s behind the latest block (6 samples, measured). `safe` = `finalized`. If finality stops, blocks are still produced and the tag stays where it is. (docs)
- Finality signatures are hybrid: ML-DSA-44 + Ed25519. The finalizer set is permissioned and run by QMS Network or affiliated organizations. (docs)
- Accounts still use classical Ethereum signatures; there are no PQ accounts. (docs)
- No blob transactions. `PREVRANDAO` is always 0 and cannot be used for randomness. (docs)
- Block gas limit 36M. Multicall3 and the CREATE2 deployer are installed. (measured)
- No responding precompile was seen at addresses `0x12`-`0x15`. (measured)
- The testnet can be reset at any time. (docs)

## Limits (measured)
- `eth_getLogs` on the public RPC covers at most 100 blocks.
- `eth_getProof` was rejected even for the `finalized` block.
- No `debug`/`trace`. (docs)
- QMS node images are x86-64 only, but run on an Apple Silicon Mac with Docker Desktop (Rosetta); 200 GB SSD, 4-8 GB RAM. (docs)

## Mining (QUBO) data: measured
Not in the docs; these are the endpoints the explorer itself uses. They can change without notice. No CORS header was seen, so call them from a server rather than the browser.
- `https://testnet.qmsscan.io/v1/blocks/{n}/qubo`: solution, score, problem hash, beacon root
- `https://testnet.qmsscan.io/v1/blocks/{n}/qubo/instance`: the full problem, gzipped MatrixMarket, ~4.3 MB, 1024x1024

Checks made for block 169254:
- The score was recomputed as `x^T Q x` and matches the explorer exactly.
- `beacon_block_root` equals the `parentBeaconBlockRoot` field of 169255.
- How the problem hash is computed is unknown and was not verified.
- In v1 the problems are generated randomly; customer problems come with v2. Do not say "solved a real-world problem". (docs)

## Roadmap and programs (QMS's own pages)
- Finality: hybrid ML-DSA-44 + Ed25519, both must verify; about 20 s on average under normal conditions.
- Post-quantum smart accounts are in design and now come before the useful-work marketplace. A signature verification precompile is planned.
- Accounts that do not upgrade may be frozen one day. Condition: post-quantum infrastructure is already live across wallets, bridges and exchanges.
- Mainnet target: Q1 or Q2 2027, not fixed.
- The public RPC is run by dRPC; a dRPC account gives higher limits. Anyone can run a non-mining node.
- Builder Program Cohort 2 is open: https://qms.finance/builders-program
- Source: https://qms.finance/news/testnet-2-post-quantum-security-and-the-road-to-mainnet

## Exchange on QMS Testnet
Seen in the explorer on 20 December 2026: many pool tokens named "Qwap LP" (`QWAP-LP`), the most used one with about 123,000 holders, and Wrapped QMS (`WQMS`) with about 26,000. The QMS docs do not mention Qwap; their news page recommends it. Its contracts and pools were checked on 25 December 2026, see `SWAP.md`. Who runs it is still not known.

## Unverified (shared summary)
PQ smart accounts Q1 2027 · Builder Program Cohort 2 closes 31 December 2026 (no date on the page) · X: https://x.com/QMSNetwork
There is said to be no official bridge; a short web search did not find one either, which is not proof.
