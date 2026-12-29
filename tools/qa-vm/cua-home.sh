#!/bin/bash
# cua-home.sh: prints a CUA_HOME of Codebook's own and makes it when it is missing.
#
# `cua do` keeps one target machine for the whole Mac, in do_target.json: two sessions that use it send keys into each other's machine.
# Everything in the folder links to ~/.cua, only the target is separate.
set -eu
home=${XDG_STATE_HOME:-$HOME/.local/state}/codebook/qa-vm/cua-home; mkdir -p "$home"
for entry in "$HOME"/.cua/*; do
  name=$(basename "$entry")
  [ "$name" = do_target.json ] || [ -e "$home/$name" ] || ln -sfn "$entry" "$home/$name"
done
echo "$home"
