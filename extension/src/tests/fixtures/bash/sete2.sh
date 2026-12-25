#!/bin/bash
set -e
false || echo "status $? ${PIPESTATUS[*]}" # @stop
if false; then :; else
  echo "else $? ${PIPESTATUS[*]}" # @stop
fi
if false | true | false; then :; else
  echo "pipe ${PIPESTATUS[*]}" # @stop
fi
set -o pipefail
if ! false | cat; then echo "pf"; fi
echo end
