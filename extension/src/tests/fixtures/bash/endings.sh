#!/bin/bash
marker="$1"
cleanup() { echo "cleanup $?" >> "$marker"; }
trap cleanup EXIT
work() {
  local step=1
  echo "work" # @fn
  step=2
  inner_call "$step"
  step=3
}
inner_call() { local got="$1"
  echo "inner $got" # @in
}
work
value=$(echo in; echo sub) # @sub
echo "value $value"
sleep 5 # @sleep
echo finished
