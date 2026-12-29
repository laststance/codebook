#!/bin/bash
# setup-guest.sh [part…]: prepares the macOS QA machine for native checks, or completes one that lacks something. Safe to run again.
#
# What stands already is left alone. Parts (all by default): node vscode cursor devin chrome obs settings
# Afterwards, by hand in the machine (sign-ins cannot be scripted): Copilot in VS Code, the Claude Code extension, Cursor, Devin;
# macOS asks once for OBS's screen recording. Then: install-build.sh <revision>.
# A new machine: `cua sb create ghcr.io/trycua/macos:26 --kind vm --runtime lume --name codebook-qa --cpu 8 --memory 16GB`.
set -eu
vm=${QA_VM:-local:codebook-qa}; here="$(cd "$(dirname "$0")" && pwd)"; root="$(cd "$here/../.." && pwd)"
export CUA_HOME; CUA_HOME="$("$here/cua-home.sh")"
cua sb exec "$vm" -- 'mkdir -p ~/qa/scripts ~/qa/obs ~/trials'
for file in "$here"/guest/*; do cua sb cp "$file" "$vm:/Users/lume/qa/scripts/$(basename "$file")" >/dev/null; done
# An installer takes longer than one call may last: it runs in the machine by itself, and its log is read until it ends.
cua sb exec "$vm" -- "nohup bash ~/qa/scripts/setup.sh $(cat "$root/.node-version") ${*:-all} > ~/qa/setup.log 2>&1 < /dev/null & echo started"
for _ in $(seq 120); do
  sleep 10; cua sb exec "$vm" -- 'grep -q "^END" ~/qa/setup.log' >/dev/null 2>&1 && break
done
cua sb exec "$vm" -- 'cat ~/qa/setup.log; grep -q "^END 0" ~/qa/setup.log'
