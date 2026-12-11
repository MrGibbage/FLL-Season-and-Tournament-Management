# Emcee access

The emcee uses the normal tournament sign-in with a separate PIN, then sees only
the closing ceremony. A dedicated role prevents scoring data, comments, rankings,
judging rooms, and editing APIs from reaching the emcee's device.

## Set up the PIN

Set an optional emcee PIN during import, or use Administration → Change PINs for
an existing tournament. Leave the other PIN fields blank to keep them. All three
PINs must differ. Existing tournaments have emcee access disabled until a PIN is
set; the migration does not invent or expose credentials. As before, changing
tournament PINs signs existing tournament sessions out.

## Finalize and hand off

On Ceremony, the Judge Advisor resolves the report and clicks **Finalize for
emcee**. Intentionally missing awards still require typing YES. The browser
saves pending edits, refreshes tournament data, reruns TOAST validation, and sends
the generated script with its source revisions. The server accepts publication
only from the Judge Advisor or administrator and rejects stale revisions.
Validation remains in the trusted Judge Advisor's browser, as with downloads.

Before publication, the emcee sees “The Judge Advisor hasn't finished the closing
ceremony yet.” The page polls every three seconds and opens the reader when ready.
The emcee retains text resizing, two-emcee shading, sections, fullscreen,
keep-awake, control locking, and the device's saved reading position.

## Why publication is a snapshot

The emcee should never read an unreviewed draft or require access to raw inputs
to generate the script. The server stores the finalized HTML with the tournament
revision, metadata revision, and generation. Subsequent input or metadata changes,
including clearing practice data, make it unavailable until finalized again.
**Withdraw from emcee** also removes publication explicitly. Connected emcee
devices return to the waiting message at their next check.

An already opened script remains readable during a network outage. Withdrawal or
changes cannot reach an offline device until it reconnects. Initial opening and
reopening after a page reload require a connection to check publication; script
HTML is not persisted in localStorage or the service worker cache.

The API migration preserves existing tournaments and PINs. Publication and
withdrawal are recorded in Activity; an ordinary site deployment does not itself
invalidate a publication whose source data is unchanged.
