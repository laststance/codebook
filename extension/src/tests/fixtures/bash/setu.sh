#!/bin/bash
set -u
empty=()
f() {
  local maybe
  echo "args $#" # @stop
  echo "${1:-none} ${empty[@]+x}"
}
f
f "a b"
echo "$missing" # @stop
echo never
