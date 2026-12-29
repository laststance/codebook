# setup.sh <node version> <all | part…>: runs in the QA machine. Called by setup-guest.sh; ends with the line `END <failures>`.
# APPLICATIONS names another folder to install into, to try the script on a machine that has everything.
set -u
node_version=$1; shift; parts=" $* "; [ "$parts" = " all " ] && parts=" node vscode cursor devin chrome obs settings "
work=$(mktemp -d); failures=0; applications=${APPLICATIONS:-/Applications}
# Installs one application from its maker's own address, after the checks macOS makes itself; one that stands there is left alone.
app() { # name of the .app, Apple team id of its maker, address
  local name=$1 team=$2 address=$3 file folder found
  [ -d "$applications/$name.app" ] && { echo "$name: there"; return; }
  file="$work/$name.download"; folder="$work/$name"; mkdir -p "$folder"
  curl -sSfL -o "$file" "$address" || { echo "$name: download failed"; return 1; }
  if hdiutil attach -quiet -nobrowse -readonly -mountpoint "$folder/disk" "$file" 2>/dev/null; then found=$(ls -d "$folder"/disk/*.app | head -1)
  else ditto -x -k "$file" "$folder/files" && found=$(ls -d "$folder"/files/*.app | head -1); fi
  codesign -dv "$found" 2>&1 | grep -q "TeamIdentifier=$team" && spctl -a "$found" 2>/dev/null || { echo "$name: the signature is not its maker's"; return 1; }
  # A copy that broke off would count as installed the next time.
  ditto "$found" "$applications/$name.app" || { rm -rf "$applications/$name.app"; echo "$name: not copied"; return 1; }
  [ -d "$folder/disk" ] && hdiutil detach -quiet "$folder/disk"
  rm -f "$file"; echo "$name: installed $(defaults read "$applications/$name.app/Contents/Info" CFBundleShortVersionString)"
}
part() { case "$parts" in *" $1 "*) shift; "$@" || failures=$((failures + 1));; esac; }
node_and_pnpm() {
  [ "$(~/tools/node/bin/node -v 2>/dev/null)" = "v$node_version" ] || {
    mkdir -p ~/tools/node && curl -sSfL "https://nodejs.org/dist/v$node_version/node-v$node_version-darwin-arm64.tar.gz" | tar xz -C ~/tools/node --strip-components 1 || return 1; }
  ~/tools/node/bin/npm ls -g pnpm >/dev/null 2>&1 || PATH=~/tools/node/bin:$PATH ~/tools/node/bin/npm install -g pnpm yarn >/dev/null 2>&1
  for file in ~/.zprofile ~/.zshrc ~/.bash_profile; do grep -qs 'tools/node/bin' "$file" || echo 'export PATH="$HOME/tools/node/bin:$PATH"' >> "$file"; done
  echo "node $(~/tools/node/bin/node -v), pnpm $(PATH=~/tools/node/bin:$PATH ~/tools/node/bin/pnpm -v)"
}
# Merges the settings a native check expects; a setting that is there already is kept.
merge() { ~/tools/node/bin/node -e '
  const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs"), { dirname } = require("node:path")
  const [file, wanted] = process.argv.slice(1); mkdirSync(dirname(file), { recursive: true })
  const now = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}
  writeFileSync(file, JSON.stringify({ ...JSON.parse(wanted), ...now }, null, 2)); console.log("settings:", file.replace(process.env.HOME, "~"))' "$1" "$2"; }
# The folder of one VS Code profile: the others belong to somebody else.
profile_folder() { ~/tools/node/bin/node -p '
  const profiles = JSON.parse(require("node:fs").readFileSync(process.env.HOME + "/Library/Application Support/Code/User/globalStorage/storage.json", "utf8")).userDataProfiles ?? []
  profiles.find(({ name }) => name === process.argv[1])?.location ?? ""' "$1" 2>/dev/null; }
settings() {
  local support="$HOME/Library/Application Support" code="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" profile="${QA_PROFILE:-Codebook QA 0191}"
  local common="\"codebook.nodeExecutable\":\"$HOME/tools/node/bin/node\",\"security.workspace.trust.startupPrompt\":\"never\",\"extensions.autoUpdate\":false,\"window.autoDetectColorScheme\":false"
  mkdir -p ~/bin ~/trials && ln -sf "$code" ~/bin/code; grep -qs 'HOME/bin' ~/.zshrc || echo 'export PATH="$HOME/bin:$PATH"' >> ~/.zshrc
  merge "$support/Cursor/User/settings.json" "{$common,\"workbench.colorTheme\":\"Cursor Dark\"}"
  merge "$support/Devin/User/settings.json" "{$common}"
  # VS Code makes a profile and its folder when a window opens with it.
  local folder; folder=$(profile_folder "$profile")
  [ -n "$folder" ] || { "$code" --profile "$profile" ~/trials
    for _ in $(seq 30); do sleep 2; folder=$(profile_folder "$profile"); [ -n "$folder" ] && break; done; }
  [ -n "$folder" ] || { echo "VS Code made no profile $profile"; return 1; }
  merge "$support/Code/User/profiles/$folder/settings.json" '{"chat.permissions.default":"autoApprove","chat.defaultToCopilotHarness":false,"chat.editor.preferCopilotHarness":false,"update.mode":"default","workbench.startupEditor":"none","extensions.ignoreRecommendations":true,"telemetry.telemetryLevel":"off","window.autoDetectColorScheme":false,"window.autoDetectHighContrast":false,"workbench.colorTheme":"Dark Modern"}'
}
part node node_and_pnpm
part vscode app "Visual Studio Code" UBF8T346G9 https://update.code.visualstudio.com/latest/darwin-arm64/stable
part cursor app "Grok Build" VDXQ22DGB9 https://api2.cursor.sh/updates/download/golden/darwin-arm64/cursor/latest
part devin app Devin 83Z2LHX6XW "$(curl -sSf https://windsurf-stable.codeium.com/api/update/darwin-arm64/stable/latest | grep -oE 'https://[^"]*\.zip' | head -1)"
part chrome app "Google Chrome" EQHXZ8M8AV https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg
part obs app OBS 2MMRE5MTB8 "$(curl -sSf https://api.github.com/repos/obsproject/obs-studio/releases/latest | grep -oE 'https://[^"]*macOS-Apple\.dmg' | head -1)"
part settings settings
rm -rf "$work"; echo "END $failures"
