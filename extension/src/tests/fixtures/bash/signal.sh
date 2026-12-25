#!/bin/bash
trap 'echo "usr1"' USR1
i=0
while ((i < 2)); do
  i=$((i + 1)) # @stop
  echo "round $i"
done
echo end
