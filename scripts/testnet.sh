#!/usr/bin/env bash
# Deploys and runs the bridge between Sepolia and QMS Testnet. See usage below.
set -euo pipefail
cd "$(dirname "$0")/.."
CAST="$(command -v cast || echo "$HOME/.foundry/bin/cast")"
FORGE="$(command -v forge || echo "$HOME/.foundry/bin/forge")"
ACCOUNT=quoridge-deployer
RUN="${QUORIDGE_DIR:-.local/testnet}/run"
ts() { node "attester/src/testnet-$1.ts" "${@:2}"; }
STATE="${QUORIDGE_DIR:-.local/testnet}/state.json"
RESTART="The services started before the last deployment, so transfers on new routes wait. Restart them: $0 stop, then $0 start"
running() { [ -f "$RUN/pid" ] && ps -p "$(cat "$RUN/pid")" -o command= | grep -q testnet-run; }
# The services read the routes once, when they start.
outdated() { running && [ "$STATE" -nt "$RUN/pid" ]; }

# Always-on mode: macOS starts the services at login and again after a crash, but not after "stop".
LABEL=quoridge.services
# Not in the project folder: if that is on the Desktop, macOS does not let launchd open a log there.
LOG="$HOME/Library/Logs/quoridge-services.log"
[ -z "${QUORIDGE_DIR:-}" ] || LOG="$RUN/services.log"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
JOB="gui/$(id -u)/$LABEL"
always_on() { [ -z "${QUORIDGE_DIR:-}" ] && [ -f "$PLIST" ]; }
loaded() { launchctl print "$JOB" > /dev/null 2>&1; }
write_plist() {
  mkdir -p "$(dirname "$PLIST")"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>/usr/bin/caffeinate</string><string>-i</string>
    <string>$(command -v node)</string><string>$PWD/attester/src/testnet-run.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$PWD</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
EOF
  plutil -lint -s "$PLIST"
}
wait_running() {
  for _ in $(seq 20); do running && return; sleep 0.5; done
  tail -5 "$LOG" >&2; exit 1
}

# Runs one script with the deployer's key. The password is asked here; the key is only passed on in memory, never shown or stored.
with_key() {
  HYP_KEY="$("$CAST" wallet decrypt-keystore $ACCOUNT | grep -oE '0x[0-9a-fA-F]{64}')" || {
    echo "Could not open the '$ACCOUNT' wallet. Create it with: $CAST wallet import $ACCOUNT --interactive" >&2; exit 1; }
  export HYP_KEY
  ts "$@"
  unset HYP_KEY
}

case "${1:-}" in
  keys) ts keys ;;
  deploy)
    ts keys > /dev/null
    (cd contracts && "$FORGE" build --silent)
    with_key deploy
    ts check
    if outdated; then echo "$RESTART"
    elif ! running; then echo "The services are stopped. Start them with: $0 start"; fi ;;
  limits)
    # Without a key it only shows the plan, and ends here when there is nothing to change.
    if ts limits --plan; then with_key limits; ts check; else [ $? -eq 3 ]; fi ;;
  check) ts check ;;
  start)
    if running; then echo "Already running (process $(cat "$RUN/pid"))"; exit 0; fi
    mkdir -p "$RUN"
    # caffeinate keeps the Mac from falling asleep when idle; closing the lid suspends it unless sleep is disabled.
    if always_on; then
      if loaded; then launchctl kickstart "$JOB"; else launchctl bootstrap "gui/$(id -u)" "$PLIST"; fi
    else
      nohup caffeinate -i node attester/src/testnet-run.ts >> "$LOG" 2>&1 &
    fi
    sleep 5
    wait_running
    echo "Running (process $(cat "$RUN/pid")). Log: $LOG" ;;
  stop)
    if ! running; then echo "Not running"; exit 0; fi
    pid="$(cat "$RUN/pid")"; kill "$pid"
    for _ in $(seq 40); do ps -p "$pid" > /dev/null || { echo "Stopped"; exit 0; }; sleep 0.5; done
    echo "Process $pid is still stopping" >&2; exit 1 ;;
  always-on)
    [ -z "${QUORIDGE_DIR:-}" ] || { echo "Only for the default folder; unset QUORIDGE_DIR." >&2; exit 1; }
    if running; then scripts/testnet.sh stop; fi
    if loaded; then launchctl bootout "$JOB"; fi
    mkdir -p "$RUN"
    write_plist
    scripts/testnet.sh start
    echo "Always on: starts when you log in and after a crash. Closing the lid suspends it unless sleep is disabled." ;;
  always-off)
    if loaded; then launchctl bootout "$JOB"; fi
    rm -f "$PLIST"
    echo "Always-on mode is off and the services are stopped. Use $0 start to run them by hand." ;;
  status)
    always_on && echo "Always-on mode: on" || echo "Always-on mode: off"
    running && echo "Services: running" || echo "Services: stopped"
    if outdated; then echo "$RESTART"; fi
    for port in 8600 8601 8602 8610 8611 8612; do
      echo "PQ signer $port: $(curl -s -m 3 "http://127.0.0.1:$port/health" || echo unreachable)"
    done
    # The agents' HTTP servers have no login, and the relayer's accepts changes. They must answer this computer only.
    exposed="$(lsof -nP -iTCP:9100-9106 -sTCP:LISTEN 2>/dev/null | awk 'NR > 1 && $9 !~ /^127\.0\.0\.1:/ && $9 !~ /^\[::1\]:/ { print $9 }' | sort -u | tr '\n' ' ')"
    if [ -n "$exposed" ]; then
      echo "WARNING: agent ports open to the network: $exposed- build the agents with hyperlane/agents/bind-loopback.patch"
    fi
    tail -5 "$LOG" 2> /dev/null || true ;;
  transfer) ts transfer "${@:2}" ;;
  *) echo "Usage: $0 keys | deploy | limits | check | start | stop | status | always-on | always-off | transfer [tUSD|ETH|QMS] [there] [back]" >&2; exit 1 ;;
esac
