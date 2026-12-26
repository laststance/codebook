#!/bin/bash
on_err() {
  echo "err line $1 cmd [$2]" # @stop
}
trap 'on_err $LINENO "$BASH_COMMAND"' ERR
inner() { false; echo "inner after"; }
inner
false # @stop
echo "after $?"
( false ); echo sub
