# Quoridge

A test bridge between Sepolia and QMS Testnet. A transfer is delivered only after it has been signed in both ECDSA and ML-DSA-44, the post-quantum scheme that is also one half of QMS finality.

**Site:** https://quoridge.xyz · **Film:** [a first transfer in one minute](video/launch/quoridge-first-transfer.mp4), made from two real testnet transfers ([what is real in it](video/launch/README.md#what-is-real-in-it))

![The bridge page with SepoliaETH on the left and qETH on the right](docs/bridge.png)

**For testnets only.** Nothing here has been audited, and the ML-DSA-44 verifier is research code. Do not use it with real assets.

## How it works

An asset is locked on its own chain and the same amount is minted on the other one. On the way back the token is burned and the original is released. The destination chain accepts a message only if all four checks pass:

| Check | Provided by |
|---|---|
| 2 of 3 ECDSA signatures | Hyperlane |
| 2 of 3 ML-DSA-44 signatures | [`QuoridgePqIsm`](contracts/src/QuoridgePqIsm.sol) |
| Daily limit, separate for each asset | Hyperlane |
| Emergency stop, separate for each asset | Hyperlane |

The sender pays two fees, both in the coin of the chain they send from: the network fee of their own transaction and a delivery fee for the delivery on the other chain. The delivery fee goes through Hyperlane's Interchain Gas Paymaster at a fixed rate of 1 SepoliaETH = 1 QMS, and the relayer only delivers transfers that paid it.

The same page can also swap QMS, USDC, USDT, WETH and WBTC on QMS Testnet. A swap goes from the wallet straight to the pools of [Qwap](https://testnet.qwap.xyz), an exchange that runs there; the bridge, its signatures and its limits have no part in it. See [Swap](docs/SWAP.md).

All 82 transfers made on the two testnets from 20 December to 26 December 2026, 02:00 UTC, were delivered. A transfer takes about two minutes to QMS Testnet and 30 seconds to two minutes back to Sepolia. It takes longer while QMS Testnet is not producing blocks, while the daily limit is used up, or while the services are offline.

## Documentation

- The site's own docs, at `/docs`: use, design, trust model, known limits, contracts and measurements
- [Architecture](docs/ARCHITECTURE.md): design decisions, measurements and open questions
- [Security](SECURITY.md): what is in place, what is missing and how to report a problem
- [Swap](docs/SWAP.md): how swaps work, what was measured and what stays risky
- [QMS Network notes](docs/QMS-NETWORK.md)

## Repository

| Folder | Content |
|---|---|
| `contracts/` | `QuoridgePqIsm`, the test token, their tests and the pinned ML-DSA-44 verifier |
| `attester/` | Post-quantum signers, the gateway that collects their signatures, deployment and end-to-end tests |
| `hyperlane/` | Network and bridge settings for Hyperlane |
| `web/` | The site and its docs |
| `scripts/` | Local chains, deployment and services |
| `video/launch/` | The one-minute film and the code that makes it |

## Try it locally

Requires Node 22.18+, Foundry and Python 3.

```bash
# Installed outside the project because the Hyperlane CLI fails in folder paths with spaces
mkdir -p ~/.qms-bridge-tools && (cd ~/.qms-bridge-tools && npm init -y && npm install --save-exact @hyperlane-xyz/cli@46.0.0)
(cd hyperlane && npm ci) && (cd attester && npm ci)

scripts/local-chains.sh start   # two local chains
scripts/local-deploy.sh         # Hyperlane, test token, security modules, routes for tUSD, ETH and QMS
node attester/test/e2e.ts       # two-way transfers and attack tests for every asset; add an asset name for one
node attester/test/agents-e2e.ts <folder>  # optional: with the official Hyperlane agents, see below
scripts/local-chains.sh stop

(cd contracts && forge test)    # contract tests
node attester/test/limits.ts     # changes the daily limits on forks of the real networks, then uses and attacks them
node attester/test/live-gas.ts  # gas simulation on the real testnets, no wallet needed
```

Every run of `local-deploy.sh` regenerates the local test keys in `.local/keys`.

### With the official agents

Check out the `agents-v4.0.0` tag of the Hyperlane repo, apply the two patches in `hyperlane/agents/`, run `cargo build --release --locked --bin validator --bin relayer` in `rust/main` and pass the output folder to the test. `allow-loopback-local-test.patch` is only for agents that run on the same computer as the gateway. `bind-loopback.patch` makes the agents' HTTP server listen on this computer only: unpatched, it listens on every network interface without a login, and the relayer's part of it can change its gas payment rules, its message queue and its nonces.

## Site

```bash
(cd hyperlane && npm ci) && (cd attester && npm ci) && (cd web && npm ci --ignore-scripts)
(cd web && npm run build)   # type check and build into web/dist
node web/serve.ts           # http://localhost:4173, reachable from this computer only
(cd web && npm test)        # needs Chrome and a build; fake wallet, no real network; ONLY='part of a name' runs single tests
(cd web && npm run test:transfer)  # also needs Foundry and the deployment; sends on local forks only
(cd web && npm run test:swap)      # needs Foundry; swaps on local forks of QMS Testnet only, against Qwap's real contracts
(cd web && npm run dev)     # while developing: http://localhost:4174
```

The site is hosted on Cloudflare Pages at https://quoridge.xyz (also https://quoridge.pages.dev, which some networks block). A push to GitHub does not change it: a new version goes up from a build with `npx wrangler@4.177.0 pages deploy web/dist --project-name quoridge --branch main`; `web/public/_headers` gives it the same headers as `serve.ts`.

The site sends SepoliaETH (as qETH) and QMS (as qQMS) between the two networks and back, and follows each transfer. It also swaps on QMS Testnet (`/#swap`). Once a transfer arrives, its transfer passport checks its signatures again in the browser; `/passport` shows it for anyone with the link. The moving pictures in About are drawn live on a canvas (`web/src/scenes.ts`), only while they are on the screen, and stand still for people who asked for less motion. The site needs the deployment in `.local/testnet`. The font is Instrument Sans (SIL OFL 1.1, `web/public/fonts/LICENSE.txt`).

## Real testnets

```bash
node attester/test/testnet-rehearsal.ts [folder]  # full rehearsal on forks, sends no real transactions
scripts/testnet.sh deploy    # shows the plan, asks for approval, deploys and checks
scripts/testnet.sh limits    # sets the daily limits of assets.ts on the deployed contracts, after a plan and approval
scripts/testnet.sh start     # services; also: status, transfer [asset], stop, check
scripts/testnet.sh always-on # macOS: start at login and after a crash; undo with always-off
```

Build the agents with both patches (see above). Unpatched, they listen on ports 9100-9106 on every network interface without a login, and the relayer accepts changes there; `scripts/testnet.sh status` warns when a port is open to the network.

Give the rehearsal a folder with a checkout of the version that is live (with `contracts` and `attester/node_modules` in it) to rehearse upgrading it.

## License

[MIT](LICENSE). Third-party code keeps its own license: the ML-DSA-44 verifier by Fireblocks (MIT), forge-std (MIT or Apache 2.0) and the font Instrument Sans (SIL OFL 1.1). The QMS mark belongs to QMS and is not covered by this license.
