#!/bin/bash
work=$(mktemp -d)
cleanup() {
  local status=$?
  rm -rf "$work" # @stop
  echo "cleaned $status"
}
trap cleanup EXIT
trap 'echo usr1; echo after' USR1
kill -USR1 $$
echo working
exit 6
