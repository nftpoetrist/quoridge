# Quoridge: architecture

Status (26 December 2026): Stages 0 to 3 are done; Stage 4, the site, is in progress. The bridge runs on the real testnets with the official Hyperlane validator and relayer and has completed real round trips with tUSD, ETH and QMS. The site sends SepoliaETH and, since 22 December 2026, QMS in both directions, follows each transfer and, once it arrives, checks its signatures again in the browser (the Transfer Passport). The page can also swap on QMS Testnet, tested on forks but not yet with a real wallet (see [SWAP.md](SWAP.md)). The security panel is not built.

## Goal
A test bridge between Sepolia and QMS Testnet with hybrid (classical + post-quantum) signatures that shows the proof of every transfer. Testnet only; it carries no real assets.

## Flow
```
Sepolia                         Off chain                           QMS Testnet
asset is locked     ──> 3 validators (ECDSA, 2/3)  ──┐
                     ──> 3 PQ signers (ML-DSA, 2/3) ──┴─> relayer ──> 4 checks ──> qToken is minted
lock is released <── 4 checks <── relayer <── same setup <────────── qToken is burned
```
Validators and PQ signers sign QMS messages once they are `finalized`, and Sepolia messages once they are 8 blocks deep (testnet setting; use `finalized` for real value). On Sepolia, 2 of 3 independent RPCs must agree.

## The 4 checks on the destination chain (all must pass)
| Check | Component | Source |
|---|---|---|
| 2/3 classical signatures | Multisig ISM | Hyperlane, ready-made |
| 2/3 post-quantum signatures | Offchain Lookup ISM + ML-DSA-44 verifier | Our contract, `QuoridgePqIsm` |
| Daily limit, one per asset | Rate Limit ISM | Hyperlane, ready-made |
| Emergency stop, one per asset | Pausable ISM | Hyperlane, ready-made |

Replay protection is in the Hyperlane Mailbox.
The PQ signature is bound to: protocol tag, deployment ID, origin chain, origin Mailbox, destination chain, message ID. The deployment ID is random for every PQ module. If a testnet is reset, old signatures stop passing only once the module on the other chain is deployed again too.
PQ keys are derived from a 32-byte seed and compared byte for byte with the copy on chain. This check is mandatory (`contracts/lib/evm-ml-dsa-verifier/docs/SAFETY.md`, section 3).

## Token model
Lock and mint: a transfer uses no liquidity pool and no swap. (The site can also swap on QMS Testnet, through Qwap and apart from the bridge: see [SWAP.md](SWAP.md).) The real asset is locked on its own chain and the same amount is minted on the other one. Going back burns the minted token and releases the original.

| Asset | Locked on | Minted on the other chain | Daily limit per direction |
|---|---|---|---|
| tUSD (our test token) | Sepolia | `qtUSD` on QMS | 10,000 |
| ETH (Sepolia's own coin, "SepoliaETH" on the site) | Sepolia | `qETH`, "Quoridge Sepolia ETH", on QMS | 1,000 |
| QMS (QMS Testnet's own coin) | QMS | `qQMS`, "Quoridge QMS", on Sepolia | 500 |

The limit refills continuously over 24 hours. Starting from a full limit, up to about twice the amount can pass within one day.

**What the limit does and does not do:** it caps how much one asset can move per direction, whoever signed it. It protects a vault only while it is lower than what the vault holds. ETH had a limit of 5 at first; it was raised to 1,000 on 26 December 2026 because ordinary use kept filling it, while the vault held about 9.5. Since then, whoever can get a false message signed (two stolen keys of each kind, or false data from the one QMS RPC) could take the whole ETH vault in one message, where 5 used to be the most at a time. What remains is the emergency stop, which the owner has to use by hand. In return, one person with a few SepoliaETH can no longer use the limit up for everybody.

**Changing a limit:** `scripts/testnet.sh limits` compares the contracts with `assets.ts`, shows the plan and calls `setRefillRate` where they differ. The contract stores a rate per second, so the new rate also counts for the time since the last transfer: what is free jumps at once by up to that much and then fills over 24 hours. The receiving side is raised before the sending side and lowered after it, or accepted transfers would wait. Tests: `contracts/test/DailyLimit.t.sol`, `attester/test/limits.ts`.

The prefix q means Quoridge. These are our tokens, not official versions of ETH or QMS. A token called WQMS already exists on QMS, so that name is not used.

The list is in `attester/src/assets.ts`. The local tests and the testnet deployment both build their routes from it.

**Each asset has its own route:** a vault, a minted token, a daily limit and an emergency stop per direction. Stopping one asset does not stop the others. **Shared by all assets:** the Mailboxes, the validators, the PQ signers with their module on chain, the gateway and the relayer. The PQ module is bound to the pair of chains and not to a token, so a new asset needs no new PQ module.

**Rules for several assets**
- A PQ signer signs only a message from a router to its own counterpart. A message from the router of one asset to the router of another is never signed, and it does not stop the signer.
- The contracts refuse such a message as well, even with every signature valid: a router accepts only its one enrolled counterpart.
- A signer that learns about a new route reads it from the block the route was deployed in, even if it is already past that block. Otherwise transfers sent before the restart would wait forever.

**Limit when sending (ETH and QMS):** the same daily limit is also applied on the sending side. Without it an amount above the whole limit would be locked and could never be delivered. The tUSD route was deployed before this and does not have it; the site must refuse such amounts there.

**Limit when receiving:** the site reads both limits before sending, but not what is still on its way. If other transfers arrive first and use up the rest, a transfer waits at the limit check until enough has refilled, and smaller ones that still fit pass it. The two limits also drift apart when QMS Testnet stops: the sending side refills meanwhile, then everything arrives at once. Seen on 25 December 2026, with a limit of 5: 1.44871 SepoliaETH, sent 24 seconds after a transfer of 1, did not fit any more and waited 10.5 hours, until the first try after the limit had been raised. Two others waited 16 minutes. The relayer keeps trying by itself with growing pauses, so a transfer arrives at the first try after there is room, not at once. In `agents-v4.0.0` (read in its source, and seen in the log for this transfer): every 3 minutes for the first hour, then every 5 to 26 minutes, every 30 minutes from about 5 hours after sending, every hour from about 7.5, and 2 to 8 hours and more from about 12.5. After 66 tries, about two weeks, it stops trying.

**Backing:** minted tokens do not exceed the locked amount, with one exception: a Sepolia reorg deeper than 8 blocks could undo a lock that was already minted. The vault can hold more, because anyone can send coins straight to it; those cannot be taken back.

**Known limits of coins (ETH, QMS)**
- A return transfer to a contract that does not accept coins cannot be delivered, and it stays stuck. The site should send only to the user's own wallet by default.
- Paying too much is safe: the rest goes back in the same transaction.
- The owner could allow a "rebalancer" to move locked assets. None is set, and `testnet.sh check` verifies this.

## Delivery fees
The sender pays for the delivery on the other chain, in the coin of the chain they send from. Before this, our relayer paid for every delivery, so anyone could empty its wallet with tiny transfers.

**How the leading bridges do it (read on 21 December 2026).** In all of them the user pays when sending.
| Bridge | How the fee is set | Overpayment |
|---|---|---|
| LayerZero V2 | `quoteSend` on chain: destination gas, verifiers and executor | refunded |
| Chainlink CCIP | `Router.getFee`: gas limit x destination gas price, in the fee token | not refunded; unused gas is billed too |
| Wormhole Executor | a signed quote with an expiry, paid into escrow | |
| Across | intent based, the relayer's price from an API | |
| Hyperlane | Interchain Gas Paymaster (IGP): gas x destination gas price x exchange rate | refunded in the same transaction |

Sources: docs.layerzero.network, docs.chain.link/ccip/billing, wormhole.com/docs, docs.across.to, docs.hyperlane.xyz.

**What we use:** Hyperlane's own IGP, version 12.4.0 like the rest of the deployment, read in the source:
- On each chain a `StorageGasOracle` holds the other chain's gas price and the exchange rate, and an `InterchainGasPaymaster` behind a proxy turns them into a fee. Each router's hook becomes [Merkle tree, daily limit if any, IGP], so `transferRemote` fails unless the fee is paid. What is paid above the quote goes back to the sender in the same transaction.
- Fee = (router gas limit + overhead) x stored gas price x rate / 1e10. The routers' own limits are 44,000-68,000 gas; the overhead adds 3.1M for deliveries to QMS Testnet and 3.5M to Sepolia, the largest real delivery (2.85M and 3.21M) plus about 10%. The two ML-DSA verifications are most of it.
- **Rate 1 SepoliaETH = 1 QMS**, fixed. Test coins have no market price. Only the owner can change it.
- **Gas price:** a fee keeper in the services reads the other chain's price every 5 minutes (the middle of three answers on Sepolia, the one RPC on QMS) and stores it plus 10% when the real price is higher than the stored one or 30% lower. It has its own key, which owns the two oracles and nothing else. It also passes collected fees to the relayer (`claim`) once 0.001 of a coin has piled up.
- **The relayer** (agents-v4.0.0, read in its source) delivers a message only if gas was paid for at least half of what its delivery is estimated to need (`onChainFeeQuoting`, Hyperlane's default fraction 1/2). It compares gas, not money. Payments for one message add up, so anyone can pay later with `payForGas` and the message is then delivered.
- **The switch:** messages sent before the routers charged, and not delivered then, are listed by id in the deployment record, and the relayer delivers those without a payment. The site reads the quote from the router, so it works before and after.
- **Site:** reads `quoteTransferRemote`, shows the delivery fee next to the network fee and sends the quote plus 10%.

**Limits:** fees are collected in the sending chain's coin but spent in the other one's. With traffic in both directions the relayer's two balances refill each other; if it is one-sided, one of them still has to be topped up by hand. A wrong stored price makes fees too high or too low; deliveries do not depend on it, because the relayer checks gas, not money.

## Components
1. `contracts/`: `TestUSD`, `QuoridgePqIsm` and their tests; pinned ML-DSA verifier
2. `hyperlane/`: network definitions, core and bridge route settings
3. `attester/`: PQ signer (`signer.ts`), signature collector (`gateway.ts`), deployment and end-to-end tests
4. `scripts/`: local chains and deployment
5. `web/`: the site. Vite, React, wagmi, viem and RainbowKit. See "Site and wallets"
6. To do: server setup for the agents, `api/` (chain and QUBO data)

Signers do not sign on request, they only watch the chain. The collector has no keys and cannot forge signatures.

## Site and wallets
- **Static pages.** Vite builds the bridge (`index.html`), the docs (`docs.html`), the transfer passport (`passport.html`) and a page for unknown addresses (`404.html`) into `web/dist`; `web/pages.ts` fills in the parts they share and the contract addresses; there is no server code and no server-side key. RPC addresses and contract addresses are read from `attester/src` and `.local/testnet` at build time, so the site cannot disagree with the bridge. The addresses end up in the built files.
- **Wallets:** RainbowKit draws the windows, wagmi keeps the connection. Wallets are found through EIP-6963; older ones through `window.ethereum`. Connecting asks only for the address, never for a signature, and loading the page never opens the wallet.
- **Balances** come from our own RPC list, not from the wallet. Both ends of the pair show theirs; the sending network is always on the left. A balance that cannot be read is shown as unavailable, not as zero. Balances, the daily room and the fee are read every 15 seconds, as soon as a sent transaction is in a block, when its card is closed and when a transfer ends; a value from before that is not brought onto the screen, a quiet placeholder stands there until it has been read again. A value already on the screen stays while it is read again, and gives way to "Balance unavailable" once readings have failed for a minute. While a sent transaction waits for its block, the balance does not include it yet.
- **Following** a transfer or swap: asked every 4 seconds for the first ten minutes, then every 15 seconds up to an hour, every minute up to a day, and every 5 minutes after that. An open card is asked for at least every 15 seconds, and everything is asked again when the tab comes back.
- **Before the wallet opens** the site reads everything again: both networks, the limits, the pause switch, balances and fees, then simulates the transfer. No approval is needed, and apart from the delivery fee (see "Delivery fees") the bridge takes nothing. It sends only to the user's own address and refuses contract wallets; EIP-7702 accounts are accepted.
- **Limits** are read from the contracts, on the sending and the receiving side, and the smaller one counts. The real ETH limit is 999.9999999999999936, not 1,000: the contract rounds down to wei per second.
- **Gas limit:** the site gives the wallet 1.5 times the estimate. A message that opens a new branch of the Merkle tree costs up to 39% more on Sepolia (304,224 and 422,541 gas measured on a fork), so a plain estimate fails on chain when another message gets in first.
- **Fee settings:** the site proposes them, because all three Sepolia RPCs suggest a tip of 2 wei and MetaMask then picked its own fee, 0.0009 SepoliaETH on 20 December 2026. The tip is the median of what the last 10 blocks paid; the maximum is twice the base fee plus the tip. The screen shows the likely cost. Max keeps twice the worst case. Afterwards MetaMask showed 0.0002, and the first real transfer paid 0.000146.
- **"Estimated changes: unavailable" in MetaMask** comes from MetaMask's own simulation service, and a site cannot fill it in. The service supports Sepolia and simulated our transfer without an error in 9 of 9 tries; it does not support QMS Testnet.
- **Following a transfer** uses only the two chains: receipt, 8 blocks or QMS finality, then `processedAt` in the destination Mailbox. The list is in the browser's local storage, so a reload or a closed page loses nothing. Transactions sped up or cancelled in the wallet are found by their nonce, however long ago: the block in which the account used it is found by halving, with about 20 questions, and that block names the transaction, also one that failed. All four RPCs answer about the count of an account 10,000 blocks back (measured 25 December 2026). A transfer that the network does not know after 10 minutes can be taken off the list. Receipts and transactions are asked of each RPC in turn: publicnode answers `null` for Sepolia receipts older than about two days (measured 22 December 2026) instead of failing, so a fallback alone would leave an old transfer "on its way" forever.
- **Content security policy:** only our own files run, and the page can talk only to the four RPCs. Other sites cannot frame it; that part is an HTTP header, sent by `web/serve.ts` and, for Cloudflare Pages, by `web/public/_headers` (with the same nosniff, referrer and cache rules). The pages are linked as `/docs` and `/passport`: Cloudflare Pages serves `docs.html` there and redirects `/docs.html` to it.
- **Versions:** RainbowKit 2.2.11 requires wagmi 2, so wagmi stays at 2.19.5 although 3.x exists. Do not upgrade it alone.
- **`npm audit`** reports 29 problems (checked again 22 December 2026). All come from five packages (`css-what`, `decode-uri-component`, `uuid`, `ws`, `zod`), pulled in by the WalletConnect and MetaMask SDK parts of wagmi and RainbowKit; the flagged `viem` and `abitype` are copies inside WalletConnect, not ours. The source maps of the built site contain none of them. Adding WalletConnect changes that, so check again then.
- **WalletConnect (phones, QR code) is not included.** It needs a Reown project ID, its servers in the security policy, and a test that phone wallets accept QMS Testnet.

## Transfer Passport
When a transfer arrives its card on the bridge becomes its passport, and `/passport?from=sepolia|qms&tx=<origin transaction>` shows the same for anyone. The browser reads both chains through the public RPCs (no server of ours) and checks again:
- **Bridge transfer:** the message must go from one of the bridge's routers to its counterpart (all assets, from the build). Anybody can send a message through the Mailbox to a contract that names its own security module; before this check such a message got a "Verified" passport (shown on forks on 22 December 2026, `web/test/transfer.ts`).
- **Classical:** recovers the signers of the ECDSA checkpoint (Hyperlane's `CheckpointLib` digest) from the delivery's metadata and compares them with `validatorsAndThreshold` of the multisig module.
- **Post-quantum:** the module must be the bridge's own PQ module for that direction. Verifies the ML-DSA-44 signatures with `@noble/post-quantum` 0.8.0, the library the signers use, over the attestation the browser works out from the module's route (deployment ID, origin, origin Mailbox, destination, message ID); the module's own `attestation()` must give the same bytes. The contract keeps only prepared keys (`tr`, NTT(t1), ExpandA(rho)), from which the public key cannot be recovered, so the deployment writes the public keys to `pq-public-keys.json`, the site ships them, `testnet.sh check` compares them with the chain, and the browser uses a key only when SHAKE256(key, 64) equals the `tr` on chain.
- **Origin:** 8 blocks deep on Sepolia; on QMS, `finalized` as its RPC reports (not a proof).
- **Accepted:** the Mailbox recorded the delivery and the aggregation module required all 4 of its modules.

It reads the modules as they are now; had the owner replaced them since the delivery, it could not confirm the transfer. A check the network did not answer shows "Incomplete", not "Not verified"; delivery data that cannot be right (missing signatures, a signer the module does not have) shows "Not verified". Measured: 2 ML-DSA-44 verifications take 7-16 ms and 2 ECDSA recoveries 6-18 ms in Chrome on this Mac; a changed bit in a signature, another message or keys the contract does not hold all fail. The passport code (24 KB gzip with the keys) loads only when a transfer is about to arrive, or while the page is idle when an arrived transfer is in the list, so that its card opens straight as the passport. QUBO data is not shown: it does not add to the bridge's security.

## Verified foundations
- QMS is not in the Hyperlane registry: we deploy Hyperlane on the QMS side ourselves. It exists on Sepolia.
- The Hyperlane agent code supports the `finalized` tag.
- The relayer supports the Offchain Lookup ISM: it needs no changes when the gateway has a public address. For a local gateway we patch one check, see below.
- ML-DSA-44 verification: Fireblocks states 1,226,311 gas; key registration ~4.11M gas, once. MIT licensed, **unaudited research code**. https://github.com/fireblocks-labs/evm-ml-dsa-verifier
- Licenses: Hyperlane is Apache 2.0.

## Measured gas
| What | Gas |
|---|---|
| 1 ML-DSA verification, simulated on live QMS Testnet | 1,339,552 |
| 1 ML-DSA verification, simulated on live Sepolia | 1,335,318 |
| One delivery with all checks (2 PQ + 2 classical signatures), local | ~2.85M |
| One delivery under Amsterdam rules (Sepolia side), local | 3.0-3.2M |
| Deploying the PQ module on QMS, local | ~24.6M (several transactions) |
| Deploying the PQ module on Sepolia, local with Amsterdam rules | ~176M (several transactions) |
| Adding one native asset: Sepolia / QMS, on forks | 71-78M / 11-12M |

QMS block limit 36M, Osaka limit per transaction 16.7M. Simulation: `node attester/test/live-gas.ts`

## Measured transfers
All 82 transfers from 20 December to 26 December 2026, 02:00 UTC, read from both chains; the counts equal the nonces of the two Mailboxes (56 and 26).
| | To QMS Testnet | To Sepolia |
|---|---|---|
| Sent / delivered | 56 / 56 | 26 / 26 |
| Block to block, without a delay | 95-167 s, median 122 (42 transfers) | 29-112 s, median 48.5 (all 26) |
| Gas to send since the fee, without tUSD | 374,222-491,248 (50) | 233,685-275,290 (20) |
| Gas to deliver | 2,807,477-2,849,226 | 2,995,321-3,213,273 |

The fourteen late ones: seven waited 1.3 to 7.7 hours because QMS Testnet had stopped (gaps of 26,392 s and 6,319 s between two blocks on 25 December), three waited 16 to 27 minutes because the computer with the services had no internet (DNS errors in the logs for exactly those times), three waited for room in the daily limit of ETH, then 5, on QMS Testnet (15.5 minutes, 15.8 minutes and 10.5 hours; the limit was the only one of the four checks that refused them), and the very first one waited for full finality on Sepolia.

## Not proven yet
- The unmodified official relayer. The agents (`agents-v4.0.0`) run on the real testnets, but our build has two changes: permission for a gateway on a local address (`hyperlane/agents/allow-loopback-local-test.patch`), and an HTTP server that listens on `127.0.0.1` only (`hyperlane/agents/bind-loopback.patch`; unpatched it listens on every interface without a login, and the relayer accepts changes there). While the services run on the Mac, this patched version is also used on testnet; after moving to a server the first patch goes, and the agents' ports must then be closed to the outside by the server's own firewall.
- On QMS all signers trust the single known public RPC. If it lies, it fools the classical and the PQ signers alike. This needs our own node.
- The owner of the bridge route can change these checks. The owner key should be a multisig.

## Learned for the real deployment
- **We deploy our own core on Sepolia.** The tree of the shared Sepolia deployment has 874,596 messages; the validator would have to scan them all.
- **The unmodified official relayer requires a public address for the gateway.** It rejects local and private IPs and does not follow redirects. On the Mac this is handled with the patch.
- The relayer reads the `OffchainLookup` error from the RPC's error text. QMS and the two Sepolia RPCs we tried answer correctly (measured by simulation); Anvil does not, so the local test puts a translator in between. Check this when adding a new RPC.
- The folder where the agents run must contain a `config` directory, which can be empty.
- 19480 is not assigned to another network in Hyperlane. 31337 is, so the local chains are 91001 and 91002.

## Open questions and decision gates
| Question | How to measure | If not |
|---|---|---|
| ✅ Does Hyperlane work on QMS? Yes, real round trips with all three assets | Stage 3 | |
| Does the relayer keep working with the 100-block log limit? It did in every real transfer so far | A long run | A dRPC key or our own node |
| Is the QMS finality proof available externally? | Node API or ask the team | The Passport shows only the `finalized` state |

## Stages
0. ✅ Tools: Foundry (already installed), Hyperlane CLI, git repo. Docker would be needed only for the validator/relayer agents
1. ✅ Two-way transfer on two local chains (`attester/test/e2e.ts`)
2. ✅ Four checks, PQ ISM, attack tests, gas measurements
3. ✅ Real two-way transfer between Sepolia and QMS Testnet (tUSD, ETH and QMS)
4. Site, Passport, security panel
5. Failure scenarios, monitoring, move to a server
6. Demo, open source, Builder Program application

## Acceptance criteria
- Transfers complete in both directions; the same message cannot be processed twice.
- A transfer does not pass with a single classical or a single PQ signature, or with only one of the two kinds.
- The bridge works with one signer of each group down.
- If finality stops, the transfer waits and completes later.
- The minted amount never exceeds the locked amount, as long as no Sepolia reorg is deeper than 8 blocks.

## Trust limits (to be stated openly on the site)
- If one person runs all signers, the bridge trusts that person.
- The contract owner can change the rules; the owner key is not kept on a server.
- Wallet signatures, the owner key and Sepolia are classical: never say "fully quantum safe".
- The ML-DSA verifier is unaudited.
