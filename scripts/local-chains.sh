#!/usr/bin/env bash
# Starts or stops the two local development chains.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local
ANVIL="$(command -v anvil || echo "$HOME/.foundry/bin/anvil")"

start() { # name port chain-id hardfork block-gas-limit
  if lsof -nP -iTCP:"$2" -sTCP:LISTEN >/dev/null; then
    echo "Port $2 is already in use; not starting $1." >&2; exit 1
  fi
  nohup "$ANVIL" --port "$2" --chain-id "$3" --hardfork "$4" --gas-limit "$5" \
    --block-time 1 --slots-in-an-epoch 1 --silent > ".local/$1.log" 2>&1 &
  echo $! > ".local/$1.pid"
  echo "$1: http://127.0.0.1:$2 (chain $3)"
}

stop() {
  local pid
  [ -f ".local/$1.pid" ] || return 0
  pid="$(cat ".local/$1.pid")"
  if ps -p "$pid" -o comm= | grep -q anvil; then kill "$pid"; fi
  rm ".local/$1.pid"
  echo "$1 stopped"
}

case "${1:-}" in
  # The rules and block sizes the real networks had on 20 December 2026. Creating contracts
  # and storage costs several times more under Amsterdam.
  start) start localsepolia 8545 91001 amsterdam 200000000; start localqms 8546 91002 osaka 36000000 ;;
  stop) stop localsepolia; stop localqms ;;
  *) echo "Usage: $0 start|stop" >&2; exit 1 ;;
esac
