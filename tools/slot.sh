#!/bin/bash
# slot.sh <command …>: runs a build or a test run once one of the shared places on this machine is free.
#
# Worktrees and agents share the machine; too many builds at once make tests fail by load.
# SLOTS sets the number of places (2 by default; AGENTS.md "Parallel fixers" and the session watch say how many fit).
# SLOT_FIRST=1 puts a caller before all who wait without it, for the work that the others wait for.
# A place is a lock on a file that the command itself holds: the system frees it when the command and all it started have ended.
[ $# -gt 0 ] || { sed -n '2,7p' "$0"; exit 2; }
[[ ${SLOTS:-2} =~ ^[1-9][0-9]*$ ]] || { echo "SLOTS has to be a number from 1 on, not $SLOTS" >&2; exit 2; }
folder="${XDG_STATE_HOME:-$HOME/.local/state}/codebook/slots"; mkdir -p "$folder" || exit 1
# Whoever came first goes first: each caller that waits holds a lock on a ticket, and takes no place that an older living ticket could use.
exec perl -MFcntl=:flock,F_SETFD -MTime::HiRes=time -e '
  my ($count, $folder, @command) = @ARGV;
  # A ticket sorts by its time; one of an urgent caller counts from much earlier.
  my $name = sprintf("ticket-%017.6f-%d-%d", time - ($ENV{SLOT_FIRST} ? 1e9 : 0), $$, $count);
  # The ticket gets its name in the line only once its lock is held, or another caller would take it for one that nobody holds.
  my $unnamed = "$folder/new-$$";
  END { unlink "$folder/$name", $unnamed }
  $SIG{$_} = sub { exit 1 } for qw(INT TERM HUP);
  open(my $ticket, ">", $unnamed) or die "cannot write $unnamed: $!\n";
  flock($ticket, LOCK_EX);
  rename($unnamed, "$folder/$name") or die "cannot write $folder/$name: $!\n";
  # Tells whether an older caller that is still there waits for this place; a ticket that nobody holds any more is taken away.
  my $isOlderWaiting = sub {
    my $number = shift;
    opendir(my $listing, $folder) or return 0;
    for my $other (sort grep { /^ticket-/ } readdir $listing) {
      last if $other ge $name;
      open(my $held, ">>", "$folder/$other") or next;
      if (flock($held, LOCK_EX | LOCK_NB)) { unlink "$folder/$other"; next }
      return 1 if $other =~ /-(\d+)$/ && $1 >= $number;
    }
    return 0;
  };
  for (my $waited = 0; ; $waited++) {
    for my $number (1 .. $count) {
      next if $isOlderWaiting->($number);
      open(my $place, ">>", "$folder/place-$number") or die "cannot write $folder/place-$number: $!\n";
      next unless flock($place, LOCK_EX | LOCK_NB);
      # Stays open across exec, so that the lock lives as long as the command.
      fcntl($place, F_SETFD, 0);
      unlink "$folder/$name";
      warn "[place $number after ${waited}s]\n" if $waited;
      exec { $command[0] } @command or die "cannot run $command[0]: $!\n";
    }
    if ($waited && $waited % 60 == 0) {
      chomp(my @holders = `lsof -t "$folder"/place-* 2>/dev/null`);
      warn "[waiting for ${waited}s; processes in the places: @holders]\n";
    }
    sleep 1;
  }' "${SLOTS:-2}" "$folder" "$@"
