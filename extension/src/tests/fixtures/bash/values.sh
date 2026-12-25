#!/bin/bash
export EXPORTED_NAME="exported value"
export API_TOKEN="hunter2-global"
readonly LIMIT=10
GLOBAL_LIST=("g one" "g two")
outer() {
  local caller_only="from outer" shadow="outer shadow"
  inner "first arg" $'second\narg' "" 'quote " and '\'' and $(date)'
}
inner() {
  local quoted='it'\''s "q" $HOME `x`' newline=$'line1\nline2\n' empty="" unset_one japanese="日本語 → ok" shadow="inner shadow"
  local password="hunter2-local" fake=$'x\nnot_a_local=1\ndeclare -- also_not="1"'
  local -i number=42
  local -a list; list=("a b" $'c\nd=1' "" "日本"); list[9]="sparse"
  local -r fixed="readonly local"
  (exit 3) | true | (exit 7)
  if ((${BASH_VERSINFO[0]} >= 4)); then local -A map=([key one]="v 1" ["k]2"]=$'v\n2'); fi
  echo "ok" # @stop
}
outer
