#!/bin/bash
exec 9> >(cat)
echo "to nine" >&9 # @stop
exec 9>&-
sleep 0.2
exec 3<<< "here string"
read -r line <&3 # @stop
echo "got [$line]"
exec 3<&-
exec 2>&1
echo "err to out" >&2 # @stop
exec /bin/echo "replaced by echo" # @stop
echo never
