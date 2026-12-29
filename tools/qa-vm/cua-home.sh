#!/bin/bash
# cua-home.sh: prints a CUA_HOME for Codebook's work in the machine $QA_VM and makes it when it is missing.
#
# `cua do` keeps one target machine for the whole Mac, in do_target.json: two sessions that use it send keys into each other's machine.
# Everything in the folder links to ~/.cua, only the target is separate; so each machine has a folder of its own.
set -eu
home=${XDG_STATE_HOME:-$HOME/.local/state}/codebook/qa-vm/cua-home-$(tr -c "[:alnum:]\n-" - <<< "${QA_VM:-local:codebook-qa}"); mkdir -p "$home"
for entry in "$HOME"/.cua/*; do
  name=$(basename "$entry")
  [ ! -e "$entry" ] || [ "$name" = do_target.json ] || [ -e "$home/$name" ] || ln -sfn "$entry" "$home/$name"
done
echo "$home"
