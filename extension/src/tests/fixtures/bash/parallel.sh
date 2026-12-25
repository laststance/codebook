#!/bin/bash
job() {
  local id="$1"
  echo "job $id" > "$2/$id" # @stop
}
d=$(mktemp -d)
job a "$d" & job b "$d" & job c "$d" &
wait
cat "$d"/a "$d"/b "$d"/c
rm -rf "$d"
