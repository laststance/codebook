#!/bin/bash
# run.sh <scenario> [Code|Cursor|Devin]: drives one scenario of scenarios/ with the build that the QA machine's editor has installed.
# run.sh --prepare [Code|Cursor|Devin]: once per editor, trusts ~/trials/drive, which holds these made-up applications alone.
#
# TURBOPACK=1 runs a Next scenario in a copy of its application whose dev script starts Turbopack instead of webpack, and fails when the run used the other one.
# TYPE=<text> types that into the box with which a scenario of typed values asks the learner.
# It copies the client, the scenario and the made-up applications into the machine, makes the application when it is missing or renews its files, opens
# it in the editor and runs. The last line and the exit code say whether the run went as the scenario is written. RELOAD=1 reloads
# the window first, which a newly installed build needs. LOOK=1 opens the saved replay afterwards, as a learner does, and prints the path of
# a picture of it: the event on which it opens stands there. PRINT, EXPLAIN and HOLD_MS go to drive.mjs or drive-extension.mjs. Install a build with tools/qa-vm/install-build.sh; read a run's journal there with ~/qa/scripts/read-run.py.
set -eu
[ $# -gt 0 ] || { sed -n '2,10p' "$0"; ls "$(dirname "$0")/scenarios"; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"; scenario=$1; editor=${2:-Code}; vm=${QA_VM:-local:codebook-qa}
export CUA_HOME; CUA_HOME="$("$here/../qa-vm/cua-home.sh")"
case $editor in
  Code) app="Visual Studio Code"; open="code --profile '${QA_PROFILE:-Codebook QA 0191}'";;
  Cursor) app="Grok Build"; open="'/Applications/Grok Build.app/Contents/Resources/app/bin/cursor'";;
  Devin) app=Devin; open=/Applications/Devin.app/Contents/Resources/app/bin/devin-desktop;;
  *) echo "unknown editor: $editor"; exit 2;;
esac
if [ "$scenario" = --prepare ]; then
  exec "$here/../qa-vm/vm.sh" "sh:mkdir -p ~/trials/drive; zsh -lic \"$open ~/trials/drive\" >/dev/null 2>&1; sleep 5" "app:$app" "pal:Workspaces: Manage Workspace Trust" wait:2 hot:cmd+enter wait:2 key:escape hot:cmd+shift+w
fi
[ -f "$here/scenarios/$scenario.mjs" ] || { echo "no scenario $scenario"; exit 2; }
# A scenario of the chrome-extension profile takes its words from scenarios/shared/linkSaver.mjs and has a drive of its own.
drive=drive.mjs; case $scenario in extension-*) drive=drive-extension.mjs;; esac
application=$(sed -n "s/.*application: '\([^']*\)'.*/\1/p" "$here/scenarios/$scenario.mjs" | head -1)
[ -n "$application" ] || { echo "the scenario $scenario names no application"; exit 2; }
[ -z "${TURBOPACK:-}" ] || application=$application-turbopack
bundle=$(mktemp -t codebook-drive); said=$(mktemp -t codebook-drive-said); typist=; trap 'rm -f "$bundle" "$said"; [ -z "$typist" ] || { kill $typist; wait $typist; } 2>/dev/null || :' EXIT
COPYFILE_DISABLE=1 tar --exclude '.env*' --exclude node_modules --exclude .next -czf "$bundle" -C "$here" client.mjs history.mjs drive.mjs drive-extension.mjs make-app.sh apps scenarios
cua sb cp "$bundle" "$vm:/tmp/codebook-drive.tgz" >/dev/null
cua sb exec --timeout 280 "$vm" -- "mkdir -p ~/qa/drive && tar -xzf /tmp/codebook-drive.tgz -C ~/qa/drive && rm /tmp/codebook-drive.tgz && bash ~/qa/drive/make-app.sh $application"
# A run waits until the learner's window stands in front. Starting the server again where it runs changes nothing.
# A cold editor takes keys long before it knows its commands, and what is typed then lands in a file: the extension host has to stand for a while first.
"$here/../qa-vm/vm.sh" "sh:zsh -lic \"$open ~/trials/drive/$application\" >/dev/null 2>&1; for i in \$(seq 60); do pgrep -f '$app.app/.*Plugin' >/dev/null && break; sleep 1; done; for i in \$(seq 60); do [ \"\$(ps -o etime= -p \$(pgrep -nf '$app.app/.*Plugin') | tr -dc 0-9)\" -gt 12 ] && break; sleep 1; done; sleep 2" "app:$app" wait:3 ${RELOAD:+"pal:Developer: Reload Window" wait:9} "pal:Codebook: Start Agent Server" wait:4
# The value is typed once the run says that the box stands there, and never into whatever else is in front.
if [ -n "${TYPE:-}" ]; then
  # The sign is this run's own, and whoever waits for it ends with the run: a value never goes into the box of the next one.
  asks=/tmp/codebook-drive-asks-$(uuidgen)
  (while ! cua sb exec "$vm" -- "test -f $asks" >/dev/null 2>&1; do sleep 1; done; "$here/../qa-vm/vm.sh" wait:2 "type:$TYPE" key:enter >/dev/null 2>&1) & typist=$!
fi
set +e
cua sb exec --timeout 285 "$vm" -- "set -o pipefail; export PATH=~/tools/node/bin:\$PATH; cd ~/trials/drive/$application; PRINT=${PRINT:-} EXPLAIN=${EXPLAIN:-} HOLD_MS=${HOLD_MS:-} ASKS=${asks:-} TURBOPACK=${TURBOPACK:-} node ~/qa/drive/$drive ~/qa/drive/scenarios/$scenario.mjs $editor 2>&1 | cut -c1-1800" | tee "$said"
result=${PIPESTATUS[0]}; set -e
# The newest replay stands first in the list, and that is this run's when it kept one. A drive of an extension says whether it did.
if [ "$drive" = drive-extension.mjs ] && ! grep -q ' KEPT sealed ' "$said"; then LOOK=; fi
[ -z "${LOOK:-}" ] || "$here/../qa-vm/vm.sh" "app:$app" "pal:Codebook: Open Saved Replay" wait:4 key:enter wait:5 shot:1200
exit $result
