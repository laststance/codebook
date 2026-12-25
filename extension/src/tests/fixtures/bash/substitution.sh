#!/bin/bash
make() {
  local n="$1"
  echo "made $n" # @stop
  echo "note $n" >&2
  return 5
}
value=$(make 7)
echo "status $? value [$value]"
nested="$(echo "outer $(make 8)")"
echo "$nested"
