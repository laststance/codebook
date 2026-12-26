#!/bin/bash
while IFS=: read -r name value; do
  echo "$name -> $value" # @stop
done <<'DATA'
one:1
two:2
DATA
read -r late || echo "standard input is empty"
