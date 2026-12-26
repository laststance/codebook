# Codebook's debugger, the half that runs inside the script's own shell (Bash 3.2 and later). BashDebugServer is the other half.
# Bash reads this file through BASH_ENV before the script's first line, so $0, $@ and BASH_SOURCE stay the script's.
# Nothing here may depend on what the script does to its shell: every builtin is called as "builtin x" (a function may have its name), every
# expansion of a variable of Bash's has a default (set -u, unset), and no answer is read through IFS or TMOUT.
# Every report opens one loopback connection of its own on fd 211. A field ends with NUL, which no Bash value can hold, so nothing is quoted.
# A line of Codebook's ends with "/", because read takes characters of IFS off a line's end.
# Nothing here starts a process, not even a $( ... ): Bash 3.2 would forget the pipeline it is building, and with that its exit codes.
# Everything goes out through builtins and redirections.

# $_ as the script would find it; set -a (#!/bin/bash -a) would hand the debugger's variables to every program.
__codebook_last=$_ __codebook_flags=$-
case $- in *a*) builtin set +a; builtin export -n __codebook_last __codebook_flags ;; esac
__codebook_port=$CODEBOOK_DEBUG_PORT __codebook_secret=$CODEBOOK_DEBUG_SECRET __codebook_command='' __codebook_met='' __codebook_lost='' __codebook_reply=()
# The lines to stop on as "|3|7|", the numbers of the file reports of this shell and its parents, and what stands for "a file was just read".
__codebook_lines='' __codebook_files='' __codebook_handlers='' __codebook_evals='' __codebook_read=never __codebook_newline=$'\n'
# The command before this one, as line, depth and text.
__codebook_before=''
# A step the learner asked for: how, its number, and the depth, the subshell and the shell it began in; empty without one. __codebook_ready is
# the number of the step that may end at the command about to run, or 0; __codebook_started says that this shell was started meanwhile.
__codebook_step=() __codebook_ready=0 __codebook_started=0
# The command texts Codebook was asked about: they never read a file, may always read one, or do so by the value of a variable. What divides
# them holds a part of the secret, so no text of the script can hold another one as a part of itself.
__codebook_key=$__codebook_newline${__codebook_secret:0:8}$__codebook_newline
__codebook_forget() { __codebook_never=$__codebook_key __codebook_always=$__codebook_key __codebook_by_value=$__codebook_key; }
__codebook_forget
# A Bash process the script starts reads neither this file nor the secret.
builtin unset BASH_ENV CODEBOOK_DEBUG_PORT CODEBOOK_DEBUG_SECRET

# Behind "builtin", an assignment to a local is a word like any other: its value stands in quotes, or Bash divides it at blanks.

# Reads one line of Codebook's. The long time limit stands above TMOUT, which would end the script at a long pause.
__codebook_ask() {
  builtin read -r -t 1000000 __codebook_command <&211 || builtin :
  __codebook_command=${__codebook_command%/}
}

# Opens a connection and runs $__codebook_talk with it, as a text, so that a pause keeps the function it stands in: its arguments, its locals,
# and what a handler of the script finds there when a signal comes. connect() is tried again: a child that ends meanwhile interrupts it
# (SIGCHLD). Its message goes nowhere, but what a handler writes goes where the script writes. Without an answer the debugger is lost.
# Whether the script has closed its error output is tried, not asked: on a Mac [[ -e /dev/fd/2 ]] says no now and then while other shells run.
# A pause that ends because the script is to be ended (__codebook_left) waits for the signal behind the connection, where the output, $?, $_ and
# the descriptors are the script's again. Closing it is the last thing Bash does before, so its end tells Codebook that the shell is there.
# All this stands in the condition of the loop, because set -e ends no script there. Whatever ends that wait, the shell lets go of the debugger
# and sends no signal of its own: the script has got one. Should Codebook die between "leave" and its signal, the script goes on unwatched.
# read takes the descriptor with -u: a redirection would hand the lines of Codebook to a handler that reads the input of the script.
__codebook_call='__codebook_met="" __codebook_command="" __codebook_try=0 __codebook_left=""
until
  if builtin : 212>&2; then __codebook_error=212; else __codebook_error=-; fi
  {
    __codebook_met=1
    builtin eval "$__codebook_talk" 2>&"$__codebook_error"
    case $__codebook_left in 1) __codebook_say_status "$__codebook_last" ;; esac
  } 212>&"${__codebook_error/212/2}" 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port"
  case $__codebook_left in 1) builtin read -r -u 210 -t 1000000 "__codebook_reply[0]" ;; esac
  [[ -n $__codebook_met ]] || ((++__codebook_try > 49))
do builtin :; done
case $__codebook_left in 1) builtin set +a; __codebook_command="go |"; \exec 210>&- ;; esac
case $__codebook_command in
  "") __codebook_lost=1 __codebook_step=() __codebook_lines="|" ;;
  # "go |", without a line, is how Codebook lets go of the shell.
  "go "*) __codebook_step=() __codebook_lines=${__codebook_command#go } ;;
esac'

# Whether reading the variable $1 reads that variable: a script can unset most of those Bash keeps and make a reference of them.
__codebook_is_own() { ! builtin test -R "$1" 2>/dev/null; }

# Says in __codebook_shell what tells this shell from the one that started it, and in __codebook_is_script whether it is the script's own, or "?".
# Bash 3.2 has no BASHPID. There a shell begins with a new number in BASH_SUBSHELL or, that of a <( ... ), in $!, but so does the script's own
# after it started something in the background.
__codebook_find_shell() {
  __codebook_subshell='' __codebook_shell='' __codebook_is_script='?'
  if __codebook_is_own BASH_SUBSHELL; then __codebook_subshell=${BASH_SUBSHELL-}; fi
  case ${BASH_VERSINFO[0]} in
    3)
      # Under set -u even "${!-}" is an error of the script's shell while nothing was started in the background.
      case $- in *u*) builtin set +u; __codebook_shell=$!; builtin set -u ;; *) __codebook_shell=$! ;; esac
      case $__codebook_subshell in 0) [[ -n $__codebook_shell ]] || __codebook_is_script=1 ;; ''|*[!0-9]*) ;; *) __codebook_is_script=0 ;; esac
      __codebook_shell="$__codebook_subshell $__codebook_shell" ;;
    *)
      if __codebook_is_own BASHPID; then __codebook_shell=${BASHPID-}; fi
      if [[ $__codebook_shell == "$$" ]]; then __codebook_is_script=1; else __codebook_is_script=0; fi ;;
  esac
}

# Reports a pause. Called with the script's "$@" by the trap's own text.
__codebook_report() {
  builtin local -i __codebook_n=0
  builtin local __codebook_argument __codebook_folder='' __codebook_names=''
  __codebook_find_shell
  # A script can unset LINENO, or keep something of its own in it: no line is known then. Bash gives every line of a function another number.
  __codebook_argument=${LINENO-}
  [[ $__codebook_argument != "${LINENO-}" ]] || __codebook_line=0
  case $__codebook_line in ''|*[!0-9]*|??????????*) __codebook_line=0 ;; esac
  builtin printf 'stop\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0%s\0' "$__codebook_secret" "${BASH_VERSINFO[0]}" "$__codebook_files" "$__codebook_handlers" "$__codebook_evals" "$__codebook_ready" "$__codebook_started" "$__codebook_is_script" >&211
  builtin printf '%s\0' "$__codebook_again" "$__codebook_subshell" "$__codebook_status" "$__codebook_line" "$__codebook_text" >&211
  builtin printf '%s\0' "${#__codebook_pipe[@]}" "${__codebook_pipe[@]}" >&211
  builtin printf '%s\0' "$#" "$(($# < 256 ? $# : 256))" >&211
  # Length and beginning, as __codebook_get sends a value. Not "${@:1:256}": Bash 3.2 joins that into one word when IFS holds no space.
  for __codebook_argument in "$@"; do
    ((__codebook_n++ < 256)) || builtin break
    builtin printf '%s\0' "${#__codebook_argument}" "${__codebook_argument:0:4097}" >&211
  done
  # Index 0 is this function; the script's frames start at 1. A script can unset FUNCNAME, but not the other two.
  __codebook_n=1
  if __codebook_is_own FUNCNAME; then __codebook_names=${FUNCNAME+1}; fi
  builtin printf '%s\0' "$((${#BASH_SOURCE[@]} - 1))" >&211
  while ((__codebook_n < ${#BASH_SOURCE[@]})); do
    [[ -z $__codebook_names ]] || builtin printf %s "${FUNCNAME[__codebook_n]-}" >&211
    builtin printf '\0%s\0%s\0' "${BASH_SOURCE[__codebook_n]}" "${BASH_LINENO[__codebook_n - 1]}" >&211
    __codebook_n=__codebook_n+1
  done
  if __codebook_is_own PWD; then __codebook_folder=${PWD-}; fi
  builtin printf '%s\0' "$0" "$__codebook_folder" >&211
  builtin trap -p >&211; builtin printf '\0' >&211
}

# Answers what Codebook asks at a pause; "locals" is answered by the trap's text.
__codebook_answer() {
  case $__codebook_command in
    names)
      builtin compgen -v >&211; builtin printf '\0' >&211
      builtin compgen -e >&211; builtin printf '\0' >&211
      builtin compgen -A arrayvar >&211; builtin printf '\0' >&211 ;;
    'get '*) __codebook_command=${__codebook_command#get }; __codebook_get "${__codebook_command%% *}" "${__codebook_command##* }" ;;
    # The key stands before the name, because it may hold blanks.
    'element '*) __codebook_command=${__codebook_command#element }; __codebook_get "${__codebook_command##* }" e "${__codebook_command% *}" ;;
  esac
}

# Takes the names out of "locals a b" and empties these variables ("cover"), whose values may be secrets, or gives them their values back
# ("uncover"). Only what surely is empty may be printed. Of a name reference Bash prints the name it refers to, and that one stands for itself.
# Bash 3.2 tells no variable that is read-only before it is written, and under set -e that ends the script: set -e is off meanwhile.
__codebook_mask() {
  builtin local __codebook_rest="${__codebook_command#locals}" __codebook_name='' __codebook_n=0
  builtin set +e
  while [[ -n $__codebook_rest ]]; do
    __codebook_rest=${__codebook_rest# } __codebook_name=${__codebook_rest%% *}
    __codebook_rest=${__codebook_rest#"$__codebook_name"}
    __codebook_is_own "$__codebook_name" || builtin continue
    if [[ $1 == uncover ]]; then builtin printf -v "$__codebook_name" %s "${__codebook_masked[__codebook_n]-}" 2>/dev/null || builtin :
    else
      __codebook_masked[__codebook_n]=${!__codebook_name-}
      builtin printf -v "$__codebook_name" %s '' 2>/dev/null || builtin :
      [[ -z ${!__codebook_name-} ]] || __codebook_is_masked=0
    fi
    __codebook_n=$((__codebook_n + 1))
  done
  case $__codebook_flags in *e*) builtin set -e ;; esac
}

# What the pause says and waits for. While it waits, the shell is as the script left it, because a handler of the script may run now: set -a is
# on again if the script had it, no variable of the debugger is exported, and $? is what the last command gave (in Bash 5). The reply is an
# element of an array, which Bash never hands to a program: a Stop's SIGTERM can come right behind it, while set -a is still on.
# "leave" comes before a Stop's signal: every answer goes through the output of the shell, and a handler that runs before Bash has put that back
# would print to Codebook. The shell opens the connection it will wait on, and leaves this one ($__codebook_call); without one it stays here.
# exec stands without "builtin", behind which it takes its redirections back.
__codebook_pause='__codebook_report "$@"
while case $__codebook_flags in *a*) builtin set -a ;; esac; __codebook_say_status; builtin read -r -u 211 -t 1000000 "__codebook_reply[0]"; do
  builtin set +a
  __codebook_command=${__codebook_reply[0]%/}
  case $__codebook_command in
    locals*)
      __codebook_is_masked=1 __codebook_masked=()
      __codebook_mask cover
      [[ $__codebook_is_masked == 0 ]] || builtin local 2>/dev/null >&211 || builtin :
      __codebook_mask uncover
      builtin printf "\0%s\0" "$__codebook_is_masked" >&211 ;;
    names|get*|element*) __codebook_answer ;;
    leave)
      if ! builtin declare -F exec >/dev/null && { \exec 210<>"/dev/tcp/127.0.0.1/$__codebook_port"; } 2>/dev/null; then
        builtin printf "left\0%s\0" "$__codebook_secret" >&210
        __codebook_left=1
        builtin break
      fi ;;
    *) builtin break ;;
  esac
done
builtin set +a
__codebook_command=${__codebook_reply[0]%/}
case $__codebook_left$__codebook_flags in 1*a*) builtin set -a ;; esac'
__codebook_say_status() { builtin return "$__codebook_status"; }

# Tells Codebook about the file Bash may just have read, before the next command of the script can change it: the name Bash gave the file, $1,
# when Bash stands inside it, and the folder. A file that only defines functions has no command of its own to stop on; its name then stands
# with its functions. The folder is PWD where that leads to the folder the shell is in: to ask Bash for it makes a later cd complain.
__codebook_report_file() {
  builtin printf 'file\0%s\0%s\0%s\0' "$__codebook_secret" "$__codebook_files" "$1" >&211
  if __codebook_is_own PWD && [[ ${PWD-} -ef . ]]; then builtin printf %s "$PWD" >&211; fi
  builtin printf '\0' >&211
  [[ -n $1 ]] || builtin compgen -A function >&211
  builtin printf '\0' >&211
  __codebook_ask
  case $__codebook_command in 'places '*) __codebook_print_places; __codebook_ask ;; esac
}

# Prints "name line file" of each function that "places a b " names, each with a blank behind it. Only extdebug tells it, which changes what
# functions inherit.
__codebook_print_places() {
  builtin local __codebook_rest="${__codebook_command#places }" __codebook_part=''
  builtin shopt -s extdebug
  # In parts, because every cut costs the length of what is cut.
  while [[ -n $__codebook_rest ]]; do
    __codebook_part=${__codebook_rest:0:2000} __codebook_rest=${__codebook_rest:2000}
    while [[ $__codebook_part == *' '* ]]; do
      builtin declare -F "${__codebook_part%% *}" >&211 || builtin :
      __codebook_part=${__codebook_part#* }
    done
    __codebook_rest=$__codebook_part$__codebook_rest
  done
  builtin shopt -u extdebug
  builtin set -T
  case $__codebook_flags in *E*) builtin set -E ;; esac
  builtin printf '\0' >&211
}

# Opens the connection for a file report. $1 is the file Bash stands in now, or empty. Inside a function that a command called, which only might
# have read a file, that name says nothing about a read.
__codebook_tell_file() {
  if ! __codebook_is_own FUNCNAME || [[ ${FUNCNAME[1]-} != source ]]; then builtin set -- ''; fi
  __codebook_read=never __codebook_talk='__codebook_report_file "$1"'
  builtin eval "$__codebook_call"
  case $__codebook_command in
    'read '*)
      __codebook_command=${__codebook_command#read }
      __codebook_files="$__codebook_files ${__codebook_command%% *}" __codebook_lines=${__codebook_command#* } ;;
  esac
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
  __codebook_talk='builtin printf "command\0%s\0%s\0" "$__codebook_secret" "$__codebook_text" >&211; __codebook_ask'
  builtin eval "$__codebook_call"
  case $__codebook_command in
    never|always|by-value) __codebook_remember "$__codebook_command" ;;
    # Asked again each time, so each one is noted.
    trap|eval) ;;
    *) __codebook_command=never ;;
  esac
}

# Notes a trap the script sets. In its handler Bash may go on naming the command the signal came at (Bash 4 and later always, Bash 3.2 for
# EXIT), so nobody sees what the handler reads. A handler for EXIT alone runs when everything else is over.
__codebook_note_trap() {
  case $__codebook_text in
    # Bash prints the empty handler with the quotes the script wrote.
    trap|'trap -p'*|'trap -l'*|'trap - '*|'trap -- - '*|"trap '' "*|"trap -- '' "*|'trap "" '*|'trap -- "" '*) ;;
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
      __codebook_is_own "$__codebook_name" || builtin return 0
      __codebook_value=${!__codebook_name-}
      __codebook_value=${__codebook_value:-$__codebook_word} ;;
  esac
  # A script may divide words at other characters than blanks.
  __codebook_is_own IFS || builtin return 0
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
  if ! __codebook_is_own "$1"; then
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

# Says in __codebook_ready whether the step can end at the command about to run: "into" at any one, "over" at none in a function that was
# called meanwhile, "out" only behind the function or file it began in. The last two stay in their own shell: one that was started meanwhile
# (a subshell, a part of a pipeline) forgets the step. Where Bash 3.2 cannot tell the two apart, Codebook decides ("?").
__codebook_find_step() {
  __codebook_find_shell
  __codebook_started=1
  if [[ $__codebook_subshell == "${__codebook_step[3]}" ]]; then
    case ${__codebook_step[0]} in
      over) ((__codebook_depth <= __codebook_step[2])) || builtin return 0 ;;
      out) ((__codebook_depth < __codebook_step[2])) || builtin return 0 ;;
    esac
    if [[ $__codebook_shell == "${__codebook_step[4]}" ]]; then __codebook_started=0
    elif [[ ${BASH_VERSINFO[0]} == 3 ]]; then __codebook_started='?'; fi
  fi
  if [[ $__codebook_started == 1 && ${__codebook_step[0]} != into ]]; then __codebook_step=()
  else __codebook_ready=${__codebook_step[1]}; fi
}

# Takes what ended a pause beside "go": "again |3|7|", when nothing could be shown at this command and the step goes on, or "step over 4 |3|7|":
# how, the number of the step, and the lines.
__codebook_go_on() {
  case $__codebook_command in
    'again '*) __codebook_lines=${__codebook_command#again } ;;
    'step '*)
      __codebook_command=${__codebook_command#step }
      __codebook_step=("${__codebook_command%% *}" 0 "$__codebook_depth" "$__codebook_subshell" "$__codebook_shell")
      __codebook_command=${__codebook_command#* }
      __codebook_step[1]=${__codebook_command%% *} __codebook_lines=${__codebook_command#* } ;;
  esac
}

# What the trap does at a command it stops for. Its first command keeps what every later command changes. set -a is off until the end: under it
# every variable of the debugger that is written would go to the programs of the script.
__codebook_work='__codebook_status=$? __codebook_last=$_ __codebook_line=${LINENO-} __codebook_text=${BASH_COMMAND-} __codebook_pipe=("${PIPESTATUS[@]}") __codebook_flags=$-
builtin set +a
case $__codebook_flags in *a*) builtin export -n __codebook_status __codebook_last __codebook_line __codebook_text __codebook_pipe __codebook_flags ;; esac
__codebook_depth=${#BASH_SOURCE[@]} __codebook_ready=0 __codebook_started=0 __codebook_again=0 __codebook_told=""
[[ $__codebook_before != "$__codebook_line $__codebook_depth $__codebook_text" ]] || __codebook_again=1
__codebook_before="$__codebook_line $__codebook_depth $__codebook_text"
# A file may have been read right before this command, which stands inside it or behind it.
if [[ $__codebook_read != "*" ]]; then builtin :
elif ((__codebook_depth > __codebook_reader)); then __codebook_tell_file "${BASH_SOURCE[0]}"
else __codebook_tell_file ""; fi
[[ -z ${__codebook_step-} ]] || __codebook_find_step
case $__codebook_ready$__codebook_lines in
  # The redirection gives 210 back to the script behind the pause.
  *"|$__codebook_line|"*|[!0]*) __codebook_told=1 __codebook_talk=$__codebook_pause; builtin eval "$__codebook_call" 210>&-; __codebook_go_on ;;
esac
if [[ $__codebook_lines == "|" && -z ${__codebook_step-} ]]; then __codebook_read=never
elif __codebook_can_read "$@"; then __codebook_read="*" __codebook_reader=$__codebook_depth
# Right behind a pause too: whether the next command is the same one tells a handler apart, all through which Bash may go on naming it.
elif [[ -n ${__codebook_step-}$__codebook_told ]]; then __codebook_read="?*"
else __codebook_read=never; fi
# The assignments that give PIPESTATUS back.
__codebook_codes="0,PIPESTATUS[0]=${__codebook_pipe[0]}" __codebook_try=1
while ((__codebook_try < ${#__codebook_pipe[@]})); do
  __codebook_codes="$__codebook_codes,PIPESTATUS[$__codebook_try]=${__codebook_pipe[__codebook_try]}" __codebook_try=$((__codebook_try + 1))
done
# No line is left to stop on.
[[ $__codebook_lines != "|" || -n ${__codebook_step-} ]] || builtin trap - DEBUG
case $__codebook_flags in *a*) builtin set -a ;; esac
# Without its debugger the script does not go on unwatched. A job with a process group of its own (set -m) outlives the script and its debugger:
# with the group of the script gone, it goes on in silence.
if [[ -n $__codebook_lost ]] && builtin kill -0 -- "-$$" 2>/dev/null; then
  builtin printf "Codebook sent the script SIGTERM at line %s: its debugger did not answer.\n" "$__codebook_line" >&2
  builtin kill -TERM -- "-$$"
fi'

# The trap's own text. Bash reads it anew before every command of the script, so it is short, and most commands end at its tests: a line to
# stop on, a command that may read a file, or, right after such a command and during a step, any command. The command's first word tells: of
# plain characters only, it is the name it says; else Codebook was asked about the text before, or is asked now. The tests are case, not
# [[ ]]: case leaves $?, $_, PIPESTATUS and BASH_REMATCH as they were. The last commands give $_ and, before Bash 5, PIPESTATUS back to the
# script; Bash itself gives $? back. PIPESTATUS keeps what the word of a case assigns to it; every other command would set it anew, and an
# arithmetic for would leave LINENO wrong in Bash 3.2.
__codebook_work_and_restore='builtin eval "$__codebook_work"
builtin : "$__codebook_last"
case $(($__codebook_codes)) in *);; esac'
__codebook_trap='case $__codebook_lines\ ${BASH_COMMAND+${BASH_COMMAND%%\ *}} in *"|${LINENO-}|"*|*" ."|*" source"|*" builtin"|*" command"|*" trap"|*" eval"|$__codebook_read) WORK;;
*\ *[!][\(A-Za-z0-9_/.:+-]*) case $__codebook_never in *"$__codebook_key${BASH_COMMAND-}$__codebook_key"*);; *) WORK;; esac;; esac'
__codebook_trap=${__codebook_trap//WORK/$__codebook_work_and_restore}

# The first contact names what the script was born with, and waits until every breakpoint is known. Without an answer nothing of the script runs, whatever set -e says.
{
  builtin printf 'hello\0%s\0%s\0' "$__codebook_secret" "$BASH_VERSION" >&211
  builtin compgen -e >&211; builtin printf '\0' >&211
  __codebook_ask
} 2>/dev/null 211<>"/dev/tcp/127.0.0.1/$__codebook_port" || builtin :
case $__codebook_command in 'go '*) __codebook_lines=${__codebook_command#go } ;; *) builtin exit 97 ;; esac

# Sets the trap. Called with $_ as its last argument, so that the script's first line finds it.
__codebook_begin() {
  builtin set -T
  case $__codebook_flags in *a*) builtin set -a ;; esac
  [[ $__codebook_lines == '|' ]] || builtin trap "$__codebook_trap" DEBUG
}
__codebook_begin "$__codebook_last"
