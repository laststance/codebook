# Codebook's debugger, the half that runs inside the script's own shell (Bash 3.2 and later). BashDebugServer is the other half.
# Bash reads this file through BASH_ENV before the script's first line, so $0, $@ and BASH_SOURCE stay the script's.
# Nothing here may depend on what the script does to its shell: every builtin is called as "builtin x" (a function may have its name), every
# expansion of a variable of Bash's has a default (set -u, unset), and no answer is read through IFS or TMOUT.
# Every report opens one loopback connection of its own on fd 211. A field ends with NUL, which no Bash value can hold, so nothing is quoted.
# A line of Codebook's ends with "/", because read takes characters of IFS off a line's end.

# $_ as the script would find it; set -a (#!/bin/bash -a) would hand the debugger's variables to every program.
__codebook_last=$_ __codebook_exports=''
case $- in *a*) builtin set +a; __codebook_exports=1; builtin export -n __codebook_last __codebook_exports ;; esac
__codebook_port=$CODEBOOK_DEBUG_PORT __codebook_secret=$CODEBOOK_DEBUG_SECRET __codebook_command='' __codebook_end='' __codebook_met=''
# The lines to stop on as "|3|7|", the numbers of the file reports of this shell and its parents, and what stands for "a file was just read".
__codebook_lines='' __codebook_files='' __codebook_handlers='' __codebook_evals='' __codebook_read=never __codebook_at=(0 0 0) __codebook_newline=$'\n'
# A step the learner asked for: how, its number, and the depth, the subshell and the process it began in; empty without one. __codebook_ready
# is the number of the step that may end at the command about to run, or 0; __codebook_started says that this shell was started meanwhile.
__codebook_step=() __codebook_ready=0 __codebook_started=0
# Which process this shell is, for which shell that was found out, and whether it is the script's own.
__codebook_pid='' __codebook_pid_key='' __codebook_is_script=0
# The command texts Codebook was asked about: they never read a file, may always read one, or do so by the value of a variable. What divides
# them holds a part of the secret, so no text of the script can hold another one as a part of itself. The debugger's own subshells begin with
# the one command that is known from the start.
__codebook_key=$__codebook_newline${__codebook_secret:0:8}$__codebook_newline
__codebook_forget() {
  __codebook_never="${__codebook_key}builtin trap - DEBUG$__codebook_key" __codebook_always=$__codebook_key __codebook_by_value=$__codebook_key
}
__codebook_forget
# A Bash process the script starts reads neither this file nor the secret.
builtin unset BASH_ENV CODEBOOK_DEBUG_PORT CODEBOOK_DEBUG_SECRET

# Behind "builtin", an assignment to a local is a word like any other: its value stands in quotes, or Bash divides it at blanks.

# Reads one line of Codebook's. The long time limit stands above TMOUT, which would end the script at a long pause.
__codebook_ask() {
  builtin read -r -t 1000000 __codebook_command <&211 || builtin return 1
  __codebook_command=${__codebook_command%/}
}

# Reports a pause. Called with the script's "$@" by the trap's own text.
__codebook_report() {
  builtin local -i __codebook_n=0
  builtin local __codebook_argument
  __codebook_find_script
  builtin printf 'stop\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0' "$__codebook_secret" "$__codebook_files" "$__codebook_handlers" "$__codebook_evals" "$__codebook_ready" "$__codebook_started" "${BASH_SUBSHELL-0}" "$__codebook_is_script" "$__codebook_status" "$__codebook_line" "$__codebook_text" >&211
  builtin printf '%s\0' "${#__codebook_pipe[@]}" "${__codebook_pipe[@]}" >&211
  builtin printf '%s\0' "$#" "$(($# < 256 ? $# : 256))" >&211
  # Not "${@:1:256}": Bash 3.2 joins that into one word when IFS holds no space.
  for __codebook_argument in "$@"; do
    ((__codebook_n++ < 256)) || builtin break
    builtin printf '%s\0' "$__codebook_argument" >&211
  done
  # Index 0 is this function; the script's frames start at 1. A script can unset FUNCNAME, but not the other two.
  __codebook_n=1
  builtin printf '%s\0' "$((${#BASH_SOURCE[@]} - 1))" >&211
  while ((__codebook_n < ${#BASH_SOURCE[@]})); do
    builtin printf '%s\0' "${FUNCNAME[__codebook_n]-}" "${BASH_SOURCE[__codebook_n]}" "${BASH_LINENO[__codebook_n - 1]}" >&211
    __codebook_n=__codebook_n+1
  done
  builtin printf '%s\0' "$0" "${PWD+set}" "${PWD-}" >&211
  builtin trap -p >&211; builtin printf '\0' >&211
}

# Answers Codebook until the script goes on: 0 when the trap's own text has to list the running function's locals, 1 to go on.
__codebook_serve() {
  while __codebook_ask; do
    case $__codebook_command in
      names)
        builtin compgen -v >&211; builtin printf '\0' >&211
        builtin compgen -e >&211; builtin printf '\0' >&211
        builtin compgen -A arrayvar >&211; builtin printf '\0' >&211 ;;
      'get '*) __codebook_command=${__codebook_command#get }; __codebook_get "${__codebook_command%% *}" "${__codebook_command##* }" ;;
      # The key stands before the name, because it may hold blanks.
      'element '*) __codebook_command=${__codebook_command#element }; __codebook_get "${__codebook_command##* }" e "${__codebook_command% *}" ;;
      # No line may match while the locals are listed, and no step may end there. The next answer sets both again.
      locals) __codebook_lines='' __codebook_read=never __codebook_step=(); builtin return 0 ;;
      'go '*) __codebook_step=() __codebook_lines=${__codebook_command#go }; builtin return 1 ;;
      # The step goes on, because nothing could be shown at this command.
      'again '*) __codebook_lines=${__codebook_command#again }; builtin return 1 ;;
      # "step over 4 |3|7|": how, the number of the step, and the lines.
      'step '*)
        __codebook_find_pid
        __codebook_command=${__codebook_command#step }
        __codebook_step=("${__codebook_command%% *}" 0 "$__codebook_depth" "${BASH_SUBSHELL-0}" "$__codebook_pid")
        __codebook_command=${__codebook_command#* }
        __codebook_step[1]=${__codebook_command%% *} __codebook_lines=${__codebook_command#* }
        builtin return 1 ;;
      end) __codebook_end=asked; builtin return 1 ;;
    esac
  done
  __codebook_end=lost
  builtin return 1
}

# Calls $1 with every row of $2 that is not empty. "read" would fill a variable and take characters of IFS off the row, and the script may have
# made REPLY and IFS read-only. The text is taken in parts, because every cut costs the length of what is cut.
__codebook_each() {
  builtin local __codebook_rest="$2" __codebook_part='' __codebook_row='' __codebook_first=''
  while [[ -n $__codebook_rest ]]; do
    __codebook_part=${__codebook_rest:0:2000} __codebook_rest=${__codebook_rest:2000}
    while [[ $__codebook_part == *"$__codebook_newline"* ]]; do
      __codebook_first=${__codebook_part%%"$__codebook_newline"*}
      __codebook_part=${__codebook_part:$((${#__codebook_first} + 1))}
      __codebook_row=$__codebook_row$__codebook_first
      [[ -z $__codebook_row ]] || "$1" "$__codebook_row"
      __codebook_row=''
    done
    __codebook_row=$__codebook_row$__codebook_part
  done
  [[ -z $__codebook_row ]] || "$1" "$__codebook_row"
}

# Prints "name line file" of one function, under extdebug.
__codebook_print_place() { [[ $1 == __codebook_* ]] || builtin declare -F "$1"; }

# Tells Codebook about the file Bash may just have read, before the next command of the script can change it: the folder, and the name Bash
# gave the file. Inside the file that name is $1. A file that only defines functions has no command of its own to stop on; its name then
# stands with its functions, which extdebug lists.
__codebook_report_file() {
  builtin printf 'file\0%s\0%s\0%s\0' "$__codebook_secret" "$__codebook_files" "$1" >&211
  # As in "locals": no line may match in the subshell. It is one, because pwd in a removed folder makes a later cd complain.
  __codebook_lines=''
  __codebook_command=$(
    {
      builtin trap - DEBUG
      builtin shopt -u nocasematch
      builtin pwd -P; builtin printf '\0'
      [[ -z $1 ]] || builtin exit 0
      builtin shopt -s extdebug
      __codebook_each __codebook_print_place "$(builtin compgen -A function)"
    } >&211
  ) || builtin :
  builtin printf '\0' >&211
  __codebook_ask || { __codebook_end=lost; builtin return 0; }
  case $__codebook_command in
    'read '*)
      __codebook_command=${__codebook_command#read }
      __codebook_files="$__codebook_files ${__codebook_command%% *}" __codebook_lines=${__codebook_command#* } ;;
    *) __codebook_end=asked ;;
  esac
}

# Opens the connection for a file report; the trap's text does it for a pause. $1 is the file Bash stands in now, or empty. Inside a function
# that a command called, which only might have read a file, that name says nothing about a read.
__codebook_tell_file() {
  builtin local __codebook_try=0
  [[ ${FUNCNAME[1]-} == source ]] || builtin set -- ''
  __codebook_met='' __codebook_read=never
  while [[ -z $__codebook_met ]] && ((__codebook_try++ < 50)); do
    { __codebook_met=1; __codebook_report_file "$@"; } 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
  done
  [[ -n $__codebook_met ]] || __codebook_end=lost
}

# Keeps what is known of the command about to run. The lists begin anew when they are long: they are searched before every command whose name
# is not plain, and in Bash 3.2 a search in 30,000 characters costs more than asking again now and then.
__codebook_remember() {
  ((${#__codebook_never} + ${#__codebook_always} + ${#__codebook_by_value} < 8000)) || __codebook_forget
  case $1 in
    never) __codebook_never=$__codebook_key$__codebook_text$__codebook_never ;;
    always) __codebook_always=$__codebook_key$__codebook_text$__codebook_always ;;
    by-value) __codebook_by_value=$__codebook_key$__codebook_text$__codebook_by_value ;;
  esac
}

# Asks Codebook once per text whether the command about to run can read a file, and keeps the answer.
__codebook_ask_reading() {
  builtin local __codebook_try=0
  __codebook_met='' __codebook_command=''
  while [[ -z $__codebook_met ]] && ((__codebook_try++ < 50)); do
    { __codebook_met=1; builtin printf 'command\0%s\0%s\0' "$__codebook_secret" "$__codebook_text" >&211; __codebook_ask || __codebook_command=lost; } 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
  done
  case $__codebook_command in
    # Asked again each time, so each one is noted.
    trap|eval) ;;
    never|always|by-value) __codebook_remember "$__codebook_command" ;;
    end) __codebook_end=asked ;;
    *) __codebook_end=lost ;;
  esac
}

# Notes a trap the script sets. In its handler Bash may go on naming the command the signal came at (Bash 4 and later always, Bash 3.2 for
# EXIT), so nobody sees what the handler reads. A handler for EXIT alone runs when everything else is over.
__codebook_note_trap() {
  case $__codebook_text in
    trap|'trap -p'*|'trap -l'*|'trap - '*|"trap '' "*) ;;
    trap*[[:space:]]EXIT|trap*[[:space:]]0) __codebook_handlers="$__codebook_handlers$__codebook_newline$__codebook_text" ;;
    *) __codebook_handlers="${__codebook_newline}any" ;;
  esac
}

# Whether the command is one assignment and nothing else, which reads no file: name=word, or name="words" without another quote inside. The
# other forms are left to Codebook; these two are most of what a script does in the many subshells that forget the answers.
__codebook_only_assigns() {
  builtin local __codebook_value="${__codebook_text#*=}"
  case ${__codebook_text%%=*} in ''|[0-9]*|*[!A-Za-z0-9_]*) builtin return 1 ;; esac
  case $__codebook_text in *[[:space:]]*) ;; *) builtin return 0 ;; esac
  case $__codebook_value in \"*\") ;; *) builtin return 1 ;; esac
  __codebook_value=${__codebook_value#?}
  case ${__codebook_value%?} in *\"*) builtin return 1 ;; esac
}

# Whether the command about to run can read a file into this shell; $1 and on are the arguments of the running function. A name of plain
# characters says it at once. In doubt the answer is yes: a report too many costs a moment, one too few shows a wrong source.
# It also notes an eval, or a command that can be one: from then on code can run under the line numbers of other code.
__codebook_can_read() {
  case ${__codebook_text%% *} in
    .|source) builtin return 0 ;;
    trap) __codebook_note_trap; builtin return 1 ;;
    eval) __codebook_evals=1; builtin return 1 ;;
    '(('*) builtin return 1 ;;
    builtin|command|*[!][\(A-Za-z0-9_/.:+-]*) ;;
    *) builtin return 1 ;;
  esac
  __codebook_is_unsure "$@" || builtin return 1
  __codebook_evals=1
}

# The same for a command whose name is not plain (a quote, an expansion, an assignment before it): Codebook tells from the text, once per text.
__codebook_is_unsure() {
  builtin local __codebook_name="$__codebook_key$__codebook_text$__codebook_key" __codebook_value='' __codebook_word=''
  case $__codebook_never in *"$__codebook_name"*) builtin return 1 ;; esac
  if __codebook_only_assigns; then __codebook_remember never; builtin return 1; fi
  case $__codebook_always in *"$__codebook_name"*) builtin return 0 ;; esac
  case $__codebook_by_value in
    *"$__codebook_name"*) ;;
    *)
      __codebook_ask_reading
      case $__codebook_command in
        never) builtin return 1 ;;
        trap) __codebook_note_trap; builtin return 1 ;;
        eval) __codebook_evals=1; builtin return 1 ;;
        by-value) ;;
        *) builtin return 0 ;;
      esac ;;
  esac
  # "$name", $name, ${name}, "${name[@]}", ${name:-word}: the value is looked up, never expanded with the rest of the word.
  __codebook_name=${__codebook_text%%[[:space:]]*}
  __codebook_name=${__codebook_name#\"} __codebook_name=${__codebook_name#\$} __codebook_name=${__codebook_name#\{}
  case $__codebook_name in
    [@*]*) __codebook_value=${1-} ;;
    *)
      __codebook_word=${__codebook_name#*:-} __codebook_word=${__codebook_word%%[!A-Za-z0-9_/.+-]*}
      case $__codebook_name in *:-*) ;; *) __codebook_word='' ;; esac
      __codebook_name=${__codebook_name%%[!A-Za-z0-9_]*}
      # Only a name is looked up: anything else would be an error of the script's shell.
      case $__codebook_name in ''|[0-9]*[!0-9]*) builtin return 0 ;; esac
      if builtin test -R "$__codebook_name" 2>/dev/null; then builtin return 0; fi
      __codebook_value=${!__codebook_name-}
      __codebook_value=${__codebook_value:-$__codebook_word} ;;
  esac
  # A script may divide words at other characters than blanks.
  case ${IFS-} in *[A-Za-z0-9_/.:+-]*) builtin return 0 ;; esac
  case $__codebook_value in
    trap) __codebook_note_trap ;;
    eval) __codebook_evals=1 ;;
    ''|.|source|builtin|command|*[!A-Za-z0-9_/.:+-]*) builtin return 0 ;;
  esac
  builtin return 1
}

# Sends one variable: its kind, how many values it has, how many follow, then index, length and value of each, cut to 4,097 characters.
# $1 is the name, checked before eval sees it; $2 is a for an array, s for another variable, e for the one element with the index or key $3,
# which is compared and never evaluated, with test, because [[ ]] takes a for A while the script has nocasematch on. No fork.
# A name reference is sent as the text it refers to: following it would run what stands in its brackets, as in values[i++].
# Under set -e a command that fails inside "builtin eval" ends the script even in a condition (Bash 5.3), so none may fail there.
__codebook_get() {
  builtin local __codebook_index='' __codebook_left=256 __codebook_value='' __codebook_kind=text
  case $1 in ''|[0-9]*|*[!A-Za-z0-9_]*) builtin printf 'refused\0000\0000\0' >&211; builtin return ;; esac
  if builtin test -R "$1"; then
    builtin eval "__codebook_value=\${!$1}"
    __codebook_kind=reference
  elif [[ $2 == a ]]; then
    builtin eval "builtin printf 'array\\0%s\\0%s\\0' \"\${#$1[@]}\" \"\$((\${#$1[@]} < 256 ? \${#$1[@]} : 256))\" >&211 || builtin :
      ((\${#$1[@]} == 0)) || for __codebook_index in \"\${!$1[@]}\"; do
        ((__codebook_left-- > 0)) || builtin break
        __codebook_value=\${$1[\$__codebook_index]}
        builtin printf '%s\\0' \"\$__codebook_index\" \"\${#__codebook_value}\" \"\${__codebook_value:0:4097}\" >&211 || builtin :
      done"
    builtin return
  elif [[ $2 == e ]]; then
    __codebook_kind=unset
    builtin eval "((\${#$1[@]} == 0)) || for __codebook_index in \"\${!$1[@]}\"; do
        builtin test \"\$__codebook_index\" = \"\$3\" || builtin continue
        __codebook_value=\${$1[\$__codebook_index]} __codebook_kind=text
        builtin break
      done"
  else
    builtin eval "__codebook_index=\${$1+x}"
    if [[ -n $__codebook_index ]]; then __codebook_value=${!1}; else __codebook_kind=unset; fi
  fi
  if [[ $__codebook_kind == unset ]]; then
    builtin printf 'unset\0000\0000\0' >&211
  else
    builtin printf '%s\0001\0001\0\0%s\0%s\0' "$__codebook_kind" "${#__codebook_value}" "${__codebook_value:0:4097}" >&211
  fi
}

# Prints the name of one row of what "local" prints; __codebook_open keeps, from row to row, whether an array is still open.
__codebook_print_name() {
  builtin local __codebook_item="$1"
  # Bash 3.2 writes an array value that holds a line break on several rows; the array ends with a quote and a bracket.
  if [[ -n $__codebook_open ]]; then
    case $__codebook_item in
      *'\\")'|*'\\")'"'") __codebook_open='' ;;
      *'\")'|*'\")'"'") ;;
      *'")'|*'")'"'") __codebook_open='' ;;
    esac
    builtin return 0
  fi
  case $__codebook_item in 'declare -'*) __codebook_item=${__codebook_item#declare -* } ;; esac
  case $__codebook_item in *'=('*')'|*"='("*")'") ;; *'=('*|*"='("*) __codebook_open=1 ;; esac
  __codebook_item=${__codebook_item%%=*}
  case $__codebook_item in ''|[0-9]*|*[!A-Za-z0-9_]*|__codebook_*) ;; *) builtin printf '%s\n' "$__codebook_item" ;; esac
}

# Keeps the names of a list of variables as "local" prints it, one per row. No value passes.
__codebook_names_only() {
  builtin local __codebook_open=''
  __codebook_each __codebook_print_name "$1"
}

# Empties one variable; a readonly one keeps its value. So does a name reference: what is assigned to it goes where it refers to, and that is
# worked out by running it.
__codebook_empty() {
  case $1 in
    __codebook_*|BASH*|FUNCNAME|GROUPS|DIRSTACK|PIPESTATUS|SHELLOPTS|LC_*|LANG|IFS|_|RANDOM|SRANDOM|SECONDS|EPOCH*|LINENO|HISTCMD) builtin return 0 ;;
  esac
  builtin test -R "$1" || builtin printf -v "$1" %s '' || builtin :
}

# Whether the array $1 can be written. An attempt to empty a readonly one ends the shell, and printf -v tells of a failure only in newer
# versions of Bash. Its first element shows it: one of the two digits is not what stood there.
__codebook_is_writable() {
  builtin printf -v "$1" %s 7 || builtin :
  [[ ${!1-} == 7 ]] || builtin return 1
  builtin printf -v "$1" %s 8 || builtin :
  [[ ${!1-} == 8 ]]
}
__codebook_empty_array() {
  case $1 in __codebook_*|BASH*|FUNCNAME|GROUPS|DIRSTACK|PIPESTATUS) builtin return 0 ;; esac
  if __codebook_is_writable "$1"; then builtin eval "$1=()"; fi
}

# Empties every variable of the subshell it runs in, so that a value cannot look like a name in the list "local" prints.
__codebook_blank() {
  builtin set +eu
  __codebook_each __codebook_empty "$(builtin compgen -v)"
  __codebook_each __codebook_empty_array "$(builtin compgen -A arrayvar)"
}

# Says in __codebook_pid which process this shell is. Bash 3.2 has no BASHPID, but a program can tell who started it. That costs a
# process, so the answer is kept for as long as BASH_SUBSHELL and $! stay the same: a shell that another one starts begins with a new number in
# one of them, that of a <( ... ) with its own in $!. The script's own shell needs no program before it starts something in the background.
__codebook_find_pid() {
  builtin local __codebook_background=''
  case ${BASH_VERSINFO[0]} in 3) ;; *) __codebook_pid=${BASHPID-}; builtin return 0 ;; esac
  # Under set -u even "${!-}" is an error of the script's shell while there is no such process.
  case $- in
    *u*) builtin set +u; __codebook_background=$!; builtin set -u ;;
    *) __codebook_background=$! ;;
  esac
  __codebook_background="${BASH_SUBSHELL-unset} $__codebook_background"
  case $__codebook_background in
    '0 ') __codebook_pid=$$ ;;
    unset*) __codebook_pid='' ;;
    "$__codebook_pid_key") ;;
    *) __codebook_pid='' ;;
  esac
  __codebook_pid_key=$__codebook_background
  [[ -n $__codebook_pid ]] || __codebook_pid=$(builtin exec /bin/sh -c 'echo "$PPID"' 2>/dev/null) || builtin :
}

# Says in __codebook_is_script whether this is the script's own shell, which ends the script when it exits, or one it started. Bash 3.2 leaves
# BASH_SUBSHELL at 0 in the shell of a <( ... ), but its process is another one. Without an answer it is not the script's: Codebook then ends the
# script by a signal, which is never too little.
__codebook_find_script() {
  __codebook_is_script=0
  ((${BASH_SUBSHELL-0} == 0)) || builtin return 0
  __codebook_find_pid
  [[ $__codebook_pid != "$$" ]] || __codebook_is_script=1
}

# Says in __codebook_ready whether the step can end at the command about to run: "into" at any one, "over" at none in a function that was
# called meanwhile, "out" only behind the function or file it began in. The last two stay in their own shell: one that was started meanwhile
# (a subshell, a part of a pipeline) forgets the step. BASH_SUBSHELL tells such a one apart, but not <( ... ) in Bash 3.2; the process does.
__codebook_find_step() {
  __codebook_started=1
  if ((${BASH_SUBSHELL-0} == __codebook_step[3])); then
    case ${__codebook_step[0]} in
      over) ((__codebook_depth <= __codebook_step[2])) || builtin return 0 ;;
      out) ((__codebook_depth < __codebook_step[2])) || builtin return 0 ;;
    esac
    __codebook_find_pid
    [[ $__codebook_pid != "${__codebook_step[4]}" ]] || __codebook_started=0
  fi
  if [[ $__codebook_started == 1 && ${__codebook_step[0]} != into ]]; then __codebook_step=()
  else __codebook_ready=${__codebook_step[1]}; fi
}

# Ends the script at line $1, because Codebook asked for it or does not answer: it never goes on unwatched. Its EXIT trap runs.
# It stands outside the connection's redirections, so the EXIT trap writes where the script writes.
__codebook_stop_script() {
  builtin trap - DEBUG
  if [[ $__codebook_end != asked ]]; then
    builtin printf 'Codebook ended the script at line %s: its debugger did not answer.\n' "$1" >&2
    # A subshell that exits ends only itself. The whole process group gets the signal, as at a stop: Bash runs a trap for it only once the
    # program it waits for is over.
    __codebook_find_script
    [[ $__codebook_is_script == 1 ]] || builtin kill -TERM -- "-$$" || builtin :
  fi
  builtin exit 143
}

# The pause at a line Codebook asked for, unless it paused there already. connect() is tried again: a child that ends meanwhile interrupts it
# (SIGCHLD), and that pause would be lost. This is no function, because only a text run by the trap itself can ask "local" for the running
# function's locals. Bash 5 runs the trap in that subshell too, so it goes there at once: else the debugger asks about its own commands. The
# subshell is a command substitution, never a ( ... ): that one joins the pipeline which Bash 3.2 may be building here, and Bash then waits for
# the whole pipeline, also for a member that waits for its own pause.
__codebook_pause='
# Bash 3.2 asks for every command of a pipeline in the shell that builds it. An equal command that follows on the same line at once stands in
# the same pipeline: the line has paused.
((__codebook_at[0] == __codebook_at[1] + 1 && __codebook_line == __codebook_at[2])) || __codebook_seen=$__codebook_key
if [[ $__codebook_seen != *"$__codebook_key$__codebook_text$__codebook_key"* ]]; then
  __codebook_met="" __codebook_try=0
  while [[ -z $__codebook_met ]] && ((__codebook_try++ < 50)); do
    { __codebook_met=1; __codebook_report "$@"; while __codebook_serve; do __codebook_command=$( { builtin trap - DEBUG; builtin shopt -u nocasematch; __codebook_blank; __codebook_names_only "$(builtin local)"; builtin printf "\0"; } >&211 ) || builtin :; done; } 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
  done
  [[ -n $__codebook_met ]] || __codebook_end=lost
fi
__codebook_at[1]=${__codebook_at[0]} __codebook_at[2]=$__codebook_line __codebook_seen=$__codebook_seen$__codebook_text$__codebook_key'

# set -a in the script marks what the texts assign; a program the script starts must not see it.
__codebook_hide() {
  builtin export -n __codebook_status __codebook_last __codebook_line __codebook_text __codebook_pipe __codebook_met __codebook_try __codebook_codes __codebook_depth __codebook_read __codebook_seen __codebook_reader __codebook_end __codebook_command __codebook_lines __codebook_files __codebook_handlers __codebook_evals __codebook_ready __codebook_started __codebook_pid __codebook_pid_key __codebook_is_script __codebook_never __codebook_always __codebook_by_value
}

# What the trap does at a command it stops for. Its first command keeps what every later command changes.
__codebook_work='__codebook_status=$? __codebook_last=$_ __codebook_line=${LINENO-} __codebook_text=${BASH_COMMAND-} __codebook_pipe=("${PIPESTATUS[@]}") __codebook_depth=${#BASH_SOURCE[@]}
# A script may unset LINENO, or keep something of its own in it: no line is known then.
case $__codebook_line in ""|*[!0-9]*|??????????*) __codebook_line=0 ;; esac
# A file may have been read right before this command, which stands inside it or behind it.
if [[ $__codebook_read != "*" ]]; then builtin :
elif ((__codebook_depth > __codebook_reader)); then __codebook_tell_file "${BASH_SOURCE[0]}"
else __codebook_tell_file ""; fi
__codebook_ready=0 __codebook_started=0
[[ -z ${__codebook_step-} ]] || __codebook_find_step
case $__codebook_end$__codebook_lines in
  "|"*"|$__codebook_line|"*|"|$__codebook_line|"*) builtin eval "$__codebook_pause" ;;
  "|"*) [[ $__codebook_ready == 0 ]] || builtin eval "$__codebook_pause" ;;
esac
if [[ -z $__codebook_end ]] && __codebook_can_read "$@"; then __codebook_read="*" __codebook_reader=$__codebook_depth
elif [[ -n ${__codebook_step-} ]]; then __codebook_read="?*"
else __codebook_read=never; fi
[[ -z $__codebook_end ]] || __codebook_stop_script "$__codebook_line"
# The assignments that give PIPESTATUS back.
__codebook_codes="0,PIPESTATUS[0]=${__codebook_pipe[0]}" __codebook_try=1
while ((__codebook_try < ${#__codebook_pipe[@]})); do
  __codebook_codes="$__codebook_codes,PIPESTATUS[$__codebook_try]=${__codebook_pipe[__codebook_try]}" __codebook_try=$((__codebook_try + 1))
done
# No line is left to stop on.
[[ $__codebook_lines != "|" || -n ${__codebook_step-} ]] || builtin trap - DEBUG
case $- in *a*) __codebook_hide ;; esac'

# The trap's own text. Bash reads it anew before every command of the script, so it is short, and most commands end at its tests: a line to
# stop on, a command that may read a file, or, right after such a command and during a step, any command. The command's first word tells: of
# plain characters only, it is the name it says; else Codebook was asked about the text before, or is asked now. The tests are case, not
# [[ ]]: case leaves $?, $_, PIPESTATUS and BASH_REMATCH as they were. The last commands give $_ and, before Bash 5, PIPESTATUS back to the script; Bash itself
# gives $? back. PIPESTATUS keeps what the word of a case assigns to it; every other command would set it anew, and an arithmetic for would
# leave LINENO wrong in Bash 3.2. The counters are an array, which set -a does not hand to other programs: [0] counts the commands in Bash
# 3.2, [1] and [2] keep the number and the line of the last stop.
__codebook_work_and_restore='builtin eval "$__codebook_work"
builtin : "$__codebook_last"
case $(($__codebook_codes)) in *);; esac'
__codebook_trap='case COUNT$__codebook_lines\ ${BASH_COMMAND+${BASH_COMMAND%%\ *}} in *"|${LINENO-}|"*|*" ."|*" source"|*" builtin"|*" command"|*" trap"|*" eval"|$__codebook_read) WORK;;
*\ *[!][\(A-Za-z0-9_/.:+-]*) case $__codebook_never in *"$__codebook_key${BASH_COMMAND-}$__codebook_key"*);; *) WORK;; esac;; esac'
__codebook_trap=${__codebook_trap//WORK/$__codebook_work_and_restore}
case ${BASH_VERSINFO[0]} in
  3) __codebook_trap=${__codebook_trap/COUNT/'$((__codebook_at[0]++))'} ;;
  *) __codebook_trap=${__codebook_trap/COUNT/} ;;
esac

# The first contact waits until every breakpoint is known. Without an answer nothing of the script runs, whatever set -e says.
{
  builtin printf 'hello\0%s\0%s\0' "$__codebook_secret" "$BASH_VERSION" >&211
  __codebook_ask
} 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
case $__codebook_command in 'go '*) __codebook_lines=${__codebook_command#go } ;; *) builtin exit 97 ;; esac

# Sets the trap. Called with $_ as its last argument, so that the script's first line finds it.
__codebook_begin() {
  builtin set -T
  [[ -z $__codebook_exports ]] || builtin set -a
  [[ $__codebook_lines == '|' ]] || builtin trap "$__codebook_trap" DEBUG
}
__codebook_begin "$__codebook_last"
