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
__codebook_lines='' __codebook_files='' __codebook_handlers='' __codebook_evals='' __codebook_read=never __codebook_newline=$'\n'
# A step the learner asked for: how, its number, and the depth, the subshell and the process it began in; empty without one. __codebook_ready
# is the number of the step that may end at the command about to run, or 0; __codebook_started says that this shell was started meanwhile.
__codebook_step=() __codebook_ready=0 __codebook_started=0
# Which process this shell is, for which shell that was found out, and whether it is the script's own.
__codebook_pid='' __codebook_pid_key='' __codebook_background='' __codebook_is_script=0
# Which handler of the script's runs (see __codebook_find_handler), and whether this subshell has set an EXIT trap of its own.
__codebook_handler='' __codebook_own_exit=''
# What the script's own shell knows of its traps: whether a command that sets one has just run, how the script is ended from outside (see
# __codebook_signal_script), whether it has the debugger's trap for that, and by what the first command of its EXIT trap is found: the line 1
# in Bash 4 and later, the word exit before it in Bash 3.2. No text of the script holds the secret, which stands for no word.
__codebook_new_traps='' __codebook_way=term __codebook_ends_now='' __codebook_idle=never __codebook_exit_word=$__codebook_secret __codebook_may_exit='' __codebook_looks=0
# Whether the trap of a script without a line to stop on is set, and whether the debugger is done with this shell.
__codebook_light='' __codebook_done=''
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
  builtin printf 'stop\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0' "$__codebook_secret" "$__codebook_files" "$__codebook_handlers" "$__codebook_evals" "$__codebook_ready" "$__codebook_started" "$__codebook_is_script" "$__codebook_handler" >&211
  builtin printf '%s\0' "${BASH_SUBSHELL+set}" "${BASH_SUBSHELL-}" "$__codebook_status" "$__codebook_line" "$__codebook_text" >&211
  builtin printf '%s\0' "${#__codebook_pipe[@]}" "${__codebook_pipe[@]}" >&211
  builtin printf '%s\0' "$#" "$(($# < 256 ? $# : 256))" >&211
  # Not "${@:1:256}": Bash 3.2 joins that into one word when IFS holds no space.
  for __codebook_argument in "$@"; do
    ((__codebook_n++ < 256)) || builtin break
    builtin printf '%s\0' "$__codebook_argument" >&211
  done
  # Index 0 is this function; the script's frames start at 1. A script can unset FUNCNAME, but not the other two.
  __codebook_n=1
  builtin printf '%s\0' "${FUNCNAME+set}" "$((${#BASH_SOURCE[@]} - 1))" >&211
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
      # What the pause could not say without a process.
      self) __codebook_find_self now; builtin printf '%s\0%s\0' "$__codebook_is_script" "$__codebook_handler" >&211 ;;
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
        __codebook_step=("${__codebook_command%% *}" 0 "$__codebook_depth" "${BASH_SUBSHELL-}" "$__codebook_pid")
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

# Tells Codebook $1 with the text $2, and reads its answer into __codebook_command: "lost" when there is none. "traps" goes with the list of
# this shell's traps.
__codebook_tell() {
  builtin local __codebook_try=0
  __codebook_met='' __codebook_command=''
  while [[ -z $__codebook_met ]] && ((__codebook_try++ < 50)); do
    {
      __codebook_met=1
      builtin printf '%s\0%s\0%s' "$1" "$__codebook_secret" "$2" >&211
      # Not in a $( ... ), where Bash may list other traps.
      [[ $1 != traps ]] || builtin trap -p >&211
      builtin printf '\0' >&211
      __codebook_ask || __codebook_command=lost
    } 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
  done
  [[ -n $__codebook_met ]] || __codebook_command=lost
}

# Asks Codebook once per text whether the command about to run can read a file, and keeps the answer.
__codebook_ask_reading() {
  __codebook_tell command "$__codebook_text"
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
    trap|'trap -p'*|'trap -l'*) builtin return 0 ;;
    'trap - '*|"trap '' "*) ;;
    trap*[[:space:]]EXIT|trap*[[:space:]]0) __codebook_handlers="$__codebook_handlers$__codebook_newline$__codebook_text" ;;
    *) __codebook_handlers="${__codebook_newline}any" ;;
  esac
  __codebook_find_script
  if [[ $__codebook_is_script == 1 ]]; then __codebook_new_traps=1; builtin return 0; fi
  # From now on an EXIT trap that runs can be this subshell's own, unless the script's was running already when the subshell began.
  __codebook_find_handler
  [[ $__codebook_handler == *x* ]] || __codebook_own_exit=1
}

# Tells Codebook what the script's traps are, right behind a command that may have set one. The answer says how the script is ended from
# outside, and whether it has an EXIT trap. A script whose TERM trap does its cleaning up gets one of the debugger's, for a signal nobody else
# sends (SIGVTALRM): Bash runs it right behind that of TERM, before any other command of the script.
__codebook_tell_traps() {
  __codebook_new_traps=''
  # A subshell that begins right behind the command knows of it too, but Bash 3.2 may list nothing in one. The script's own shell comes later.
  __codebook_find_script
  [[ $__codebook_is_script == 1 ]] || builtin return 0
  __codebook_tell traps ''
  case $__codebook_command in
    'traps '*) __codebook_command=${__codebook_command#traps } ;;
    end) __codebook_end=asked; builtin return 0 ;;
    *) __codebook_end=lost; builtin return 0 ;;
  esac
  __codebook_way=${__codebook_command%% *} __codebook_idle=never __codebook_exit_word=$__codebook_secret
  if [[ ${__codebook_command##* } == exit ]]; then
    case ${BASH_VERSINFO[0]} in 3) __codebook_exit_word=exit ;; *) __codebook_idle='1|*' ;; esac
  fi
  if [[ $__codebook_way == handler ]]; then __codebook_ends_now=1; builtin trap 'builtin trap - DEBUG; __codebook_end_now' VTALRM
  elif [[ -n $__codebook_ends_now ]]; then __codebook_ends_now=''; builtin trap - VTALRM; fi
}

# Looks whether the script's EXIT trap has begun, and tells Codebook, which lets it come to its end then. A function on the first line of its
# file looks like that too, so the looking has an end.
__codebook_look_for_exit() {
  __codebook_may_exit='' __codebook_looks=$((__codebook_looks + 1))
  ((__codebook_looks < 100)) || __codebook_idle=never
  __codebook_find_script
  __codebook_find_handler
  [[ $__codebook_handler == *x* ]] || builtin return 0
  __codebook_idle=never __codebook_exit_word=$__codebook_secret
  [[ $__codebook_is_script == 0 ]] || __codebook_tell cleanup ''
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
  case ${BASH_VERSINFO[0]} in 3) ;; *) __codebook_pid=${BASHPID-}; builtin return 0 ;; esac
  __codebook_find_background
  case $__codebook_background in
    '0 ') __codebook_pid=$$ ;;
    unset*) __codebook_pid='' ;;
    "$__codebook_pid_key") ;;
    *) __codebook_pid='' ;;
  esac
  __codebook_pid_key=$__codebook_background
  [[ -n $__codebook_pid ]] || __codebook_pid=$(builtin exec /bin/sh -c 'echo "$PPID"' 2>/dev/null) || builtin :
}

# Says in __codebook_background the two numbers that tell a shell of Bash 3.2 apart. Under set -u even "${!-}" is an error of the script's shell
# while nothing was started in the background.
__codebook_find_background() {
  case $- in
    *u*) builtin set +u; __codebook_background=$!; builtin set -u ;;
    *) __codebook_background=$! ;;
  esac
  __codebook_background="${BASH_SUBSHELL-unset} $__codebook_background"
}

# Says in __codebook_is_script whether this is the script's own shell, which ends the script when it exits, or one it started. Bash 3.2 leaves
# BASH_SUBSHELL at 0 in the shell of a <( ... ), but its process is another one. Without an answer it is not the script's: Codebook then ends the
# script by a signal, which is never too little.
__codebook_find_script() {
  __codebook_is_script=0
  # A script can unset the variable and keep something of its own in it, which nothing here may take for a calculation.
  case ${BASH_SUBSHELL-} in ''|*[!0-9]*|0) ;; *) builtin return 0 ;; esac
  __codebook_find_pid
  [[ $__codebook_pid != "$$" ]] || __codebook_is_script=1
}

# Says in __codebook_handler what of the script's traps runs: "x" its EXIT trap, in this shell or in one that this one was started by; "s" the
# EXIT trap of a subshell; "e" an ERR trap; "?" when it cannot be told. Bash runs neither of the two traps inside itself, and a subshell
# inherits that: one that sets both and gives cause for both says by its silence which one was running when it began. (Bash 4 and later let a
# ( ... ) forget it, so what is known of the script's own EXIT trap is kept for the shells it starts. There a failure that the script ignores,
# as in x=$(...) || y, is ignored in the subshell too: then set -e has no effect either, and no ERR trap runs.)
__codebook_find_handler() {
  builtin local __codebook_answer=''
  case $__codebook_handler in *x*) builtin return 0 ;; esac
  __codebook_handler=''
  [[ -n $__codebook_handlers ]] || builtin return 0
  __codebook_answer=$(
    builtin trap - DEBUG; builtin set +eu
    builtin printf a
    __codebook_answer=''
    builtin trap '__codebook_answer=r' ERR; builtin false; builtin trap - ERR
    [[ -n $__codebook_answer ]] || (builtin set -e; builtin false; builtin printf i)
    builtin printf %s "$__codebook_answer"
    builtin trap 'builtin printf e' EXIT; builtin exit 0
  )
  case $__codebook_answer in
    a*e) ;;
    a*) __codebook_handler=x; [[ -z $__codebook_own_exit ]] || __codebook_handler=s ;;
    *) __codebook_handler='?'; builtin return 0 ;;
  esac
  case $__codebook_answer in *[ri]*) ;; *) __codebook_handler=${__codebook_handler}e ;; esac
}

# The same two answers for a pause, which may not cost a process in Bash 3.2: a $( ... ) there makes it forget the pipeline it is building, and
# with that its PIPESTATUS and pipefail. What is not known without one is "?", and Codebook asks again ("self") where no pipeline can stand.
__codebook_find_self() {
  case ${BASH_VERSINFO[0]}$1 in
    3) ;;
    *) __codebook_find_script; __codebook_find_handler; builtin return 0 ;;
  esac
  case $__codebook_handler in *x*) ;; *) __codebook_handler=${__codebook_handlers:+?} ;; esac
  __codebook_find_background
  __codebook_is_script='?'
  case $__codebook_background in
    '0 ') __codebook_is_script=1 ;;
    0\ *|unset*|*[!0-9\ ]*) ;;
    *) __codebook_is_script=0 ;;
  esac
}

# Empties __codebook_line unless it is a line that Bash told: a script can unset LINENO and keep something of its own in it. Bash gives every
# line of a function another number.
__codebook_check_line() {
  builtin local __codebook_here="${LINENO-}"
  [[ $__codebook_here != "${LINENO-}" ]] || __codebook_line=0
  case $__codebook_line in ''|*[!0-9]*|??????????*) __codebook_line=0 ;; esac
}

# Says in __codebook_ready whether the step can end at the command about to run: "into" at any one, "over" at none in a function that was
# called meanwhile, "out" only behind the function or file it began in. The last two stay in their own shell: one that was started meanwhile
# (a subshell, a part of a pipeline) forgets the step. BASH_SUBSHELL tells such a one apart, but not <( ... ) in Bash 3.2; the process does.
__codebook_find_step() {
  __codebook_started=1
  if [[ ${BASH_SUBSHELL-} == "${__codebook_step[3]}" ]]; then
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

# Ends the script at line $1, because Codebook asked for it or does not answer: it never goes on unwatched. The rest of the arguments are those
# of the running function. It stands outside the connection's redirections, so a trap of the script writes where the script writes.
# While the script's EXIT trap runs it goes on without the debugger, also in a shell that the trap started: all of it is the script's cleanup.
__codebook_stop_script() {
  builtin local __codebook_stop_line="$1"
  builtin shift
  builtin trap - DEBUG
  __codebook_find_handler
  if [[ $__codebook_handler == *x* ]]; then __codebook_end='' __codebook_done=1 __codebook_step=(); builtin return 0; fi
  __codebook_find_script
  if [[ $__codebook_end != asked ]]; then
    builtin printf 'Codebook ended the script at line %s: its debugger did not answer.\n' "$__codebook_stop_line" >&2
    # A subshell that exits ends only itself. If Codebook still answers other shells, it has to know.
    if [[ $__codebook_is_script != 1 ]]; then __codebook_tell lost ''; __codebook_signal_script; fi
  fi
  [[ $__codebook_is_script$__codebook_way != 1handler ]] || __codebook_run_term_trap "$@"
  builtin exit 143
}

# Runs the script's own TERM trap, which is its cleanup when it has no EXIT trap, as the signal would: with the arguments and the exit code it
# finds.
__codebook_run_term_trap() {
  builtin local __codebook_term="$(builtin trap -p TERM)"
  __codebook_term=${__codebook_term#trap -- }
  builtin eval "__codebook_term=${__codebook_term% *}"
  if ((__codebook_status == 0)); then builtin eval "$__codebook_term"
  else __codebook_fail || builtin eval "$__codebook_term"; fi
}
__codebook_fail() { builtin return "$__codebook_status"; }

# Ends the script's own shell from a subshell. "term" when SIGTERM ends it; "cpu" when it ignores that one, "both" when it handles it but has an
# EXIT trap too: SIGXCPU then ends it at once, and its EXIT trap runs. "handler" is the TERM trap alone.
__codebook_signal_script() {
  case $__codebook_way in
    cpu) builtin kill -XCPU -- "-$$" ;;
    both) builtin kill -XCPU "$$" ;;
    handler) builtin kill -VTALRM "$$"; builtin kill -TERM -- "-$$" ;;
    *) builtin kill -TERM -- "-$$" ;;
  esac 2>/dev/null || builtin :
}

# The debugger's handler of SIGVTALRM. Codebook answers once SIGTERM was sent too, so the script's trap for it has run, or runs before the exit.
__codebook_end_now() {
  __codebook_tell over ''
  # Codebook sent no signal: nothing was asked for.
  if [[ $__codebook_command == go ]]; then __codebook_light=''; builtin trap "$__codebook_trap" DEBUG; builtin return 0; fi
  builtin :
  builtin exit 143
}

# The pause at a line Codebook asked for. connect() is tried again: a child that ends meanwhile interrupts it
# (SIGCHLD), and that pause would be lost. This is no function, because only a text run by the trap itself can ask "local" for the running
# function's locals. Bash 5 runs the trap in that subshell too, so it goes there at once: else the debugger asks about its own commands. The
# subshell is a command substitution, never a ( ... ): that one joins the pipeline which Bash 3.2 may be building here, and Bash then waits for
# the whole pipeline, also for a member that waits for its own pause.
# Whether it is an ERR trap that runs shows only here, where nothing ignores a failure.
__codebook_pause='
__codebook_find_self ""
__codebook_check_line
__codebook_met="" __codebook_try=0
while [[ -z $__codebook_met ]] && ((__codebook_try++ < 50)); do
  { __codebook_met=1; __codebook_report "$@"; while __codebook_serve; do __codebook_command=$( { builtin trap - DEBUG; builtin shopt -u nocasematch; __codebook_blank; __codebook_names_only "$(builtin local)"; builtin printf "\0"; } >&211 ) || builtin :; done; } 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
done
[[ -n $__codebook_met ]] || __codebook_end=lost'

# set -a in the script marks what the texts assign; a program the script starts must not see it.
__codebook_hide() {
  builtin export -n __codebook_status __codebook_last __codebook_line __codebook_text __codebook_pipe __codebook_met __codebook_try __codebook_codes __codebook_depth __codebook_read __codebook_reader __codebook_end __codebook_command __codebook_lines __codebook_files __codebook_handlers __codebook_evals __codebook_ready __codebook_started __codebook_pid __codebook_pid_key __codebook_background __codebook_is_script __codebook_handler __codebook_own_exit __codebook_new_traps __codebook_way __codebook_ends_now __codebook_idle __codebook_exit_word __codebook_may_exit __codebook_looks __codebook_light __codebook_done __codebook_never __codebook_always __codebook_by_value
}

# What the trap does at a command it stops for. Its first command keeps what every later command changes.
__codebook_work='__codebook_status=$? __codebook_last=$_ __codebook_line=${LINENO-} __codebook_text=${BASH_COMMAND-} __codebook_pipe=("${PIPESTATUS[@]}") __codebook_depth=${#BASH_SOURCE[@]}
# A file may have been read right before this command, which stands inside it or behind it.
if [[ $__codebook_read != "*" ]]; then builtin :
elif ((__codebook_depth > __codebook_reader)); then __codebook_tell_file "${BASH_SOURCE[0]}"
else __codebook_tell_file ""; fi
[[ -z $__codebook_new_traps ]] || __codebook_tell_traps
[[ -z $__codebook_may_exit && $__codebook_line\|* != $__codebook_idle ]] || __codebook_look_for_exit
__codebook_ready=0 __codebook_started=0
[[ -z ${__codebook_step-} ]] || __codebook_find_step
case $__codebook_end$__codebook_lines in
  "|"*"|$__codebook_line|"*|"|$__codebook_line|"*) builtin eval "$__codebook_pause" ;;
  "|"*) [[ $__codebook_ready == 0 ]] || builtin eval "$__codebook_pause" ;;
esac
case $__codebook_text in "$__codebook_exit_word"|"$__codebook_exit_word "*) __codebook_may_exit=1 ;; esac
if [[ -n $__codebook_end ]]; then __codebook_read=$__codebook_idle
elif __codebook_can_read "$@"; then __codebook_read="*" __codebook_reader=$__codebook_depth
elif [[ -n ${__codebook_step-}$__codebook_new_traps$__codebook_may_exit ]]; then __codebook_read="?*"
else __codebook_read=$__codebook_idle; fi
[[ -z $__codebook_end ]] || __codebook_stop_script "$__codebook_line" "$@"
# The assignments that give PIPESTATUS back.
__codebook_codes="0,PIPESTATUS[0]=${__codebook_pipe[0]}" __codebook_try=1
while ((__codebook_try < ${#__codebook_pipe[@]})); do
  __codebook_codes="$__codebook_codes,PIPESTATUS[$__codebook_try]=${__codebook_pipe[__codebook_try]}" __codebook_try=$((__codebook_try + 1))
done
[[ -n $__codebook_done ]] || __codebook_choose_trap
case $- in *a*) __codebook_hide ;; esac'

# Without a line left to stop on, the trap only looks for commands that change the traps or can end the script: Codebook has to know them when
# it is asked to stop the script.
__codebook_choose_trap() {
  if [[ $__codebook_lines != '|' || $__codebook_read == '?*' || -n ${__codebook_step-} ]]; then
    [[ -n $__codebook_light ]] || builtin return 0
    __codebook_light=''; builtin trap "$__codebook_trap" DEBUG
  elif [[ -z $__codebook_light ]]; then
    __codebook_light=1 __codebook_read=$__codebook_idle; builtin trap "$__codebook_light_trap" DEBUG
  fi
}

# The trap's own text. Bash reads it anew before every command of the script, so it is short, and most commands end at its tests: a line to
# stop on, a command that may read a file, or, right after such a command and during a step, any command. The command's first word tells: of
# plain characters only, it is the name it says; else Codebook was asked about the text before, or is asked now. The tests are case, not
# [[ ]]: case leaves $?, $_, PIPESTATUS and BASH_REMATCH as they were. The last commands give $_ and, before Bash 5, PIPESTATUS back to the
# script; Bash itself gives $? back. PIPESTATUS keeps what the word of a case assigns to it; every other command would set it anew, and an
# arithmetic for would leave LINENO wrong in Bash 3.2.
__codebook_work_and_restore='builtin eval "$__codebook_work"
builtin : "$__codebook_last"
case $(($__codebook_codes)) in *);; esac'
__codebook_trap='case ${LINENO-}$__codebook_lines\ ${BASH_COMMAND+${BASH_COMMAND%%\ *}} in *"|${LINENO-}|"*|*" ."|*" source"|*" builtin"|*" command"|*" trap"|*" eval"|*" $__codebook_exit_word"|$__codebook_read) WORK;;
*\ *[!][\(A-Za-z0-9_/.:+-]*) case $__codebook_never in *"$__codebook_key${BASH_COMMAND-}$__codebook_key"*);; *) WORK;; esac;; esac'
__codebook_trap=${__codebook_trap//WORK/$__codebook_work_and_restore}
__codebook_light_trap='case ${LINENO-}\|${BASH_COMMAND-} in *trap*|*"$__codebook_exit_word"*|$__codebook_read) WORK;; esac'
__codebook_light_trap=${__codebook_light_trap//WORK/$__codebook_work_and_restore}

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
  if [[ $__codebook_lines != '|' ]]; then builtin trap "$__codebook_trap" DEBUG
  else __codebook_light=1; builtin trap "$__codebook_light_trap" DEBUG; fi
}
__codebook_begin "$__codebook_last"
