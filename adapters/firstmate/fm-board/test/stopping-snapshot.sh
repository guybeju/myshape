#!/usr/bin/env bash
# Print a fm-fleet-snapshot.sh of the kind that stops on a Done archive that is
# there but cannot be read: <snapshot>, the real one, which treats such an
# archive as empty, with one line added after the one that finds the archive.
# Fails when <snapshot> does not have that line exactly once.
#
# Usage: fm-board/test/stopping-snapshot.sh <snapshot>
set -euo pipefail

# shellcheck disable=SC2016 # the snapshot's own text, not this script's.
ANCHOR='  archive=$(fm_backlog_archive_path "${backlog%/*}") || archive=/dev/null'
[ "$(grep -cxF -- "$ANCHOR" "$1")" -eq 1 ] || {
  echo "stopping-snapshot.sh: $1 does not find the archive with the line this test changes" >&2
  exit 1
}
while IFS= read -r line || [ -n "$line" ]; do
  printf '%s\n' "$line"
  [ "$line" != "$ANCHOR" ] ||
    # shellcheck disable=SC2016 # code for the snapshot, not this script's.
    printf '%s\n' '  if [ -e "$archive" ] && [ ! -r "$archive" ]; then echo "cannot read the Done archive: $archive" >&2; return 1; fi'
done < "$1"
