# Puts the pinned Node, the pinned Bun and the Reader DOM tools first in PATH and sets the locale the tests expect.
#   source tools/env.sh        in bash or zsh, from any checkout or worktree
# `node tools/setup.mjs` installs what this file points to.
_codebook_root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
_codebook_node="$(cat "$_codebook_root/.node-version")"; _codebook_bun="$(cat "$_codebook_root/.bun-version")"
export PATH="$_codebook_root/.github/reader-dom/node_modules/.bin:$PATH"
# Later entries win: vite-plus keeps its own copies of Node, setup.mjs downloads one only where vite-plus has none.
for _codebook_bin in "$HOME/.cache/bun-versions/$_codebook_bun/bin" "$HOME/.cache/node-versions/$_codebook_node/bin" "$HOME/.vite-plus/js_runtime/node/$_codebook_node/bin"; do
  if [ -d "$_codebook_bin" ]; then export PATH="$_codebook_bin:$PATH"; fi
done
export VP_NODE_VERSION="$_codebook_node" LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8
unset _codebook_root _codebook_node _codebook_bun _codebook_bin
