#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/lib"
found=$(printf 'a\nb\n' | grep -c .) # @stop
. ./words.sh
say_word "$found"
echo "status ${PIPESTATUS[*]}"
