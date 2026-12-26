#!/bin/bash
greet() {
  local who="$1" count=0
  count=$((count + 1))
  echo "hello $who $count" # @stop
  return 4
}
greet learner
echo "status $?"
