# Quoridge: architecture

Status (20 December 2026): Stages 0 to 3 are done; Stage 4, the site, is next. The bridge runs on the real testnets with the official Hyperlane validator and relayer and has completed real round trips with tUSD, ETH and QMS. The site only previews a transfer so far. Details are in `docs/STATUS.md`.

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
Lock and mint: no liquidity pool and no swap. The real asset is locked on its own chain and the same amount is minted on the other one. Going back burns the minted token and releases the original.

| Asset | Locked on | Minted on the other chain | Daily limit per direction |
|---|---|---|---|
| tUSD (our test token) | Sepolia | `qtUSD` on QMS | 10,000 |
| ETH (Sepolia's own coin, "SepoliaETH" on the site) | Sepolia | `qETH`, "Quoridge Sepolia ETH", on QMS | 5 |
| QMS (QMS Testnet's own coin) | QMS | `qQMS`, "Quoridge QMS", on Sepolia | 500 |

The limit refills continuously over 24 hours. Starting from a full limit, up to about twice the amount can pass within one day.

The prefix q means Quoridge. These are our tokens, not official versions of ETH or QMS. A token called WQMS already exists on QMS, so that name is not used.

The list is in `attester/src/assets.ts`. The local tests and the testnet deployment both build their routes from it.

**Each asset has its own route:** a vault, a minted token, a daily limit and an emergency stop per direction. Stopping one asset does not stop the others. **Shared by all assets:** the Mailboxes, the validators, the PQ signers with their module on chain, the gateway and the relayer. The PQ module is bound to the pair of chains and not to a token, so a new asset needs no new PQ module.

**Rules for several assets**
- A PQ signer signs only a message from a router to its own counterpart. A message from the router of one asset to the router of another is never signed, and it does not stop the signer.
- The contracts refuse such a message as well, even with every signature valid: a router accepts only its one enrolled counterpart.
- A signer that learns about a new route reads it from the block the route was deployed in, even if it is already past that block. Otherwise transfers sent before the restart would wait forever.

**Limit when sending (ETH and QMS):** the same daily limit is also applied on the sending side. Without it an amount above the whole limit would be locked and could never be delivered. The tUSD route was deployed before this and does not have it; the site must refuse such amounts there.

**Backing:** minted tokens do not exceed the locked amount, with one exception: a Sepolia reorg deeper than 8 blocks could undo a lock that was already minted (see `docs/STATUS.md`). The vault can hold more, because anyone can send coins straight to it; those cannot be taken back.

**Known limits of coins (ETH, QMS)**
- A return transfer to a contract that does not accept coins cannot be delivered, and it stays stuck. The site should send only to the user's own wallet by default.
- Paying too much is safe: the rest goes back in the same transaction.
- The owner could allow a "rebalancer" to move locked assets. None is set, and `testnet.sh check` verifies this.

## Components
1. `contracts/`: `TestUSD`, `QuoridgePqIsm` and their tests; pinned ML-DSA verifier
2. `hyperlane/`: network definitions, core and bridge route settings
3. `attester/`: PQ signer (`signer.ts`), signature collector (`gateway.ts`), deployment and end-to-end tests
4. `scripts/`: local chains and deployment
5. `web/`: the site, plain HTML and JavaScript so far. Wallet connection is to do (planned: Next.js, wagmi, viem)
6. To do: server setup for the agents, `api/` (chain and QUBO data)

Signers do not sign on request, they only watch the chain. The collector has no keys and cannot forge signatures.

## Transfer Passport
Origin/destination tx, finality time, classical and PQ signatures (verified again in the browser), the QUBO solution of the origin/destination QMS block and its recomputed score. QUBO is informational and does not contribute to bridge security.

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

## Not proven yet
- The unmodified official relayer. The agents (`agents-v4.0.0`) run on the real testnets, but our relayer has one change: permission for a gateway on a local address (`hyperlane/agents/allow-loopback-local-test.patch`). While the services run on the Mac, this patched version is also used on testnet; after moving to a server we switch to the unmodified official version.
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
