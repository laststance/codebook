#!/bin/bash
marker="$1"
trap 'echo "cleanup $?" >> "$marker"' EXIT
make() {
  echo in # @stop
}
value=$(make)
echo "value $value"
printf 'a\nb\n' | while read -r l; do
  echo "$l" # @pipe
done
sleep 5 # @sleep
echo finished
