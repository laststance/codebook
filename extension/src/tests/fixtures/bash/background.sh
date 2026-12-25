#!/bin/bash
job() {
  sleep 0.1
  echo "job $1" # @stop
}
job one & first=$!
wait "$first"; echo "one ended $?"
( cd / && echo "in $PWD" ) # @stop
diff <(echo a) <(echo b); echo "diff $?" # @stop
