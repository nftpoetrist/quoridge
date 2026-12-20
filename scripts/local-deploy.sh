#!/usr/bin/env bash
# Deploys Hyperlane, the test token, the security modules and the token routes to fresh local chains.
set -euo pipefail
cd "$(dirname "$0")/.."
# Publicly known Anvil development key. Never use it on a real network.
export HYP_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
ME=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
FORGE="$(command -v forge || echo "$HOME/.foundry/bin/forge")"
CAST="$(command -v cast || echo "$HOME/.foundry/bin/cast")"
HYP="$HOME/.qms-bridge-tools/node_modules/.bin/hyperlane"
REG="$PWD/hyperlane/registry"
S=http://127.0.0.1:8545
ROUTES="$REG/deployments/warp_routes"
mkdir -p .local "$ROUTES"

if [ "$("$CAST" nonce $ME --rpc-url $S)" != 0 ]; then
  echo "The local chains are already in use. Run: scripts/local-chains.sh stop, then start." >&2; exit 1
fi
rm -f "$REG"/chains/local*/addresses.yaml "$ROUTES"/*/local-*.yaml

(cd contracts && "$FORGE" build --silent) & pids=($!)
# Mine every transaction at once during setup, then go back to one block per second.
mining() { for u in $S http://127.0.0.1:8546; do
  "$CAST" rpc evm_setIntervalMining "$1" --rpc-url "$u" > /dev/null
  "$CAST" rpc evm_setAutomine "$2" --rpc-url "$u" > /dev/null
done; }
trap 'mining 1 false' EXIT
mining 0 true
for c in localsepolia localqms; do
  "$HYP" core deploy --chain $c -o "$PWD/hyperlane/configs/core.local.yaml" -r "$REG" -y > ".local/core-$c.log" 2>&1 &
  pids+=($!)
done
for p in "${pids[@]}"; do wait "$p" || { echo "Build or core deploy failed, see .local/core-*.log" >&2; exit 1; }; done
echo "Hyperlane core deployed to both chains"

TOKEN=$(cd contracts && "$FORGE" create src/TestUSD.sol:TestUSD --rpc-url $S --private-key $HYP_KEY --broadcast --json \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["deployedTo"])')
"$CAST" send "$TOKEN" 'claim()' --rpc-url $S --private-key $HYP_KEY > /dev/null
echo "tUSD: $TOKEN"

node attester/test/deploy-local.ts "$TOKEN"

for a in tUSD ETH QMS; do # one after the other: they share the deployer's nonce
  "$HYP" warp deploy -w "$a/local" -r "$REG" -y > ".local/warp-$a.log" 2>&1 || { tail -20 ".local/warp-$a.log"; exit 1; }
  echo "$a route deployed"
done
