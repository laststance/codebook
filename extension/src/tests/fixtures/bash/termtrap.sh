#!/bin/bash
on_term() {
  echo "term" # @stop
  exit 143
}
trap on_term TERM
kill -TERM $$
echo never
