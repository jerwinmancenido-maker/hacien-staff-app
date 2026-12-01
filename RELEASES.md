# HACIEN ERP — Release Notes

One entry per deploy, newest first. Every entry lists what was Added,
Changed, Fixed and Removed in plain words, the PRs included, the backup
the deploy sits on, and the rollback target. A deploy is not done until
its entry here is complete. A git tag (`release-N`) marks the deployed
code head.

## Release 15 — Dependency security bumps (2026-12-01)

Status: LIVE — deployed 2026-12-01, build completed ~22:02 PHT.
Deployed head: main 1dc560ecad9659d6cf1f6cdef4eb26efbd960fb1.
Hostinger build: 01a231e5-cbf0-7203-9459-29d0b91fcf46 (completed).
Archive: hsa-1dc560e-20261201.zip (44,874,231 bytes, sha256 babc4cda899ae2af7e5e0bb4c81fe1226c395a1faee1b8268d36108bbda6d945).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build.
Backup: live-backup-pre-release13-20261201.sql.gz (proven for Release 13; this release changes no data and has no migration).
Rollback: redeploy archive hsa-1be867e-20261201.zip (Release 14).
PRs: #421 (the change), #422 (release to main).

### Fixed
- Two packages under the app carried known security flaws, found by
  Hostinger's 2026-12-01 scan and triaged under dependency_vuln_triage:
  cross-spawn 7.0.6 -> 7.1.2 (critical on paper — a Windows-only flaw in a
  dev-only tool; not reachable on the live Linux app) and glob
  14.0.4 -> 14.0.7 (moderate; build-time tooling only). Lockfile only —
  no app code changed.

### Added / Changed / Removed
- Nothing added, changed or removed. The Prisma/effect item from the
  same scan stays parked by triage verdict: not reachable in the running
  app, waiting on a Prisma release whose @prisma/config pins
  effect >= 3.22.1.

## Release 14 — Row fade softened (2026-12-01)

Status: LIVE — deployed 2026-12-01, build completed ~17:09 PHT.
Deployed head: main 1be867e8aa5c69b3c910eb077e20f302c049e158.
Hostinger build: 01a230da-dcec-7389-a966-7b0d3d1c545c (completed).
Archive: hsa-1be867e-20261201.zip (44,873,983 bytes, sha256 83ca13a87fb94e63b6a4f2bbf6ae529ffaf9b6188c78a11ad05341d726dfffe4).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build.
Backup: live-backup-pre-release13-20261201.sql.gz (proven for Release 13; this release changes no data and has no migration).
Rollback: redeploy archive hsa-6ab3598-r13.zip (Release 13).
Measured proof (local instances, medians of 3 runs): before, row 4 settled 346ms after rows appeared with an 83ms stagger gap behind row 1; after, rows 1 and 4 settle together (gap 0ms) at 210ms.
PRs: #418 (the change), #419 (release to main).

### Changed
- List rows now appear in one quick beat (100ms, all rows together)
  instead of fading in one after another over up to 270ms. Jerwin
  called the old fade slow-feeling; the fade itself came from the
  Release 12 display fix, and Release 13 measured it as the main
  reason lists felt slow.

### Added / Fixed / Removed
- Nothing added, fixed or removed.

## Release 13 — Look & Feel Phase 1b (2026-12-01)

Status: LIVE — deployed 2026-12-01, build completed 13:43 PHT.
Deployed head: main 6ab35982cd70a24fb560d9f24bdd974a1af561e0.
Hostinger build: 01a2301e-b494-727b-893d-34292c5b206e (completed).
Archive: hsa-6ab3598-r13.zip (44,873,277 bytes, sha256 9b0af0f646f8fc18c21f7bc3f412e333326284249cf4e0f0530edf5649b176fc).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build.
Deploy note: the first upload route failed three times (connection drop, then a TUS 404); the upload landed via the Location-URL route in deploy13_upload.py and the archive read back clean before the build was started.
PRs: #414 (the batch), #416 (multi-pass fix round), #415 (release to main).
Backup before deploy: live-backup-pre-release13-20261201.sql.gz
(86,843 bytes, 69 tables, sha256 2de0121e3bf967c9b930f8031ae6d1393d75cc949d9cb60463e84796c5903e55).
Rollback: redeploy archive hsa-ea0dfe5-20261130.zip (Release 12).

### Added
- A motion on/off switch in the account menu — turning it off stops the
  app's animations for that user; the app also honours the device's
  reduced-motion setting.
- Home money figures count up the first time Home opens in a session;
  the final figures are exact to the centavo.
- Small pop-up confirmations (toasts) for saves and actions, a
  "Saving… / Saved ✓ / Not saved — Retry" status beside save buttons,
  and a spinner on save buttons while a save runs (41 buttons).
- Undo on "Reminder done" and on hiding the sidebar.
- Loading placeholders shaped like the real lists for Sales Orders,
  Quotes, Purchase Orders and Customers, so pages no longer jump when
  data lands.
- A brief "won" tick when a quote converts into a sales order.
- Copy buttons (TIN, bank details, tracking) now confirm "Copied ✓".
- A sound-preview page for judging the three planned app sounds —
  local testing only; it does not exist on the live site.
- Buttons press down slightly under the finger/cursor; rows and tabs
  fade in gently; the first field with an error is focused after a
  failed save; empty lists explain themselves in one line.

### Changed
- "Change vs last month" on Home always shows the peso change in full;
  the percent is capped at "Up/Down 999%+" when last month was under
  ₱10,000 (it could previously show figures like "Up 13111%").
- Reminder "Done" buttons have a full 40px tap area on phones even
  though the button itself stays 30px.
- Money columns line up digit-for-digit in more places (tabular
  numbers), and keyboard focus rings are clearer.

### Fixed
- The count-up could flash negative numbers mid-animation on figures
  that start below zero — clamped.
- Loading placeholders re-measured against the real lists; they now
  match within about a pixel on desktop and phone.
- (Multi-pass fix round, PR #416) "Retry" beside a failed save skipped
  the quote/order editors' own confirm prompts — it now runs them,
  exactly like pressing Save.
- (PR #416) Marking a reminder Done (or Undo) failed silently if the
  save failed — it now shows an error and the reminder is unchanged.
- (PR #416) A browser with storage blocked could trap the page move
  right after a quote converts to an order — fixed.
- (PR #416) Sticky error pop-ups could be pushed out by newer pop-ups
  before being read — errors are now evicted last.
- (PR #416) The sound-preview page broke on browsers without Web Audio
  and leaked audio contexts on repeated clicks — fixed (local only).
- (PR #416) One automated test closed the wrong month at calendar
  boundaries (it used the UTC month; the app dates documents by
  Manila time) and failed every month rollover — the test now closes
  the Manila month. The app's own future-month guard in period close
  had the same UTC skew in the first hours of the 1st (it could refuse
  to close the current Manila month as future) — the guard now also
  uses Manila time. It only ever refused a close, never allowed a
  wrong one.

### Removed
- Nothing removed.

## Release 12 — Look & Feel Phase 1a (2026-11-30)

PRs: #412 (the batch), #413 (release to main). Deployed head: main
56c9a4c5. Backup: live-backup-pre-release11-20261130.sql.gz (the
Release 11 backup; no data changes in this release). Rollback:
hsa-8589631-20261130.zip (Release 11).

### Added
- Reasons shown on disabled buttons (why Print/Void/Delete is greyed).
### Changed
- Sales Orders progress bars compressed so the page fits a laptop
  screen without sideways scrolling; the Expected column hides on
  narrow screens.
- "Supplier POs" renamed "Purchase Orders" across the app.
- Warning banner text darkened for readability; the Close Month button
  is now the red danger style; page language set to Philippine English.
### Fixed
- Spacing on Home's non-VAT figures and the messages footnote.
### Removed
- Nothing removed.

## Release 11 — Books, payables and the fix waves (2026-11-30)

PRs: #352 (release vehicle) carrying #345–#350, #354–#362, #363–#378,
#379–#387, fix waves #388–#400 and #401–#410, display fix #411.
Deployed head: 85896312. Backup: live-backup-pre-release11-20261130.sql.gz
(67 tables, sha256 c8395cd896e72951b3a145fdb8991af5706867ffac3ab31126ef58433efe9e8c).
Rollback: the pre-Release-11 live archive.

Summary (backfilled): dashboard sales counting confirmed orders, the
approvals inbox, supplier payment requests, alert rules, payment-terms
presets, collection deduction rows (withholding entered at collection
from the actual certificate), the online-store order intake, searchable
dropdowns and duplicate warnings — plus three review-round fix waves.
Full detail lives in the Release 11 go-live handover in the vault.
