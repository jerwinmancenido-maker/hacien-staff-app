# HACIEN ERP — Release Notes

One entry per deploy, newest first. Every entry lists what was Added,
Changed, Fixed and Removed in plain words, the PRs included, the backup
the deploy sits on, and the rollback target. A deploy is not done until
its entry here is complete. A git tag (`release-N`) marks the deployed
code head.

## Release 19 — Checkbox look + Create POs bulk confirmation (2026-12-03)

Status: LIVE — deployed 2026-12-03, build completed 12:01 PHT.
Deployed head: main 1668498f97448520030318fc7e09fcdeb17fbe85.
Hostinger build: 01a23a0f-1b13-73f8-8f92-74f2a07057c6 (completed 2026-12-03 12:01:28 PHT).
Archive: hsa-1668498-20261203.zip (45,044,981 bytes, sha256 fc7ac63f61aa595f4a572add69200317bd3d3447f8caedcbc8b720e86d23a901).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build; the live CSS asset carries the new bulk-confirmation rules.
Backup: live-backup-pre-release19-20261203.sql.gz (92,851 bytes, 71 tables, sha256 82d30b0c03e6ed8221fa9446122a2d926d6b95582e967cbbffb45dcb28d5e41a) — a fresh export taken before this deploy and proven before use (gzip integrity, full table count, login-critical tables present).
Rollback: redeploy archive hsa-72c4ae1-20261202.zip (Release 18).
PRs: #436 (checkbox look + bulk confirmation to staging), #437 (release to main).
Migration: none — CSS-only change.
Review: Review Board round 120 signed delta-complete, 9.5/10, zero findings. Gate chain: full local gate at the PR head (369 files / 3,144 tests), cold review clean, scenario hunt's four minor breaks fixed and re-reviewed clean, GitHub verify green at both PR heads.
Known limits: the phone-width speed leg (the four main lists at phone width) is NOT RESOLVED — two measurement attempts were swamped by other lanes' work on the shared server (same-head control runs swung ±27–42%), so no honest pass or fail could be read. Desktop speed passed (Release 19 faster than Release 18 on every measure) and the Customer save passed (+1.8%, inside the 5% band). Jerwin accepted the phone-speed gap as named on 2026-12-03 before the deploy; the measurement stays scheduled to run in a quiet server window for the record.

### Added
- Create POs bulk confirmation: when every open line is selected, the select-all row takes a blue wash and shows the label "— all open lines selected"; untick any line and both clear instantly. It is pure CSS keyed on the select-all box's own state — no behaviour change.

### Changed
- One unified checkbox look for the 37 standard and bare-native checkboxes (the Step 2 census's Kinds A + B): the same painted box everywhere — 18px on desktop, 32px on phones, blue fill, and a tick that draws itself in over 250ms when ticked. The bespoke Kind C boxes (Create POs rows, the withholding picker) keep their native rendering.

### Fixed
- Dark mode: unchecked checkboxes rendered as solid white squares; they are now dark boxes with a visible border.
- The bespoke Create POs and withholding-picker boxes keep their keyboard focus ring — the new painted focus style no longer suppresses it on those surfaces.
- The withholding picker's checkbox keeps its original spacing (a small top nudge the unified hand-back had flattened).
- On very old WebKit (iOS 15 and earlier) an unchecked box in dark mode could show a phantom tick; the hidden tick now carries the vendor-prefixed clip as well.

### Removed
- Nothing removed.

## Release 18 — Editor phone fix (2026-12-02)

Status: LIVE — deployed 2026-12-02, build completed 21:37 PHT.
Deployed head: main 72c4ae17d628ac262d94b0922cc6299ef51d88e7.
Hostinger build: 01a236f7-4ac8-71b0-9f63-455dada88c4d (completed 2026-12-02 21:37:33 PHT).
Archive: hsa-72c4ae1-20261202.zip (sha256 fd8c80656c87639c467b21913c62dc4e059ca21e7e33283b5995fbf501c3cc4e).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build.
Backup: live-backup-pre-release18-20261202.sql.gz (71 tables, sha256 83a50f62d5aa0676f65f8ac4c03d2cbda4385c36e9262a88a0205faec1780b76) — a fresh export taken before this deploy.
Rollback: redeploy archive hsa-1c58ae6-20261202.zip (Release 17).
PRs: #432 (editor phone fix to staging), #433 (release to main).
Migration: none — CSS-only change.
Known limits: the other entry tables (receiving, returns, supplier bills/payments, collections, create-POs, delivery entry) still side-scroll on phones — a named follow-up batch, not part of this release; the closed-select company-name truncation at 390px is pre-existing and out of scope.

### Added
- Nothing added.

### Changed
- Nothing changed beyond the fix below.

### Fixed
- On phones, the quote editor's item cards now use the approved layout: the product sits on top, then Qty / Unit / Price full-width underneath, the item actions live in a proper 40px button row instead of a cramped block over the search box, and the card layout now covers screens up to 767px wide — the in-between squeeze zone Jerwin's screenshot showed is gone.
- The Sales Order and Purchase Order editors stack their fields on phones, but Qty, Unit, Supplier, Unit cost, Price and withholding were crushed to a few pixels wide — a line could be read but barely edited. They now open at full usable width.
- The editor top bar's hint text was clipped at the phone screen's right edge; it now gets its own full-width row on phones.

### Removed
- Nothing removed.

## Release 17 — Look & Feel Phase 3 (phone batch) (2026-12-02)

Status: LIVE — deployed 2026-12-02, build completed 20:35 PHT.
Deployed head: main 1c58ae683da9a47a22c3af4707f6738fa5edd02c.
Hostinger build: 01a236be-6890-71a9-9135-b89101bce14c (completed 2026-12-02 20:35:24 PHT).
Archive: hsa-1c58ae6-20261202.zip (sha256 d1a3e1a9a01bb085a2b34c9cb526941c527d5ecb85a1bbcf9ec631cb88e82c0e).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build.
Backup: live-backup-pre-release17-20261202.sql.gz (70 tables, sha256 46c1ca4fafd0570337b1e18aeb4adc3251afd84fea16bdeb274fe23304a61c99) — a fresh export taken before this deploy because the release carries a migration.
Rollback: redeploy archive hsa-434b04c-20261202.zip (Release 16).
PRs: #429 (Phase 3 batch to staging), #430 (release to main).
Migration: 20261202120000_push_subscription — additive; one new table (PushSubscription) holding each device's phone-alert subscription.
Known limits: a duplicate approvals push is possible under concurrent quote edits (worst case one extra counts-only push); if the push-status read fails, the Phone alerts toggle falls back to the browser's own state.

### Added
- Phone alerts (web push): when something needs you — approvals waiting, goods received, a collection recorded — your phone gets an alert even with the app closed. The switch is "Phone alerts" in the bell panel. The lock screen shows only the section and a count (for example "9 approvals waiting"), never customer names, amounts or document numbers. The live VAPID keys were set in hPanel the same day.
- The installed app's home-screen icon shows an unread badge with the same count as the bell.
- A Ctrl/⌘K search palette: press it anywhere, type, and jump straight to a record; plus safe keyboard shortcuts for common moves.
- Record pages slide in on phones instead of cutting straight to the new page.
- List pages become cards on phones — one record per card, everything readable without sideways scrolling; the Books registers stay tables and still fit.
- The app is installable with a proper icon, and the installed app's title bar is Deep Navy (the installed app only — nowhere else in the app).
- A short tap buzz on save and on error for Android phones, riding the existing sound switch (on only if your sounds are on).

### Changed
- Phone text is now 13px for body text with an 11px smallest size, set on its own — no longer tied to the old whole-screen shrink, so words are readable while the layout keeps its size.
- Phone tap targets are floored at 40px, so small buttons are still easy to hit.

### Fixed
- The two carried-over phone fixes were folded into the tables-to-cards work: list content that used to run off the phone screen or hide columns now shows in full on the card.

### Removed
- Nothing removed.

## Release 16 — Look & Feel Phase 2 + speed & unsaved-changes additions (2026-12-02)

Status: LIVE — deployed 2026-12-02, build completed ~05:36 PHT.
Deployed head: main 434b04c9095ee998a33567e004f3b1cec8be0974.
Hostinger build: 01a23387-c1ec-736b-bfde-92606f2348e3 (completed).
Archive: hsa-434b04c-20261202.zip (44,968,373 bytes, sha256 56e43193537a77cf35bfa47870dad45e1bac3d5e1b56e8ad8936aba69bfbd5bd).
Live smoke: GET https://app.haciensolutions.com/login returned 200 on the new build.
Backup: live-backup-pre-release16-20261202.sql.gz (86,844 bytes, 69 tables, sha256 86039397233b7eca3a8f8e24cabc21ddb007b0be4c60c0724c57c311d3aa2684) — a fresh export taken before this deploy because the release carries a migration.
Rollback: redeploy archive hsa-1dc560e-20261201.zip (Release 15).
PRs: #424 (Phase 2 batch), #425 (first release to main), #426 (the additions), #427 (final release to main).
Migration: 20261201230000_notification_read — additive; one new table (NotificationRead) holding each user's notification read state.

### Added
- A notification bell whose badge counts what you have not read yet — approvals waiting, overdue receivables, billings due, goods received, collections — per user; opening the bell and clicking items marks them read.
- Three soft synthesized sounds (success, error, notice) behind a top-bar Sound switch, off by default and remembered per user.
- Skeleton placeholders on the remaining list and record pages, so a page shows its shape while it loads instead of a blank.
- An "Unsaved changes" warning: signing out with unsaved edits in any of the 26 document and record editors asks first — Cancel keeps you in the editor, "Sign out anyway" leaves. Saving clears it. Click-only edits (like Add line) count, not just typing.
- An offline notice when the connection drops, a glow on file drop zones, and relative time labels ("5m ago") that tick live with the exact time on hover.

### Changed
- Repeat visits are faster: a page you opened in the last 30 seconds comes back instantly instead of reloading.
- Dark mode's faintest text is brighter (#8B96B0) so small labels stay readable; light mode untouched.
- Contacts and Items lists use the same filter pattern as the other lists; search results show amounts and dates; a list keeps your scroll place when you come back to it.
- Contact, cash transfer and supplier payment pages use the full width with tabs, like the other record pages; the sidebar highlight glides to the current page.
- Marking all notifications read shows the result instantly, and rolls back with a notice if the save fails.

### Fixed / Removed
- Nothing fixed or removed beyond the above.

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
