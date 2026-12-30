#!/bin/bash
written="${BASH_SOURCE[0]}.written"; rm -f "$written"; exec 9> >(cat; : > "$written")
echo "to nine" >&9 # @stop
exec 9>&-
for (( tries = 0; tries < 1500; tries++ )); do [ -e "$written" ] && break; sleep 0.02; done; [ -e "$written" ] || { echo "nothing was written within 30 s" >&2; exit 1; }
exec 3<<< "here string"
read -r line <&3 # @stop
echo "got [$line]"
exec 3<&-
exec 2>&1
echo "err to out" >&2 # @stop
exec /bin/echo "replaced by echo" # @stop
echo never
