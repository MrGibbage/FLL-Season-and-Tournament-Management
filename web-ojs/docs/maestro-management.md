# Maestro management: first milestone

Only administrators can add or remove teams, through Administration ? Manage teams.
Administrators and Judge Advisors can edit an existing tournament's award allocations directly. Judges and emcees have no access to
these management endpoints or screens.

## Using it

- Open a tournament from Administration, or choose **Maestro setup** from its menu.
- As an administrator, choose **Manage teams** from the tournament actions, then **Add team**. Team number, name,
  and tournament division are required. Coach, judging room/time, and pod are optional.
- On **Maestro setup**, open an award and change its division counts or shared
  tournament count. If increasing beyond the available labels, add distinct place
  labels in first-place-first order. Save the allocations explicitly.
- Removing or renaming an assigned place, changing its award identity, or reducing
  an allocation below its recipient count is refused. Resolve the assignment first.
- On **Teams**, administrators see Delete only for a team with no current entered data.
  Type its team number to confirm. Other teams in the tournament can already have
  scores; their data is preserved. Zero scores and advancement selections such as
  No still block deletion. Roster details and room assignments alone do not block it.

Connected OJS clients pick up changes through metadata synchronization. Existing
scores, pending score edits, PINs, team identities, and recipient assignments are
preserved. New teams have no score cells until somebody enters scores. Room-scoped
judges see a new team when assigned to their room. Both management actions invalidate
the finalized ceremony and appear in Activity.

## Persistence and conflict handling

This is an incremental migration: rosters use the existing teams table and award
configuration remains in the tournament's database-backed config JSON. The browser
calculation and TOAST engines still receive their established config shape. There
is no workbook rebuild or generated-file dependency for these changes.

Both operations validate and write under the server lock, transactionally with the
metadata revision and audit record. Award writes require the setup revision that
was displayed. Concurrent setup changes return 409 instead of overwriting another
device. Score saves re-read current allocation rules under the same lock.

Deletion rechecks the team's cells under that same lock, so a score entered while
the confirmation is open blocks deletion. Audit history retains the removed roster
details, and the metadata change withdraws the finalized ceremony. Cleared/null
cells may be removed; any non-null input blocks the operation.

Each roster entry has an `entry_version`, initially 1. Deletion retains the last
version in `retired_teams`; re-adding that number increments it. Queued score edits
carry their entry version. The server refuses missing or replaced entries with 409;
the client refreshes and drops only affected pending edits, preserving other teams'
queued work. Existing clients that omit the version default to 1, so they cannot
write to a replacement entry until refreshed. The tournament generation continues
to protect against replay after clearing practice data, independently of entry versions.

The setup form is a draft until saved; background polls do not replace typed edits.
**Discard edits and reload** explicitly refreshes it. Setup saves and team additions
require a connection; score entry retains its existing offline queue.

## Scope

This milestone does not introduce season initialization, a season-wide team catalog,
CSV registration import, deleting teams with entered data, team transfers, new award types, advancement quota
editing, or ceremony template editing. Existing workbook import remains available.
Archived tournaments must be reopened before changing their setup.
