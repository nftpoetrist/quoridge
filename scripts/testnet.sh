#!/usr/bin/env bash
# Deploys and runs the bridge between Sepolia and QMS Testnet. See usage below.
set -euo pipefail
cd "$(dirname "$0")/.."
CAST="$(command -v cast || echo "$HOME/.foundry/bin/cast")"
FORGE="$(command -v forge || echo "$HOME/.foundry/bin/forge")"
ACCOUNT=quoridge-deployer
RUN="${QUORIDGE_DIR:-.local/testnet}/run"
ts() { node "attester/src/testnet-$1.ts" "${@:2}"; }
running() { [ -f "$RUN/pid" ] && ps -p "$(cat "$RUN/pid")" -o command= | grep -q testnet-run; }

case "${1:-}" in
  keys) ts keys ;;
  deploy)
    ts keys > /dev/null
    (cd contracts && "$FORGE" build --silent)
    # The password is asked here; the key is only passed on in memory, never shown or stored.
    HYP_KEY="$("$CAST" wallet decrypt-keystore $ACCOUNT | grep -oE '0x[0-9a-fA-F]{64}')" || {
      echo "Could not open the '$ACCOUNT' wallet. Create it with: $CAST wallet import $ACCOUNT --interactive" >&2; exit 1; }
    export HYP_KEY
    ts deploy --confirm
    unset HYP_KEY
    ts check ;;
  check) ts check ;;
  start)
    if running; then echo "Already running (process $(cat "$RUN/pid"))"; exit 0; fi
    mkdir -p "$RUN"
    # caffeinate keeps the Mac from falling asleep when idle; closing the lid still suspends it.
    nohup caffeinate -i node attester/src/testnet-run.ts >> "$RUN/services.log" 2>&1 &
    sleep 5
    running || { tail -5 "$RUN/services.log" >&2; exit 1; }
    echo "Running (process $(cat "$RUN/pid")). Log: $RUN/services.log" ;;
  stop)
    if ! running; then echo "Not running"; exit 0; fi
    pid="$(cat "$RUN/pid")"; kill "$pid"
    for _ in $(seq 40); do ps -p "$pid" > /dev/null || { echo "Stopped"; exit 0; }; sleep 0.5; done
    echo "Process $pid is still stopping" >&2; exit 1 ;;
  status)
    running && echo "Services: running" || echo "Services: stopped"
    for port in 8600 8601 8602 8610 8611 8612; do
      echo "PQ signer $port: $(curl -s -m 3 "http://127.0.0.1:$port/health" || echo unreachable)"
    done
    tail -5 "$RUN/services.log" 2> /dev/null || true ;;
  transfer) ts transfer "${@:2}" ;;
  *) echo "Usage: $0 keys | deploy | check | start | stop | status | transfer [there] [back]" >&2; exit 1 ;;
esac
