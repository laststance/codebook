#!/bin/bash
set -e
ok() { return 0; }
check() { [[ $1 == yes ]] && echo "is yes"; return 0; }
check no
ok # @stop
if false; then echo no; else echo "else"; fi # @stop
x=$(echo sub) # @stop
echo "x $x"
false # @stop
echo never
