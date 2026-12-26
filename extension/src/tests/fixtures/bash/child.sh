#!/bin/bash
echo "parent" # @stop
/bin/bash "$(dirname "$0")/function.sh"
env | grep -c '^\(BASH_ENV\|CODEBOOK_\)'
echo "end $?"
