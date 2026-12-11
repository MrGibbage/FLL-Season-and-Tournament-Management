# OJS workbook map (for the web OJS)

Source: `2026-Qualifier-Template-with-divisions.xlsm` and the MAESTRO-generated
`tournaments/Dunford/...DunfordD1.xlsm`. The template is a skeleton; MAESTRO fills
in the roster, award config and division metadata.

## Sheets

| Sheet (Excel table) | Who edits | What it holds | Web equivalent |
|---|---|---|---|
| Team and Program Information (`OfficialTeamList`) | MAESTRO; team name via macro | Team #, Team Name, Coach Name, Pod Number. Also the **Two emcees** toggle (F2). | `teams` table, plus a tournament setting for the emcee toggle |
| Robot Game Scores (`RobotGameScores`) | JA, from referees | Team #, Robot Game 1–3 scores, highest | `robot_game_scores` (team, round 1–3, score) |
| Innovation Project Input (`InnovationProjectResults`) | JA, from judges | 10 criteria scored 0–4. Five are tagged `(CV)`. Score = sum, rank = RANK.EQ descending. | `rubric_scores` with area = IP |
| Robot Design Input (`RobotDesignResults`) | JA, from judges | Same layout, 10 criteria, five tagged `(CV)` | `rubric_scores` with area = RD |
| Core Values Input (`CoreValuesResults`) | JA enters GP only | Ten CV columns **pulled** from IP and RD, plus GP 1–3 from referees (0, 2, 3 or 4). CV score = 10 CV criteria + GP total. | Derived. Only GP is stored, in `gp_scores` (team, round, value). |
| Results and Rankings (`TournamentData`) | JA picks Award, Advance?, Comments | All rankings, the award dropdown, Yes/No/Alt advancement, comments | Computed view, plus `award_assignments`, `advancement` and JA notes |
| AwardDef, AwardListDropdowns, Meta, `_TOAST_Config` (very hidden) | MAESTRO | Award IDs, counts, labels, script tags; tournament name/year/division; the embedded config JSON | `tournament_config` (the MAESTRO JSON as is) |
| Pod Analysis | — | Average Champion's, IP, RD and CV score per pod | A report page |
| Data Validation (`Advancing`) | — | The Yes/No/Alt list | An enum |
| GP Scores (hidden) | — | Headers only, no formulas | Probably legacy; confirm |
| Area Deliberations (hidden) | — | Eight deliberation tables: team # in, name and rank looked up, "Deliberated Rank" typed | Possibly a deliberation feature; confirm whether it is used |
| Instructions | — | JA instructions | Help page |

Macros: Change Team Name (`vba/TeamNameEditor.bas`), Enter Random Scores,
Clear All Scores, and the sort menu for Results and Rankings. On the web these
become ordinary admin actions. Random scores stays useful as a practice or demo mode.

## Calculation rules

All of these are already reimplemented in JavaScript in `browser-toast/core.js`
(`validate()`), which checks them against Excel's saved values.

- **Robot game:** max = best + 0.0001 × second-best + 0.0000001 × third. This is the
  tiebreak. Rank = RANK.EQ descending, so ties share a rank.
- **IP / RD score:** sum of the 10 criteria. Rank is descending.
- **CV score:** the five IP `(CV)` criteria + the five RD `(CV)` criteria + GP1 + GP2 + GP3. Rank is descending.
- **Champion's score:** RG rank + CV rank + IP rank + RD rank. Champion's rank is
  **ascending** (lowest sum wins), and ties are allowed.
- **Divisions:** today there is one workbook per division, so every rank is
  computed within a division. On the web, a team has a division field and ranks
  are partitioned by it.
- **Geometric mean** (columns U–V, "Testing Items, Info Only"): GEOMEAN of max RG, CV,
  IP and RD scores. Not used for awards, and the web OJS does not show it.

## Validation rules (from TOAST)

- Robot game scores are whole numbers from 0 to `robot_game_max_score` (530 this season).
- Rubric criteria are whole numbers from 0 to 4. GP values are 0, 2, 3 or 4.
- Award quotas come from the config. Division awards are counted per division.
  Judges awards share one count across the whole tournament and may repeat a label.
- No duplicate winners for any other label.
- Robot Game awards go by RG rank. A tie that affects an award place must be resolved.
- Exactly the allocated number of `Yes` advancements, and at most one `Alt`.
  Having no alternate is a warning.
- An unawarded regular or Judges award needs an explicit `YES` override.

## Conditional formatting worth keeping

Rows with an award get highlighted. Duplicate award labels get flagged.
Champion's rank within the advancing count is highlighted. The header lights up
once the Yes count equals the allocation. RG rank 1 is highlighted, and so are the Yes and Alt cells.

## Defects in the current workbook (do not port)

1. `NumberOfTeams` is referenced but **not defined**, so it evaluates to #NAME?.
   It is used in Overall Ranking (column V), in the row-banding conditional format
   and in the Area Deliberations rank lookups.
2. Overall Ranking (column V): every row references `U3` and the range `U$3:U$3`,
   so the ranking is meaningless. It is info-only, so nothing downstream breaks.
3. Robot Game Score 4/5 (columns G–H) point at `#REF!`. They are dead columns,
   since max RG uses rounds 1–3 only.
4. Header typo: "Innovattion Project Score" (column S).

## Judge-room input today

`FLL Judges Rubric Score and Comments Bioglow 2026.xlsx` has one sheet per judging
room (e.g. "CMSD1 2026 JRoom3A"). Each team block shows name and time, team number,
then an **IP** row and an **RD** row. Each row has two scores under each of Identify,
Design, Create, Iterate and Communicate (the 10 criteria), a total, and comments.
There is no CV row, because CV is derived from the tagged IP/RD criteria.
So a room's judges enter 20 numbers plus comments per team. GP comes from referees.

## Proposed data model

Store inputs only and compute everything else on read:

- `tournament` (config JSON from MAESTRO, emcee toggle, PINs)
- `division`, `team` (number, name, coach, pod, division)
- `judging_room`, `room_slot` (room, start time, team): set up by the JA in the morning
- `rubric_score` (team, area IP/RD, criterion, 0–4, entered_by, updated_at)
- `rubric_comment` (team, area, text)
- `robot_game_score` (team, round 1–3, score)
- `gp_score` (team, round 1–3, value)
- `award_assignment` (team, award label), `advancement` (team, Yes/No/Alt), `ja_note`
- `audit_log` (who changed what, when; useful when a score is disputed)

Because `browser-toast/core.js` already has the calculations, validation and
ceremony rendering, the web OJS can produce the closing ceremony and summary
directly. Excel export stays as a backup and offline fallback.

## Decisions (2026-12-05)

1. **Area Deliberations and GP Scores sheets are not used.** They are not ported.
2. **Rubric scores and comments go back to teams.** How they are delivered (printed,
   emailed, or something else) is still undecided and not urgent. The judge view stores
   comments per team and area (`IPC`, `RDC`), so any delivery method can use them later.
3. **Pods are used occasionally.** A pod is one judging pair or trio and the teams it sees.
   Small tournaments ignore them. Large ones use the Pod Analysis comparison to spot
   calibration differences. The Pods tab stays, and it is low priority.
4. **Robot game rounds:** assumed to be 3, as in the workbook.

## Judging rooms (built 2026-12-06)

Decided with Skip on 2026-12-06:

- **Rooms are not pods.** The Judge Advisor names rooms and gives each team a room and a
  time on the **Judging Rooms** tab, usually by pasting the judging schedule. The paste can
  be one row per team (room, time and team # columns, in any order) or a grid with rooms
  across the top and times down the side (`SheetPaste.parseSchedule`). Each team can also be
  edited in place. Rooms are stored on the team (`teams.room`, `teams.slot`).
- **One shared judge PIN, then pick a room.** The judge's session remembers the room
  (`sessions.room`, and the label becomes "Judge (Room 3A)" in the activity log). The server
  then sends that judge only the room's teams and entries, and refuses writes for other
  teams (403). This guards against mistakes, not against a judge who picks another room on
  purpose; the PIN is shared.
- **Judges see only their room.** There are no rankings, no other rooms and no other tabs.
  The Judge Advisor's **Open** button shows a room exactly as its judges see it.
- **Large buttons with the rubric's own wording** for levels 1-3 (`web/rubric.js`,
  transcribed from the season's rubric PDF; replace it each season). Level 4 asks for the
  required "How has the team exceeded?" comment (`IPX0`-`IPX9`, `RDX0`-`RDX9`).
- **No forced order.** Teams present in any order, so the sticky jump bar reaches every
  rubric group, the feedback page and the award candidates from anywhere. Each button shows
  whether that group is untouched, partly done or done.
- The Judging Session Feedback page is stored too: "Great job" and "Think about" for Core
  Values, IP and RD (`CVG`/`CVT`, `IPG`/`IPT`, `RDG`/`RDT`), and the Breakthrough, Rising
  All-Star and Motivate candidate ticks (`CANDB`, `CANDR`, `CANDM`). `IPC`/`RDC` (the older
  area comments) stay on the Judge Advisor's IP and RD grids.

Notes:

- An exceeds comment is kept if the score is later lowered from 4, so a mis-tap does not
  lose typed text. Anything that exports comments should use `IPX`/`RDX` only where the score is 4.
- With no rooms set up, a judge can choose **Score all teams**, which is the old behaviour.
- Scores imported from an Excel OJS have no exceeds comments, so imported 4s show as
  "comments needed" in the room summary.
- Changing rooms is refused while this device has unsent changes. A queued edit for a team
  that has since moved out of the judge's room is dropped with a message instead of retried.

## Testing and training

These replace the workbook's "Enter Random Scores" and "Clear all scores" macros
(the Testing & Training tab, Judge Advisor only):

- **Fill with random scores** fills blank robot game, rubric and GP scores, or all of them if asked.
  Each team gets an underlying skill level, so the rankings spread out the way real
  ones do. Award and advancement choices are left for the trainees, and a practice banner
  shows on every tab until the tournament is cleared.
- **Clear everything** (typed CLEAR) deletes all entries and the activity log. It keeps
  teams, names, PINs and settings, and starts a new tournament *generation*. Edits
  queued on an offline device before the clear carry the old generation, so the server
  refuses them (409) and the device discards them.

## Working offline

[Maestro management](maestro-management.md) adds teams and updates award allocations
in the live database, without regenerating or uploading workbooks.

The [emcee PIN and ceremony publication workflow](emcee-access.md) exposes only a
finalized script, without granting access to tournament inputs or rankings.

Web OJS is installable from Chrome on Android using **Install app / Add to Home screen**.
The manifest uses a stable app identity and `standalone` display so installed launches
omit the address bar; the reader can still request fullscreen separately. Installation
does not bypass sign-in or make a tournament available offline before it has been opened.
The build caches the manifest and launcher icons along with the app shell. Icons come
from the existing trophy SVG; regenerate them with
`node web-ojs/tests/pwa.test.mjs <Chrome executable> --generate-icons`.
After building, run the same command without `--generate-icons` to verify Chrome's
installability checks and an offline app launch.

Venue Wi-Fi is unreliable, so a device that has opened a tournament once keeps working
without a connection:

- **The site is saved on the device** by a service worker (`web/sw.js`). The build fills in
  the list of files `index.html` loads, stamped with the build version, so a deploy replaces
  the saved copy instead of mixing old and new files. Page loads try the network first, so
  everyone online gets a new deploy at once; with no connection the saved page opens. API
  calls never go through the service worker.
- **The last tournament data and the sign-in are saved too** (`ojs-state:<slug>` and
  `ojs-session` in localStorage), refreshed whenever new data arrives. A reload, or a tab the
  phone discarded, opens from them offline. Signing out deletes both. A 401 from the server
  (session ended, PIN changed) deletes them as well.
- **Unsent edits** stay in `ojs-pending:<slug>` as before and are sent when the connection
  returns. They survive sign-out. Resending is safe: the server ignores a value it already
  has. Requests time out after 20 seconds, so a stalled network counts as offline instead
  of hanging.
- **"All changes saved · ready offline"** in the header appears only when both the site and
  the tournament data are on the device. That is the cue that it is safe to leave the Wi-Fi.
- **Still needs a connection:** signing in, picking a judging room, setting the judging
  schedule, the Activity tab, and admin pages.
- **Same score edited on two devices while offline:** the first to reconnect wins. The other
  device is told its entry was not saved and is shown the value that was.

`tests/e2e.mjs` covers this end to end. It runs a judge through a proxy it can take down,
reloads twice with no connection, enters a score, reconnects, checks the score reached the
server, and checks that signing out leaves no saved data.
