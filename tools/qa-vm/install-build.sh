#!/bin/bash
# install-build.sh <first 8 characters of a revision> [folder with the build]: puts a QA build into the machine's editors.
#
# Make the build first: `node extension/scripts/qa-build.mjs` on a clean commit writes artifacts/qa/codebook-<revision>.vsix.
# Then reload each editor window and check the loaded build before a run counts (AGENTS.md, Native QA).
set -eu
[ $# -gt 0 ] || { sed -n '2,5p' "$0"; exit 2; }
vm=${QA_VM:-local:codebook-qa}; here="$(cd "$(dirname "$0")" && pwd)"; name=codebook-$1.vsix
file="${2:-$here/../../artifacts/qa}/$name"; [ -f "$file" ] || { echo "no build at $file"; exit 1; }
export CUA_HOME; CUA_HOME="$("$here/cua-home.sh")"
cua sb exec "$vm" -- 'mkdir -p ~/qa/scripts ~/Downloads/codebook-builds'
cua sb cp "$here/guest/install.sh" "$vm:/Users/lume/qa/scripts/install.sh" >/dev/null
cua sb cp "$file" "$vm:/Users/lume/Downloads/codebook-builds/$name" >/dev/null
shasum -a 256 "$file" | cut -c1-16
cua sb exec --timeout 120 "$vm" -- "QA_PROFILE='${QA_PROFILE:-Codebook QA 0191}' bash ~/qa/scripts/install.sh ~/Downloads/codebook-builds/$name; status=\$?; rm ~/Downloads/codebook-builds/$name; exit \$status"
