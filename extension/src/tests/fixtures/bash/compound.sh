#!/bin/bash
n=2
if [[ $n -gt 1 ]]; then # @stop
  echo "big"
elif (( n == 1 )); then
  echo "one"
fi
for w in a b; do # @stop
  case "$w" in # @stop
    a) echo "is a" ;; # @stop
    *) echo "other" ;;
  esac
done
(( n += 3 )) # @stop
echo one \
  two \
  three
cat <<TEXT # @x
n is $n
TEXT
list=( x
  y
  z ) # @end
echo "${#list[@]}"
