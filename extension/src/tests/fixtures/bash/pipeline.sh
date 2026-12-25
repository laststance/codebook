#!/bin/bash
total=0
{ echo 3; echo 4; false; } | while read -r n; do
  total=$((total + n)) # @stop
  echo "sum $total"
done
echo "status ${PIPESTATUS[*]} total $total"
printf 'b\na\n' | sort | { read -r first; echo "first $first"; cat; } # @stop
