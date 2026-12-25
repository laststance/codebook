#!/bin/bash
# as scripts/dw does: a function named trap in front of the builtin
trap() { echo "own trap: $*"; builtin trap "$@"; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"; echo gone' EXIT
echo work # @stop
