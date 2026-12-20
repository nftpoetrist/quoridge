# Quoridge

Test bridge between Sepolia and QMS Testnet. In development, for testnets only.

- [Current status and next steps](docs/STATUS.md)
- [Architecture](docs/ARCHITECTURE.md)
- [QMS Network notes](docs/QMS-NETWORK.md)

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
node attester/test/live-gas.ts  # gas simulation on the real testnets, no wallet needed
```

Every run of `local-deploy.sh` regenerates the local test keys in `.local/keys`.

### With the official agents

Check out the `agents-v4.0.0` tag of the Hyperlane repo, apply `hyperlane/agents/allow-loopback-local-test.patch`, run `cargo build --release --locked --bin validator --bin relayer` in `rust/main` and pass the output folder to the test. The patch is only for agents that run on the same computer as the gateway.

## Site

```bash
node web/serve.ts   # http://localhost:4173, reachable from this computer only
```

The bridge form only previews a transfer; sending is not implemented yet. The font is Instrument Sans (SIL OFL 1.1, `web/public/fonts/LICENSE.txt`).

## Real testnets

```bash
node attester/test/testnet-rehearsal.ts [folder]  # full rehearsal on forks, sends no real transactions
scripts/testnet.sh deploy    # shows the plan, asks for approval, deploys and checks
scripts/testnet.sh start     # services; also: status, transfer [asset], stop, check
scripts/testnet.sh always-on # macOS: start at login and after a crash; undo with always-off
```

Turn on the computer's firewall before starting the services: the official agents listen on ports 9100-9106 on every network interface, without a login.

Give the rehearsal a folder with a checkout of the version that is live (with `contracts` and `attester/node_modules` in it) to rehearse upgrading it.

The ML-DSA verifier is unaudited research code. Do not use it with real assets.
