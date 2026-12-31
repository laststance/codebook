#!/bin/bash
# all.sh <log folder> <Code|Cursor|Devin> <scenario> …: drives the scenarios one after the other with run.sh and prints one line for each.
#
# Each begins in a cold editor, since a warm window hides what fails at the first start (COLD= keeps the window open). A scenario may stand
# several times. TURBOPACK, HOLD_MS and LOOK go to run.sh. Exit code: how many did not go as written.
set -u
[ $# -gt 2 ] || { sed -n '2,6p' "$0"; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"; logs=$1; editor=$2; shift 2; vm=${QA_VM:-local:codebook-qa}; failed=0
mkdir -p "$logs"; export CUA_HOME; CUA_HOME="$("$here/../qa-vm/cua-home.sh")"
case $editor in Code) process="Visual Studio Code.app/Contents/MacOS";; Cursor) process="Grok Build.app/Contents/MacOS";; *) process="Devin.app/Contents/MacOS";; esac
number=0
for scenario; do
  number=$((number + 1)); log="$logs/$number-$scenario.log"
  [ -z "${COLD-1}" ] || cua sb exec --timeout 20 "$vm" -- "pkill -f '$process'; sleep 3" >/dev/null 2>&1
  "$here/run.sh" "$scenario" "$editor" > "$log" 2>&1; result=$?
  [ $result = 0 ] && word="as written" || { word="NOT AS WRITTEN"; failed=$((failed + 1)); }
  printf '%-24s %-15s %s pauses  %s\n' "$scenario" "$word" "$(grep -c ' PAUSE ' "$log")" "$(grep -oE '"(bundler|outcome)": ?"[a-z]+"' "$log" | sort -u | tr '\n' ' ')$([ $result = 0 ] || grep -E 'Error|notReached|"reason"' -A1 "$log" | head -3 | tr '\n' ' ' | cut -c1-300)"
done
exit $failed
