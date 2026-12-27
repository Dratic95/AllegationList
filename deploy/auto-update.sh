#!/usr/bin/env bash
# auto-update.sh - installs the newest commit on GitHub's main branch, if there is one.
#
# Started every 5 minutes by allegationlist-update.timer. setup-server.sh installs a
# root-owned copy in /usr/local/lib/allegationlist; updates don't replace that copy.
#
# Runs as root only to stop and start the service and keep its records. Everything that
# touches downloaded code (unpack, npm, tests, copying) runs as the bot's own user.

set -euo pipefail

REPO=Dratic95/AllegationList
BRANCH=main
APP_DIR=/opt/allegationlist
STATE_DIR=/var/lib/allegationlist-update   # root's records: installed, bad
SERVICE=allegationlist
SERVICE_USER=allegationlist
HEALTH_SECONDS=30      # how long the new version must stay up
BACKUPS_TO_KEEP=5
# What belongs to the server and is never touched by a code swap.
KEEP=(! -name '.env' ! -name 'data.json*')

say() { printf '%s\n' "$*"; }
# Fixed environment, so root's settings don't leak in; HOME is the work folder.
as_bot() { runuser -u "$SERVICE_USER" -- env -i PATH="$PATH" HOME="$WORK" "$@"; }

install -d -m 755 "$STATE_DIR"

# --- 1. Anything new? ------------------------------------------------------------
sha="$(curl -fsS --max-time 30 --retry 2 -H 'Accept: application/vnd.github.sha' \
  "https://api.github.com/repos/$REPO/commits/$BRANCH")" || { say "Couldn't reach GitHub; trying again later."; exit 0; }
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { say "Unexpected answer from GitHub; trying again later."; exit 0; }
[ "$sha" != "$(cat "$STATE_DIR/installed" 2>/dev/null)" ] || exit 0
[ "$sha" != "$(cat "$STATE_DIR/bad" 2>/dev/null)" ] || exit 0
mark_bad() { echo "$sha" >"$STATE_DIR/bad"; say "Skipping ${sha:0:7} until something newer is merged."; }
if [ "$(systemctl is-active "$SERVICE" || true)" = inactive ]; then
  say "New version ${sha:0:7} found, but the bot was stopped on purpose, so it's left alone."
  exit 0
fi
say "New version ${sha:0:7} found."

# --- 2. Download, install and test it away from the running bot ------------------------
WORK="$(mktemp -d /var/tmp/allegationlist-update.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT
chown "$SERVICE_USER:$SERVICE_USER" "$WORK"
cd "$WORK"
as_bot mkdir -m 700 "$WORK/new" "$WORK/old"
as_bot curl -fsSL --max-time 120 --retry 2 -o "$WORK/new.tgz" "https://codeload.github.com/$REPO/tar.gz/$sha" ||
  { say "Download failed; trying again later."; exit 0; }
as_bot tar -xzf "$WORK/new.tgz" -C "$WORK/new" --strip-components=1 || { say "Bad download; trying again later."; exit 0; }
# The server's own files must never come from the download.
as_bot rm -rf "$WORK/new/.env" "$WORK/new/data.json"

if ! as_bot npm --prefix "$WORK/new" ci --omit=dev --no-audit --no-fund; then
  # Often just a network problem, so only give up on this version if npm itself is reachable.
  if curl -fsS --max-time 30 -o /dev/null https://registry.npmjs.org/discord.js; then mark_bad; else say "Can't reach npm; trying again later."; fi
  exit 1
fi
# The log is opened by the bot's user, not root: its folder is writable by downloaded code.
if ! as_bot sh -c 'cd "$HOME/new" && npm test >"$HOME/test.log" 2>&1'; then
  as_bot tail -n 40 "$WORK/test.log" || true
  say "The tests failed, so the old version keeps running."
  mark_bad
  exit 1
fi
say "Tests passed."

# --- 3. Swap it in, and put the old version back if it doesn't stay up ------------------
# Replaces the code in $APP_DIR with the code in $1; .env and data.json* stay.
swap_in() {
  as_bot find "$APP_DIR" -mindepth 1 -maxdepth 1 "${KEEP[@]}" -exec rm -rf {} + &&
    as_bot cp -a "$1/." "$APP_DIR/"
}
# Up for the whole wait, and never restarted by systemd in between.
healthy() {
  systemctl reset-failed "$SERVICE" 2>/dev/null || true
  systemctl restart "$SERVICE" || return 1
  local pid
  pid="$(systemctl show -p MainPID --value "$SERVICE")"
  sleep "$HEALTH_SECONDS"
  systemctl is-active --quiet "$SERVICE" && [ "$pid" != 0 ] && [ "$pid" = "$(systemctl show -p MainPID --value "$SERVICE")" ]
}

as_bot find "$APP_DIR" -mindepth 1 -maxdepth 1 "${KEEP[@]}" -exec cp -a -t "$WORK/old" {} +
# From here on, never leave the bot stopped, even if something unexpected ends this script.
trap 'systemctl start "$SERVICE" || true; rm -rf "$WORK"' EXIT
systemctl stop "$SERVICE"
if [ -f "$APP_DIR/data.json" ]; then
  as_bot cp -p "$APP_DIR/data.json" "$APP_DIR/data.json.bak-$(date +%Y%m%d-%H%M%S)" || say "Couldn't back up data.json."
  as_bot sh -c 'ls -1t "$1"/data.json.bak-* | tail -n +"$2" | xargs -r rm -f' sh "$APP_DIR" "$((BACKUPS_TO_KEEP + 1))" || true
fi

if swap_in "$WORK/new" && healthy; then
  echo "$sha" >"$STATE_DIR/installed"
  rm -f "$STATE_DIR/bad"
  say "Updated to ${sha:0:7}. The bot is running."
  exit 0
fi

say "The new version didn't stay running. Its last log lines:"
journalctl -u "$SERVICE" -n 20 --no-pager || true
systemctl stop "$SERVICE" || true
say "Putting the old version back."
if swap_in "$WORK/old" && healthy; then
  say "The old version is running again."
  mark_bad
else
  # Then the new code may not be to blame (Discord down, bad token): leave it unmarked
  # so it's tried again.
  say "The old version didn't stay running either. See: journalctl -u $SERVICE"
fi
exit 1
