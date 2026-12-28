#!/bin/bash
# a function named trap in front of the builtin, as a script can declare one
trap() { echo "own trap: $*"; builtin trap "$@"; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"; echo gone' EXIT
echo work # @stop
