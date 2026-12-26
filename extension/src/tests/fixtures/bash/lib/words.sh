# sourced by sourced.sh
WORDS="from lib" # @stop
say_word() {
  local word="$1"
  echo "word $word ($WORDS)" # @stop
}
