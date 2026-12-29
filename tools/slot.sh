#!/bin/bash
# slot.sh <command …>: runs a build or a test run once one of the shared places on this machine is free.
#
# Worktrees and agents share the machine; too many builds at once make tests fail by load. First come, first served.
# SLOTS sets the number of places (2 by default; AGENTS.md "Parallel fixers" and the session watch say how many fit).
# A place whose owner has ended is free again.
[ $# -gt 0 ] || { sed -n '2,6p' "$0"; exit 2; }
places="${XDG_STATE_HOME:-$HOME/.local/state}/codebook/slots"; queue="$places/queue"; mkdir -p "$queue"
alive() { local pid; pid=$(cat "$1" 2>/dev/null) && [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; }
ticket="$queue/$(date +%s)-$$"; echo $$ > "$ticket"; place=
trap 'rm -f "$ticket"; [ -n "$place" ] && rm -rf "$place"' EXIT
trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
waited=0
while true; do
  free=()
  for number in $(seq 1 "${SLOTS:-2}"); do
    [ -d "$places/$number" ] && ! alive "$places/$number/pid" && rm -rf "${places:?}/$number"
    [ -d "$places/$number" ] || free+=("$number")
  done
  before=0
  for other in "$queue"/*; do
    [ "$other" = "$ticket" ] && break
    if alive "$other"; then before=$((before + 1)); else rm -f "$other"; fi
  done
  if [ $before -lt ${#free[@]} ]; then
    for number in "${free[@]}"; do
      # Making the folder takes the place: of two that try at once, one fails.
      mkdir "$places/$number" 2>/dev/null || continue
      place="$places/$number"; echo $$ > "$place/pid"; rm -f "$ticket"
      [ $waited -gt 0 ] && echo "[place $number after ${waited}s]" >&2
      "$@"; exit $?
    done
  fi
  sleep 1; waited=$((waited + 1))
done
