# install.sh <vsix>: runs in the QA machine and installs one build in every editor that stands there. Called by install-build.sh.
file=$1; shasum -a 256 "$file" | cut -c1-16; export PATH="$HOME/tools/node/bin:$PATH"
failures=0
put() { # name, command line tool, further arguments
  local name=$1 tool=$2; shift 2
  [ -x "$tool" ] || { echo "$name: not installed"; return; }
  local answer; answer=$("$tool" "$@" --install-extension "$file" --force 2>&1) || failures=$((failures + 1))
  echo "$name: $(tail -1 <<< "$answer" | cut -c1-120)"
}
put "VS Code" "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --profile "$QA_PROFILE"
# Cursor's application was renamed; the folder of its tool was not.
for app in "Grok Build" Cursor; do [ -d "/Applications/$app.app" ] && put Cursor "/Applications/$app.app/Contents/Resources/app/bin/cursor"; done
put "Devin Desktop" /Applications/Devin.app/Contents/Resources/app/bin/devin-desktop
# Which build each editor holds now.
for folder in .vscode .cursor .devin; do
  for build in "$HOME/$folder"/extensions/laststance.codebook-*/dist/build.json; do
    [ -f "$build" ] && echo "$folder $(basename "$(dirname "$(dirname "$build")")") $(grep -o '"revision": *"[^"]*"' "$build")"
  done
done
[ $failures -eq 0 ]
