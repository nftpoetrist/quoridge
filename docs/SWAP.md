# Swap: architecture and plan

Status (26 December 2026): **built and tested on local forks, part of the site; not yet tried on the real testnet with a real wallet.** Everything under "Measured" was read from the chain or tried on a fork on 25 December 2026. What is not known is listed under "Not verified".

## Goal
A second mode of the bridge panel, **Bridge | Swap** (`/#swap`), that exchanges QMS, USDC, USDT, WETH and WBTC on QMS Testnet through the pools of Qwap, the exchange that already exists there. No contract of our own, no pool of our own, no fee of our own.

## Can it be done?
Yes for these five tokens. One gap has to be said openly: **the bridge's main asset does not connect to it.** Qwap's WETH is a test token of Qwap, not our qETH, and qETH has no pool with QMS, USDC, USDT or WETH. The only link between the two modes today is QMS itself:

```
Sepolia                     QMS Testnet
qQMS        <- bridge ->    QMS  <- swap ->  USDC, USDT, WETH, WBTC
SepoliaETH  <- bridge ->    qETH    (no pool, so no swap)
```

A qETH pool in which a 0.1 qETH swap moves the price by 1% needs about 10 qETH and 31,000 QMS. The faucet gives about 40 QMS a day (unverified), so only the QMS or Qwap team could fill it. **Decided on 25 December 2026: only assets that already have a deep pool. qETH stays out of Swap for now.**

## Measured
**Contracts**
| | Address on QMS Testnet |
|---|---|
| Router | `0x59Ca63b6C1e0B42377edB27d93AA9c1a211f1cb1` |
| Factory | `0x2654735749D263ae355565a448d75c7D4184646b` |
| WQMS | `0x9AA510295aC664A3d5A3182a3eFe959DE2B12c34` |
| USDC, 6 decimals | `0xDd4D61DF875cc613E1372c78827a5F4C2741bf11` |
| USDT, 6 decimals | `0x5D1386fC130143F92511bC2D18124D3E414ed429` |
| WETH, 18 decimals | `0x43D7c8434A5290a32C8725224870ad6f85132a31` |
| WBTC, 8 decimals | `0x5eBfE302200a5b22E182a5C0D10444Fe44b2A678` |

- The verified source of the router, library, pair, factory and helpers is Uniswap V2 line by line, except for names and the pool code hash. The router's getter is `WQMS()`, not `WETH()`.
- WQMS has no fallback function: QMS sent straight to it is not wrapped. The router wraps by itself, so users never need WQMS.
- The four tokens share one plain ERC-20 source. One account owns all four, can mint any amount, and holds 87% of the QMS/USDC liquidity. They are not issued by Circle or Tether.

**Pools** (192 in all; the next largest QMS pool after these four holds 19 QMS)
| Pool | Depth |
|---|---|
| QMS/USDC | 576,562 QMS, 287,028 USDC |
| QMS/USDT | 553,241 QMS, 275,902 USDT |
| QMS/WETH | 450,247 QMS, 143.9 WETH |
| QMS/WBTC | 448,639 QMS, 4.55 WBTC |
| USDC/USDT | about 10 million each |
| WETH/WBTC | 398.9 WETH, 12.66 WBTC |

**What each pair can take** before the price moves 1%, over the better route (block 213353):
| Pair | Route | Amount |
|---|---|---|
| USDC/USDT | direct | 101,356 USDC |
| WETH/WBTC | direct | 4.04 WETH |
| QMS/USDC | direct | 5,841 QMS |
| QMS/USDT | direct | 5,605 QMS |
| QMS/WETH | direct | 4,561 QMS |
| QMS/WBTC | direct | 4,545 QMS |
| USDC/WETH, USDC/WBTC | over QMS | about 1,275 USDC |
| USDT/WETH, USDT/WBTC | over QMS | about 1,255 USDT |

The last four have direct pools too, but with less than 5 USDC or USDT in them.

**Routes.** All 20 ordered pairs were swapped on a fork. The best route is always either the direct pool or over QMS. Taking the direct pool blindly is dangerous: WETH -> USDC gives 22% of the best route, USDT -> WBTC 2%.

**Quotes.** All ten pools can be read with one Multicall3 request (249-845 ms). Quotes worked out from them in JavaScript equalled the router's in 96 of 96 cases. 100 QMS -> USDC moves the price 0.017%, 5,800 QMS about 1%.

**Price movement** over 360 blocks: USDC and USDT at most 0.044% within 60 blocks. WETH and WBTC are quiet, but jump now and then, by up to 0.85% in one block and 1.4% in 60.

**Failures.** In 30 ordinary blocks 600 of 601 swaps succeeded. In block 213353, the only one after a pause of more than 7 hours, 608 of 657 failed, every one because its deadline had passed. The deadline did its job: nobody was paid at a price hours old.

**Network.** Over 20.8 hours and 2,400 blocks: median 8 s between blocks, 95% within 24 s, 99% within 39 s, the longest ordinary gap 52 s. In the same time the network stopped six times, for 30 minutes to 7.3 hours; no gap was between 1 and 5 minutes. Sepolia's longest gap was 24 s.

**Gas, real swaps:** QMS -> token 90,701, token -> QMS 101,886, over two pools 132,350 (medians). At 0.1 gwei that is about 0.00001 QMS. What the RPC estimates for an account that never had the token: at most 132,969 over one pool, 161,152 over two, 46,639 for an approval.

**Ready-made services** (LI.FI, Relay, deBridge, Uniswap's SDK) do not support chain 19480. Qwap's data API answers 401 without a key. Neither is needed.

**Wallets.** MetaMask's list for confirming approval and swap together (EIP-5792) does not include QMS Testnet, and this router takes no signed permits. So selling a token needs two confirmations, selling QMS one.

**MetaMask's site check** gave `NONE` (no warning) for quoridge.xyz on 25 December; the removal request was closed as resolved on 24 December.

## Decisions
| Question | Choice | Why |
|---|---|---|
| Whose liquidity? | Qwap's, called directly from the user's wallet | Deep and public. Our own pool would be shallow |
| Our own contract? | No | A contract that holds approvals is the most dangerous part: LI.FI lost about $11.6M that way in July 2024 |
| Where do quotes come from? | Pool reserves, worked out in the browser, confirmed by simulating the real call before the wallet opens | Instant while typing, one request per refresh, no server |
| Which routes? | Direct, or over QMS; the better one | Measured |
| Which tokens? | A fixed list, by address | Anyone can create a token called USDC |
| Approval | Exactly the amount, only to the router | An unlimited one would outlive the swap |
| Slippage | 0.5%, can be set from 0.1% to 5% | Enough except for rare WETH and WBTC jumps |
| Price impact | Coloured from 3%, pressed twice from 5%, refused from 15% | The thresholds of Uniswap's interface |
| Deadline | 10 minutes after the newest block's time | Far above the usual 39 s, and does not depend on the computer's clock |
| Recipient | Always the sender | As on the bridge |
| One list for both modes? | No, a switch | Left is Sepolia and right is QMS in the bridge; a swap has QMS on both sides |
| Dollar values | Not shown | Test tokens have no price |

## Architecture
```
Panel [Bridge | Swap]
  Swap form ──> quote (pure arithmetic) <── pool reader (1 multicall, every 10 s)
      │
      ▼
  Guard, right before the wallet opens
      network running? router unchanged? price, balance, allowance, fee? simulation passes?
      │
      ▼
  Wallet: approval (tokens only) ──> guard again ──> swap ──> Qwap's router
      │
      ▼
  Follower: done (amount received, from the receipt), failed, expired, replaced
```

| File in `web/src` | What it does |
|---|---|
| `qwap.ts` | Addresses, the hash of the router's code, tokens, pools |
| `quote.ts` | Output, price impact, route and price from the reserves. Asks no network |
| `swap.ts` | Reading, guard, sending, following. No interface |
| `swap-form.tsx`, `swap-status.tsx` | The form and the card of one swap |
| `pair.tsx`, `turn.ts` | The two ends with the button between them, the same in both forms, and the movement when the pair is turned around: both tokens slide in a line to the other end, with their balances and amounts |
| `glide.ts`, `fade.tsx` | A card that changes its size does so smoothly, and words that change fade in. Nothing moves with reduced motion |
| `entries.tsx` | The list of what was sent before: the last three, and all of them on request |
| `panel.tsx` | The switch, which form or card is shown, and the color of the page: QMS on both sides for a swap, for the bridge, blue on the side Sepolia is on |
| `picker.tsx`, `form.ts`, `network.ts` | What both forms share: the asset list, when a reading is shown, fees, the stopped-network check, finding a replaced transaction |

Swaps are stored under their own key, `quoridge.swaps`; stored transfers are not touched. The content security policy is the same, because only the known RPCs are used. The bridge's contracts, signers, relayer and passport did not change. The swap adds 9.0 KB gzip to the main script (137.1 to 146.1 KB, the shared pair and the movements included), so it is not loaded separately.

### Guard: when nothing is sent
- **QMS Testnet has stopped:** its newest block is more than 3 minutes older than Sepolia's. The two networks are compared with each other, not with the computer's clock, which may be wrong. Only if no Sepolia RPC answers within 5 seconds does the clock stand in for it, because a swap needs nothing else from Sepolia. The bridge checks the same for both networks and says so too.
- **The router's code is not the one this page was written for.** The addresses of the factory and of WQMS are part of that code, so its hash covers them. After a testnet reset something else could stand at this address, and it must never get an approval. The names and decimals of the tokens are checked when the form opens.
- **The output is below the minimum on the screen:** the new amount is shown, and Swap has to be pressed again. The minimum in the transaction is never lower than the one that was shown.
- **The network fee is unusually high:** more than 100 gwei per unit of gas. In 3,100 blocks of both networks nobody paid more than 1.5 gwei, so a higher number means that the RPC is wrong or lying. The bridge has the same limit.
- **The wallet is on another account by now,** for example after an approval that took a while. On another network it is asked to come back.
- The price impact is 15% or more, the balance or the fee is not enough, or the simulation of the exact transaction fails.

### Details that are easy to get wrong
- The price on the screen is that of a small real amount, a ten thousandth of the pool. The best price of an infinitely small amount can come from a nearly empty pool, and nobody gets it.
- The deadline counts from the newest block's time.
- The approval may be lowered or cancelled in the wallet, so the page reads it again before the swap.
- A swap that is replaced in the wallet is found by its nonce in the history of the account, however long ago and also if the replacement failed (see "Following a transfer" in `ARCHITECTURE.md`). Tried on the real networks with foreign transactions up to 9,000 blocks old, read only.
- A swap that the network does not know ends as expired once a block after its deadline exists and its nonce is still unused: nothing can happen to it any more. If the page never learned the nonce, it says that it cannot tell.
- From 5% price impact Swap has to be pressed twice, and again if the loss grows by more than one percentage point after the first press.
- The list belongs to the browser, not to an account: an entry of another account says whose it is.

## Risks that stay
- The main liquidity provider can withdraw at any time. Swaps then get a bad price or are refused; the minimum protects the amount.
- The owner of the test tokens can mint without limit, so prices mean nothing outside the testnet.
- One public RPC serves QMS. A lying RPC could show a false price; the minimum is then false too. A false fee is capped, see above.
- Others can trade ahead of a waiting swap. The loss is capped by the slippage setting.
- Swaps add nothing to the hybrid security, which is the project's reason to exist.
- The site asks for token approvals for the first time. Wallet scanners may judge it differently, so their verdict has to be measured again after publishing.

## Tests
- `node test/quote.ts [rpc]` in `web/`: 160 quotes over all 20 ordered pairs equal the router's to the last digit; no other route over the five tokens is better by 1%. Nearly empty pools are left aside for small amounts: they can name any price but give next to nothing. At block 214412 a detour over USDT/WBTC, which held 0.06 USDT, gave 45% more for 1 QMS and less than 0.5% more for 2 QMS and above.
- `node test/swap.ts` in `web/`: 43 tests in Chrome on forks of QMS Testnet, against Qwap's real contracts. All 20 pairs through the page; exact approval used up; declined; network change; price moved before and after confirming; expired; stopped network; reload while waiting; sped up and cancelled; turning the pair around, also quickly and with reduced motion; the colors of the page; the change between the forms and to a swap's card without a jump; the card's height while a balance is read; too much, too little, no fee; changed router; unreachable RPC; desktop and phone sizes. After an audit the same day also: another account or network while an approval waits; the network failing right after an approval; no Sepolia; an absurd fee; a loss that grows after the warning; swaps replaced long ago; swaps the network does not know; damaged and foreign entries in the list; focus. These 13 fail on the code from before the audit.
- The refusals of the real RPC are worded as the page expects (read only, 25 December 2026).

## Next
| Step | What | State |
|---|---|---|
| 1 | Swap 1 QMS -> USDC and back with MetaMask on the real testnet | Open. Needs QMS Testnet to be producing blocks |
| 2 | Measure MetaMask's verdict on the site again, because it now asks for approvals | Open |
| - | Ask the QMS team: are these the right Qwap addresses, may we use them and the name? | Open, blocks nothing |

**Later, each its own decision**
- A "Swap" button on the card when QMS arrives from Sepolia.
- Typing the amount to receive.
- USDC -> QMS -> Sepolia in one transaction. It worked on a fork (413,826 gas, nothing taken when the price was bad) and needs no change to the signers, but it needs a contract of ours that receives approvals.
- SepoliaETH -> QMS in one click. Needs a qETH pool and a new kind of message, which our signers refuse today.

## Not verified
- Who runs Qwap, and whether they mind other sites using it. QMS's own news page recommends it.
- Whether Qwap keeps its addresses after a testnet reset.
- How MetaMask shows an approval on QMS Testnet. Its simulation does not support the network.
- Other wallets than MetaMask.

## Sources
Uniswap [v2-core](https://github.com/Uniswap/v2-core), [v2-periphery](https://github.com/Uniswap/v2-periphery) and [interface](https://github.com/Uniswap/interface) · [LI.FI architecture](https://docs.li.fi/introduction/lifi-architecture/system-overview) and [incident report](https://li.fi/knowledge-hub/incident-report-16th-july) · [deBridge same-chain swaps](https://docs.debridge.com/dln-details/integration-guidelines/same-chain-swaps/executive) · [Relay swaps](https://docs.relay.link/use-cases/cross-chain-swaps) · [MetaMask batch transactions](https://docs.metamask.io/wallet/how-to/send-transactions/send-batch-transactions/) · [QMS status](https://status.testnet.qms.finance)
