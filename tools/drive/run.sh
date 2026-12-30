#!/bin/bash
# run.sh <scenario> [Code|Cursor|Devin]: drives one scenario of scenarios/ with the build that the QA machine's editor has installed.
# run.sh --prepare [Code|Cursor|Devin]: once per editor, trusts ~/trials/drive, which holds these made-up applications alone.
#
# TYPE=<text> types that into the box with which a scenario of typed values asks the learner.
# It copies the client, the scenario and the made-up applications into the machine, makes the application when it is missing or renews its files, opens
# it in the editor and runs. The last line and the exit code say whether the run went as the scenario is written. RELOAD=1 reloads
# the window first, which a newly installed build needs. PRINT, EXPLAIN and HOLD_MS go to drive.mjs or drive-extension.mjs. Install a build with tools/qa-vm/install-build.sh; read a run's journal there with ~/qa/scripts/read-run.py.
set -eu
[ $# -gt 0 ] || { sed -n '2,9p' "$0"; ls "$(dirname "$0")/scenarios"; exit 2; }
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
application=$(sed -n "s/^  application: '\(.*\)',$/\1/p" "$here/scenarios/$scenario.mjs")
bundle=$(mktemp -t codebook-drive); trap 'rm -f "$bundle"' EXIT
COPYFILE_DISABLE=1 tar --exclude '.env*' --exclude node_modules --exclude .next -czf "$bundle" -C "$here" client.mjs drive.mjs drive-extension.mjs make-app.sh apps scenarios
cua sb cp "$bundle" "$vm:/tmp/codebook-drive.tgz" >/dev/null
cua sb exec --timeout 280 "$vm" -- "mkdir -p ~/qa/drive && tar -xzf /tmp/codebook-drive.tgz -C ~/qa/drive && rm /tmp/codebook-drive.tgz && bash ~/qa/drive/make-app.sh $application"
# A run waits until the learner's window stands in front. Starting the server again where it runs changes nothing.
"$here/../qa-vm/vm.sh" "sh:zsh -lic \"$open ~/trials/drive/$application\" >/dev/null 2>&1; sleep 3" "app:$app" wait:3 ${RELOAD:+"pal:Developer: Reload Window" wait:9} "pal:Codebook: Start Agent Server" wait:4
# The value is typed once the run says that the box stands there, and never into whatever else is in front.
if [ -n "${TYPE:-}" ]; then
  # Taken away before the run starts: a watcher that did it at its own start could take away the sign of this run.
  cua sb exec "$vm" -- 'rm -f /tmp/codebook-drive-asks' >/dev/null 2>&1
  (cua sb exec --timeout 200 "$vm" -- 'for i in $(seq 1 180); do [ -f /tmp/codebook-drive-asks ] && exit 0; sleep 1; done; exit 1' >/dev/null 2>&1 && "$here/../qa-vm/vm.sh" wait:2 "type:$TYPE" key:enter >/dev/null 2>&1 &)
fi
cua sb exec --timeout 285 "$vm" -- "set -o pipefail; export PATH=~/tools/node/bin:\$PATH; cd ~/trials/drive/$application; PRINT=${PRINT:-} EXPLAIN=${EXPLAIN:-} HOLD_MS=${HOLD_MS:-} node ~/qa/drive/$drive ~/qa/drive/scenarios/$scenario.mjs $editor 2>&1 | cut -c1-1800"
