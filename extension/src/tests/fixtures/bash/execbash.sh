#!/bin/bash
echo first # @stop
exec /bin/bash "$(dirname "$0")/function.sh"
