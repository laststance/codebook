#!/bin/bash
# vm.sh <step>...: drives the macOS QA machine (AGENTS.md, Native QA), several inputs in one call.
#   app:<name>      brings an app to the front; pal, type and paste then go to that app only
#   pal:<command>   runs a command of the editor's palette
#   type:<text>  paste:<text>  key:<key>  hot:<a+b>
#   click:<x,y>  drag:<x1,y1,x2,y2>  scroll:<up|down>[,<amount>]      in pixels of the 1920-pixel screen
#   wait:<seconds>  sh:<shell line in the machine>
#   shot:<width>[:x,y,w,h]   prints the path of a reduced picture on this Mac (a 1200-pixel shot: its pixels × 1.6 are click pixels)
#   evid:<name>     keeps a full picture in the machine, in ~/qa/evidence-$EV; download it before the machine is cleaned
# QA_VM names the machine (local:codebook-qa by default).
set -u
[ $# -gt 0 ] || { sed -n '2,11p' "$0"; exit 2; }
vm=${QA_VM:-local:codebook-qa}; state=${XDG_STATE_HOME:-$HOME/.local/state}/codebook/qa-vm; mkdir -p "$state/shots"
export CUA_HOME; CUA_HOME="$("$(dirname "$0")/cua-home.sh")"
# Without it the keys would go to the machine that was the target before.
cua do switch "$vm" >/dev/null 2>&1 || { echo "STOP: $vm cannot be reached (cua sb ls)"; exit 3; }
# After an input that failed, the next one would go somewhere nobody meant.
act() { local answer; answer=$(cua do --no-record "$@" 2>&1) || { echo "STOP: $1 failed: $(tail -3 <<< "$answer")"; exit 3; }; }
front=
# Another app can come to the front between two steps: a palette command would then go there.
hold() {
  [ -z "$front" ] && return
  for _ in 1 2 3; do
    cua sb exec "$vm" -- 'lsappinfo info -only name $(lsappinfo front)' 2>/dev/null | grep -qi "\"${front#Visual Studio }\"" && return
    cua sb exec "$vm" -- "open -a '$front'" >/dev/null 2>&1; sleep 1
  done
  echo "STOP: $front does not stay in front"; exit 3
}
for step in "$@"; do
  kind=${step%%:*}; value=${step#*:}
  case $kind in pal|type|paste) hold;; esac
  case $kind in
    app) cua sb exec "$vm" -- "open -a '$value'" >/dev/null 2>&1; front=$value; sleep 1;;
    pal) act hotkey cmd+shift+p; sleep 0.8; act type "$value"; sleep 1; act key enter; sleep 0.6;;
    type) act type "$value";;
    # Typing loses characters of a long or Japanese text; the machine's clipboard does not.
    paste) printf '%s' "$value" > "$state/paste.txt"; cua sb cp "$state/paste.txt" "$vm:/tmp/paste.txt" >/dev/null 2>&1; rm "$state/paste.txt"
      cua sb exec "$vm" -- 'LANG=en_US.UTF-8 pbcopy < /tmp/paste.txt && rm /tmp/paste.txt' >/dev/null 2>&1 || { echo "STOP: the text did not reach the machine's clipboard"; exit 3; }
      act hotkey cmd+v;;
    key) act key "$value";;
    hot) act hotkey "$value";;
    click) act click ${value/,/ };;
    drag) IFS=, read -r x1 y1 x2 y2 <<< "$value"; act drag "$x1" "$y1" "$x2" "$y2";;
    scroll) act scroll ${value/,/ };;
    wait) sleep "$value";;
    sh) cua sb exec "$vm" -- "$value";;
    evid) cua sb exec "$vm" -- "mkdir -p ~/qa/evidence-${EV:?set EV to the cycle, for example c204} && screencapture -x ~/qa/evidence-$EV/$value.png" >/dev/null 2>&1;;
    shot) width=${value%%:*}; region=${value#*:}; [ "$region" = "$value" ] && region=; name=shot-$(date +%H%M%S)
      # A busy machine can lose the picture or its copy: one more try, and never the path of a picture that is not there.
      for try in 1 2; do
        cua sb exec "$vm" -- "screencapture -x ${region:+-R$region} /tmp/$name.png && sips -s format jpeg -s formatOptions 70 -Z $width /tmp/$name.png --out /tmp/$name.jpg >/dev/null; rm /tmp/$name.png" >/dev/null 2>&1
        cua sb cp "$vm:/tmp/$name.jpg" "$state/shots/$name.jpg" >/dev/null 2>&1; cua sb exec "$vm" -- "rm /tmp/$name.jpg" >/dev/null 2>&1
        [ ! -s "$state/shots/$name.jpg" ] || break
      done
      [ -s "$state/shots/$name.jpg" ] || { echo "STOP: no picture came from the machine"; exit 3; }
      echo "$state/shots/$name.jpg";;
    *) echo "unknown step: $step"; exit 2;;
  esac
done
