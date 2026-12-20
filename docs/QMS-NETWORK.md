# QMS Network: notes

Last checked: 19 December 2026. "Measured" = we queried it ourselves. "Docs" = docs.qms.finance. "Unverified" = from a shared summary.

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
- QMS node images are x86-64 only; 200 GB SSD, 4-8 GB RAM. (docs)

## Mining (QUBO) data: measured
Not in the docs; these are the endpoints the explorer itself uses. They can change without notice. No CORS header was seen, so call them from a server rather than the browser.
- `https://testnet.qmsscan.io/v1/blocks/{n}/qubo`: solution, score, problem hash, beacon root
- `https://testnet.qmsscan.io/v1/blocks/{n}/qubo/instance`: the full problem, gzipped MatrixMarket, ~4.3 MB, 1024x1024

Checks made for block 169254:
- The score was recomputed as `x^T Q x` and matches the explorer exactly.
- `beacon_block_root` equals the `parentBeaconBlockRoot` field of 169255.
- How the problem hash is computed is unknown and was not verified.
- In v1 the problems are generated randomly; customer problems come with v2. Do not say "solved a real-world problem". (docs)

## Unverified (shared summary)
Mainnet target first half of 2027 · DWF Labs $2.5M pre-seed · PQ smart accounts Q1 2027 · Builder Program Cohort II applications close 31 December 2026 (https://qms.finance/builders-program) · X: https://x.com/QMSNetwork
There is said to be no official bridge; a short web search did not find one either, which is not proof.
