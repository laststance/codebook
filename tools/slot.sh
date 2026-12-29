#!/bin/bash
# slot.sh <command …>: runs a build or a test run once one of the shared places on this machine is free.
#
# Worktrees and agents share the machine; too many builds at once make tests fail by load.
# SLOTS sets the number of places (2 by default; AGENTS.md "Parallel fixers" and the session watch say how many fit).
# A place is a lock on a file that the command itself holds: the system frees it when the command and all it started have ended.
[ $# -gt 0 ] || { sed -n '2,6p' "$0"; exit 2; }
[[ ${SLOTS:-2} =~ ^[1-9][0-9]*$ ]] || { echo "SLOTS has to be a number from 1 on, not $SLOTS" >&2; exit 2; }
folder="${XDG_STATE_HOME:-$HOME/.local/state}/codebook/slots"; mkdir -p "$folder" || exit 1
exec perl -MFcntl=:flock,F_SETFD -e '
  my ($count, $folder, @command) = @ARGV;
  for (my $waited = 0; ; $waited++) {
    for my $number (1 .. $count) {
      open(my $place, ">>", "$folder/place-$number") or die "cannot write $folder/place-$number: $!\n";
      next unless flock($place, LOCK_EX | LOCK_NB);
      # Stays open across exec, so that the lock lives as long as the command.
      fcntl($place, F_SETFD, 0);
      warn "[place $number after ${waited}s]\n" if $waited;
      exec { $command[0] } @command or die "cannot run $command[0]: $!\n";
    }
    if ($waited && $waited % 60 == 0) {
      chomp(my @holders = `lsof -t "$folder"/place-* 2>/dev/null`);
      warn "[waiting for ${waited}s; processes in the places: @holders]\n";
    }
    sleep 1;
  }' "${SLOTS:-2}" "$folder" "$@"
