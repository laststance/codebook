#!/bin/bash
# ask-codex.sh <question.txt> [folder]: gives Codex a question about a checkout and keeps its answer beside the question.
#
# For the checks AGENTS.md asks of an outside reader (a plan before it is built, the range of a last repair).
# Codex reads the folder (the current checkout by default) and changes nothing. Writes <question>-answer.md and <question>-events.log.
set -u
[ -f "${1:-}" ] || { sed -n '2,5p' "$0"; exit 2; }
root="$(cd "$(dirname "$0")/.." && pwd)"; . "$root/tools/env.sh"
base="${1%.txt}"
codex exec - -C "${2:-$root}" -s read-only -c 'model_reasoning_effort="high"' -c skills.include_instructions=false -o "$base-answer.md" < "$1" > "$base-events.log" 2>&1
status=$?; echo "exit $status, $(wc -c < "$base-answer.md" | tr -d ' ') bytes in $base-answer.md"; exit $status
