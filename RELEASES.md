# HACIEN ERP — Release Notes

One entry per deploy, newest first. Every entry lists what was Added,
Changed, Fixed and Removed in plain words, the PRs included, the backup
the deploy sits on, and the rollback target. A deploy is not done until
its entry here is complete. A git tag (`release-N`) marks the deployed
code head.

## Release 39 — LEAD-2026-000023 guard: placeholder message blanked and flagged at intake (2027-01-02)

Status: LIVE — deployed 2027-01-02 on Jerwin's go (main chat, 2027-01-02 ~12:04 PHT, "All as recommended", item 1: merge the LEAD fix pair and ship the ERP half as its own small release now, not waiting for a bigger batch). One PR — the ERP half of the LEAD-2026-000023 fix pair: the website chat AI emitted "<UNKNOWN>" as the customer's need on the first real website quote request (2026-12-28) and the ERP stored it as the lead's message, because no content check existed on that path. The guard blanks a whole-value placeholder at intake and flags the lead; the lead is still accepted and the original payload is stored verbatim. The website half of the pair merged separately in the Website lane (website PR #142, website main f9d5d88, merge only — it rides the next website window; nothing deployed there).
Deployed head: 0e60effc58e9e5f17a1c406eaa225fe44b135add (PR #597 merge commit 9748a9dbbd8ba8f016981b9f02b727a0b8476347 + the APP_RELEASE → 39 bump commit 0e60effc58e9e5f17a1c406eaa225fe44b135add).
Deploy completed: 2027-01-02 14:38:35 PHT (build completed; served proof immediately after).
Hostinger build: 01a2d51e-3d18-73c6-b2e9-cb7f20b519e7 (state completed; build script live:build — the migration below ran inside the build, before the new code served).
Archive: hsa-0e60effc-20270102.zip (46,308,396 bytes, sha256 17b5b810460a53b79736865f9eaf816f37717972bfd6635aa55c3cf8fdc3968c), built by git archive of the deployed head and hash-verified after transfer; the upload's landing was proven by the from-archive settings read (root directory jerwinmancenido-maker-hacien-staff-app-0e60effc).
Backup: u981195404_7Yzwf-pre-r39-deploy-2027-01-02.sql.gz (4,175,854 bytes, sha256 f3f77392594a39a6913056a9f08010ae2898f0a4aa85c9d676cd55df7cc04bed — the file is plain SQL despite the .gz name), the pre-Release-39 export of the live database (phpMyAdmin export route), restore-proven before use: loaded clean into a scratch MariaDB (hacien_r39_restore, left in place as proof) with 88 tables and matching anchors (User 5, Lead 28 — LEAD-2026-000023 read back RECEIVED — and Marco's invited user present).
Migration: YES — 20261228140000_lead_message_placeholder adds one column, Lead.messagePlaceholder (Boolean NOT NULL DEFAULT false). Proven on live after the build by phpMyAdmin read-back: the _prisma_migrations row is finished (finished_at 2027-01-02 06:38:12 UTC, inside the build window; rolled_back_at NULL) and the column reads back tinyint(1), NOT NULL, DEFAULT 0. The migration is additive only, so a code rollback to Release 38 leaves the column in place, inert to Release 38.
Gates: full gate GREEN at the rebased head 108cda80ab98bec2ac1f93b96a3c48554d414ed9 (the PR branch rebased onto main 2b4276b4; range-diff proves it patch-identical to the reviewed head d36cbdb6): install 0 (531 packages added, 532 audited) · format 0 · validate 0 · migrate deploy 0 on a fresh test DB · DB 1,262 passed / 0 failed · typecheck 0 · lint 0 · build 0 · unit 3,947 passed / 1 failed / 1 skipped — the one failure tests/no-delete.test.ts, the recorded ESLint-in-test 30-second timeout flake, adjudicated with proof: a standalone probe of the test's own ESLint operation measured 30,237 ms and returned the correct rule hits under heavy server load (load average 5.3–8.4), two scoped re-runs at the exact head timed out the same way, and PR #597 touches nothing in that path; tests/seed.test.ts passed inside the unit suite. At the final head 0e60effc, a scoped verification passed the release-version-line test 3/3 and the full unit re-run showed the same single flake only. Three earlier gate attempts at this head are NOT counted, and are recorded here so they are never mistaken for code failures: the gate harness sourced an env file that sets NODE_ENV=production, so npm ci silently skipped devDependencies (192 of ~532 packages installed), the missing tools failed the unit/DB/typecheck/lint jobs on startup, and the Next build's automatic install of @types/react and @types/node edited the package files mid-run, which looked like a second actor working in the tree. The fourth run corrected the environment (NODE_ENV unset), and a hash tripwire on the package files stayed silent through every job.
Reviews: PR #597 stood CLEAR-with-Minors from its original full review at d36cbdb6 (full gate ALL GREEN + panel consensus); the rebase was proven patch-identical, so the verdict carries to the shipped head. The recorded Minors are carried as noted items on PR #597, non-blocking — the behavior-relevant one: the placeholder matcher strips only trailing .!? punctuation, so a whole-value sentinel carrying a trailing comma, semicolon or colon would still be stored verbatim (the website-side guard strips the wider set).
Live smoke: curl smoke 3/3 after the build (/login 200 · root 307 → /login · gateway POST without a key 401). Signed-in check PASSED (saved "ADMIN LOG IN" entry): the sidebar reads "HACIEN Staff · Release39", the leads list loads (28 leads) with LEAD-2026-000023 open as Received; signed out at the end, nothing changed.
Auto-deploy note: the Hostinger git auto-deployments setting for app.haciensolutions.com read is_enabled = false before the deploy and again after the build — no flip at any point in this release.
Rollback: redeploy archive hsa-916ed7d0-20270101.zip (Release 38, build 01a2cd5c-ee3a-7ac0-b59b-b00ad18e784b, tag release-38) with the pre-R39 backup above as the data floor. The messagePlaceholder column is additive — Release 38 code ignores it, so it stays in place on a code rollback.
PRs: #597 (lead placeholder guard). Release diff (the branch + the bump, on top of main 2b4276b4): 12 files, +470/−15.
Migration: YES — 20261228140000_lead_message_placeholder.

### Added
- The intake placeholder guard: a whole-value placeholder (e.g. "<UNKNOWN>") arriving as a website lead's message is blanked at intake and the lead is flagged (the new Lead.messagePlaceholder column); the lead is still accepted and the original payload is stored verbatim.
- The staff notification email now shows the anomaly when a flagged lead arrives.
- The lead screen now surfaces the submitted requirements lines, read-only.
- A hide-test/monitoring toggle on the leads list.

### Changed
- APP_RELEASE 38 → 39.
- "Agreement accepted" on the lead screen now formats its timestamp in PHT.

### Fixed
- A website chat placeholder could be stored and presented as a real customer message (LEAD-2026-000023 arrived with Message = "<UNKNOWN>" and no requirements); whole-value placeholders are now blanked and flagged at intake instead.

### Removed
- Nothing.

## Release 38 — Two-step follow-ups: secret replace-lock, password-guess limits, wrong-code cap (2027-01-01)

Status: LIVE — deployed 2027-01-01 on Jerwin's go (main chat, 2026-12-31 22:59 PHT: open Duet's bus message 20261231T225930-duet-b7240f and follow its steps in that order), with the order's own stop built in: merge first, then wait for Duet's CLEAR TO DEPLOY on the merged head before deploying. The steps closed in order: the Hostinger auto-deploy setting for app.haciensolutions.com was read back OFF before the merge; the fresh pre-deploy backup was restore-proven; PR #603 merged the two-step follow-ups branch at its exact head 0eec6129 onto main 2d40d623, plus the APP_RELEASE → 38 bump, giving merged head 916ed7d0; Duet compared the merged code against 0eec6129 and checked the CI run on main at that head, then sent CLEAR TO DEPLOY naming commit 916ed7d0 (bus 20261231T234939-duet-0b7807, 2027-01-01 00:49 PHT); exactly that head was deployed. No migration, no env change. One Duet-built, panel-reviewed fix set — the follow-ups to Release 37's two-step work: an existing two-step secret can no longer be replaced without turning it off first, password guesses are now limited on two-step setup and on change-password, and wrong two-step codes are capped at 30 in 30 days.
Deployed head: 916ed7d052790bb2237956f5b1127845b810f074 (PR #603 merge commit 644c3e087778fe98c52ced816008312afada9c10 + the APP_RELEASE → 38 bump commit 916ed7d052790bb2237956f5b1127845b810f074).
Deploy completed: 2027-01-01 ~02:30 PHT (build window 02:29–02:31 PHT; served proof immediately after).
Hostinger build: 01a2cd5c-ee3a-7ac0-b59b-b00ad18e784b (state COMPLETED; build script live:build — no migrations in this release).
Archive: hsa-916ed7d0-20270101.zip (46,299,999 bytes, sha256 31cc59bb3406932056696207d3549257e9c86d54a1884b2b89d25b70b24e2975).
Backup: u981195404_7Yzwf-pre-r38-deploy-2026-12-31.sql.gz (528,234 bytes gzipped, sha256 51e2bf0ee2b3256aba2c7c30ddcbd57ae4bf3e362a2eccbddfd0949b1a0916c0), the pre-Release-38 export of the live database taken before the merge (phpMyAdmin export route), restore-proven before use: loaded clean (exit 0) into a scratch MariaDB (hacien_r38_restore_test, left in place as proof) with 88 tables and counts matching the live read taken minutes earlier (User 3, Lead 26 — LEAD-2026-000023 read back RECEIVED — Item 916, LoginAttempt 73, StoreCatalogueItem 18, SalesOrder 4); the admin anchor row read back present and the User.totpLastStep column present (the post-Release-37 state).
Gates: Marco's local gate at the branch head 0eec6129 on 2026-12-31: unit 3,934 passed / 1 failed / 1 skipped (3,936) — the one failure tests/no-delete.test.ts, an ESLint sweep 30-second timeout under full-suite load; a scoped re-run of that file alone at the same head passed 9/9, a proven load flake — typecheck 0 · build 0. The DB-backed steps could not run locally at that head (the scenario MySQL at 127.0.0.1:3316 was unreachable, P1001; the same gap stood at the earlier 399bfbc8 gate and is recorded there). The gap is closed by GitHub CI run 52984328517 at the same head 0eec6129: every step passed, the DB suites included (unit, migrate, DB, typecheck, lint, build), checked by Duet through the GitHub API. At the merged head 916ed7d0, Duet's pre-deploy check compared the merged code with 0eec6129 and verified the CI run on main at that head before issuing CLEAR TO DEPLOY; a scoped release-version test at the bumped tree passed 3/3. No full local gate was run at the merged head — the merge is the branch plus the release-line bump only, and Duet's comparison covers the identity.
Reviews: Marco's review of the bundle at 399bfbc8 closed CLEAR-with-Minors on 2026-12-30; the branch that shipped is patch-identical to that bundle, rebased onto main 2d40d623 as 0eec6129 and carrying the tests-only fix from 24a87be2. Consensus complete before the go: Grok AGREE and OpenBot AGREE at 24a87be2.
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; the gateway endpoint without a key returns 401; protected paths redirect to /login. Signed-in check PASSED — run by Marco in Jerwin's own Chrome after the deploy (step 5 of Duet's order): admin sign-in works, the sidebar reads "HACIEN Staff · Release38", the dashboard renders normally, and no two-step code was asked (Jerwin's account has two-step Off, as recorded at Release 37). The rollback trigger is stood down.
Auto-deploy note: the Hostinger git auto-deployments setting for app.haciensolutions.com read is_enabled = false before the merge and after the build — no flip at any point in this release.
Rollback: redeploy archive hsa-42068322-20261230.zip (Release 37, build 01a2c357-e5e1-76b0-9066-4ab289aa44b6, tag release-37) with the pre-R38 backup above as the data floor. This release carries NO migration and no data change, so an archive redeploy rolls the app back cleanly.
PRs: #603 (two-step follow-ups). Release diff (the branch + the bump, on top of main 2d40d623): 9 files, +346/−46.
Migration: NO.

### Added
- A cap on wrong two-step codes: an account takes at most 30 wrong codes in 30 days.
- Password-guess limits on two password checks that did not have them: setting up two-step, and changing the account password.

### Changed
- APP_RELEASE 37 → 38.
- An existing two-step secret can no longer be replaced in place: it must be turned off first, and turning it off asks for the account password.

### Fixed
- Setting up two-step again could replace a live two-step secret without the account password, swapping in a secret the account owner does not hold; setup now refuses while a secret is active, and removing the old secret requires the password.

### Removed
- Nothing.

## Release 37 — Sign-in and password-reset hardening: M6/N6 + N8 (2026-12-30)

Status: LIVE — deployed 2026-12-30 on Jerwin's go (merge + deploy go for exactly these two heads, main chat, 2026-12-29 19:39 PHT, with his added condition that nothing goes live until he replies after the four preconditions). The preconditions closed in order: Grok AGREE and OpenBot (ERP Lead) AGREE on N8 (verified first-hand from Grok's bus message 20261229T195021-grok-766e94); the fresh backup was restore-proven; the rollback plan was filed before the deploy; and the TRUSTED_PROXY_COUNT condition closed last — the read-only env NAME check found the name present in the live env list with its value hidden from this seat, the deploy stopped and told Jerwin exactly as he instructed, and Jerwin confirmed from hPanel, word for word: "It's 1 — go ahead and deploy" (main chat, 2026-12-30 03:43 PHT). TRUSTED_PROXY_COUNT = 1 is the value the code default and .env.example assume, behind Hostinger's LiteSpeed proxy. No env variable was replaced, re-saved or PUT at any point. Two Duet-built, panel-reviewed auth fixes land together: the M6/N6 bundle (forgot-password rate limiting, the reset-key poisoning guard, the TOTP replay claim) and its N8 follow-up (two-step code guesses get their own count).
Deployed head: 4206832252ec447be279e3f41061164785fee914 (PR #598 merge commit d97096dba4479d2ac291595c0fe25aec3a3189e7 + PR #599 merge commit 91b2b38915586f2e34dd2bb1ae60953ef5852dfe + the APP_RELEASE → 37 bump commit 4206832252ec447be279e3f41061164785fee914).
Deploy completed: 2026-12-30 03:48 PHT (build completed; served proof immediately after).
Hostinger build: 01a2c357-e5e1-76b0-9066-4ab289aa44b6 (state completed; build script live:build — the migration below ran inside the build, before the new code served).
Archive: hsa-42068322-20261230.zip (46,303,112 bytes, sha256 e3468d353224c37988735596874922b4f9b1ccfbddb06f440b9e8359519d484f), verified to carry APP_RELEASE = 37 before upload; the upload's landing was proven by the from-archive settings read (root directory jerwinmancenido-maker-hacien-staff-app-42068322).
Backup: u981195404_7Yzwf-pre-r37-deploy-2026-12-30.sql.gz (250,003 bytes gzipped, sha256 4a0c3481e96c2387964e10212798e118a7d9e220c718700afb95982e0e30c1a8), the pre-Release-37 export of the live database taken before the deploy (phpMyAdmin export route), proven before use (gzip integrity with an exact byte-count round-trip — 1,937,001 bytes uncompressed — and 88 CREATE TABLEs) AND restore-proven: loaded clean (exit 0) into a scratch MariaDB (hacien_r37deploy_restore, left in place as proof) with 88 tables and matching counts (User 3, Lead 24 — LEAD-2026-000023 read back RECEIVED — Item 21, StoreCatalogueItem 18; the Jerwin admin row read back exact). One recorded wrinkle: the dump does not load on MySQL 8 (a MariaDB curdate() expression in CollectionAllocation); live is MariaDB and loads it cleanly, so any data restore uses the MariaDB/phpMyAdmin route named in the rollback plan.
Migration: YES — 20261227220000_totp_last_step adds one nullable column, User.totpLastStep (int). Proven on live after the build by phpMyAdmin read-back: the _prisma_migrations row for it is finished (finished_at 2026-12-30 03:47:58 PHT, inside the build window; rolled_back_at NULL) and the column reads back int(11), nullable YES. live:build runs prisma migrate deploy before next build, so the column existed before the new code served.
Gates: the pair was gated in full at its exact branch heads on 2026-12-29 after the rebase onto Release 36, the rebase identity proven pure (range-diff patch-identical to the originally gated heads except one prisma/schema.prisma whitespace resolution). M6/N6 at 3407df186ed89c60726fcf44793a02cbb981fdb7: install 0 · prisma format --check 0 (the inherited base drift resolved on R36 main) · validate 0 · unit 3,918 passed / 0 failed / 1 skipped · auth-hardening 19/19 · DB 1,256 passed / 0 failed · TOTP claim suite 2/2 · typecheck 0 · build 0 · lint 0. Its scen-DB migrate step's first attempt exited 1 with P1001 (the spine MySQL unreachable at that moment — the known local flap, NOT a migration defect): a scoped re-run on a freshly created scen DB exited 0 with all migrations applied including 20261227220000_totp_last_step, and the column read back. N8 at 91c5b50dcfc9f8443f76c7e6282a0644635f87b5: install 0 · format 0 · validate 0 · migrate deploy 0 inside the gate · unit 3,923 passed / 0 failed / 1 skipped · auth-hardening 24/24 · DB 1,256 passed / 0 failed · claim 2/2 · typecheck 0 · build 0 · lint 0. No DB flakes at either head. tests/seed.test.ts passes at both heads, 15/15, on Node v22.23.5 (Duet's Node 20 failure does not reproduce on Node 22). The bump head 42068322 was gated scoped (release-version tests 3/3, typecheck 0, build 0).
Reviews: delta review after the rebase — the original verdicts carry (identity clean): both heads stand CLEAR-with-Minors from the original gate; Minors are recorded on the PRs as noted items, including the corrected N8 odds figure (≈1 in 33,000 per round) carried in PR #599's body.
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; the root path redirects to /login (307); the gateway submissions endpoint POSTed without a key returns 401; the pricelist operate page refuses an unauthenticated hit (307 to /login). Not smoke-tested: any post-login page — the desk holds no live credentials — so Jerwin runs the five signed-in checks himself (normal sign-in, sign-in with the two-step code, forgot password, an invited user setting a password, admin sign-in); the rollback trigger stands until they pass: if staff cannot sign in, roll back to Release 36 first and report after.
Auto-deploy note: the Hostinger git auto-deployments setting for app.haciensolutions.com read is_enabled = true after Release 36 (recorded in that entry as found). Under Jerwin's authorization in this release's go, it was turned OFF before the merges and read back is_enabled = false, so the merges could not self-deploy. The R36 finding is closed.
Rollback: redeploy archive hsa-4061b55b-20261228.zip (Release 36, build 01a2bbd9-021d-7424-ad0d-880c036d341c) with the pre-R37 backup above as the data floor (rollback plan: release-37-rollback-plan-2026-12-29.md). The totpLastStep column is additive and nullable — Release 36 code ignores it, so it stays in place on a code rollback.
PRs: #598 (M6/N6 auth hardening), #599 (N8 two-step guess count). Release diff (the pair + the bump, on top of the Release 36 note commit): 14 files, +720/−25.
Migration: YES — 20261227220000_totp_last_step.

### Added
- A per-user record of the last accepted two-step code step (the nullable User.totpLastStep column) — the database half of the replay protection under Fixed. No new pages or screens.

### Changed
- APP_RELEASE 36 → 37.
- Forgot-password requests are now rate-limited: per email (3 per 15 minutes, 10 per rolling 24 hours), per IP (10 per 15 minutes), with caps on reset-row writes (a shared pre-write cap for unknown IPs and a per-IP write cap). Blocked requests are answered the same generic way as before, so the form reveals nothing new.
- Two-step (TOTP) sign-in codes are now claimed atomically against the new column: each code step can be accepted once only.
- Two-step code guesses now count against their own attempt counters, so a successful password step no longer resets the guess count.

### Fixed
- A two-step code could be replayed inside its validity window; the atomic claim closes that — first claim wins, replays and older steps are refused, and parallel submits have exactly one winner.
- A password holder could interleave successful password steps to earn more than five two-step code guesses per window; guesses keep their own count now, so the cap holds.
- Sign-in now refuses an email whose folded form contains a colon, so a crafted address cannot poison the password-reset attempt counters (the rst: namespace guard); the refusal is the generic wrong-credentials answer, with no oracle.

### Removed
- Nothing.

## Release 36 — ERP audit fixes (PR #595) + store-catalogue list performance (PR #596) (2026-12-28)

Status: LIVE — deployed 2026-12-28 on Jerwin's go ("Marge 595 and 596", main chat, 2026-12-28 ~13:32 PHT). Two already-reviewed PRs landed together: the Duet full-stack audit fix batch and the M5 catalogue-list fix that had to ship before the P4 pass creates ~835 catalogue rows.
Deployed head: 4061b55b8616b2b6a1d4f18cc3a8dbd153c0e16b (PR #595 merge commit 9626ac77915011e7c0ada5599ae58ef29efaac47 + PR #596 merge commit 563c29e0b3d489f8d2acf6d7fd761fd907b3d3b1 + the APP_RELEASE → 36 bump commit 4061b55b8616b2b6a1d4f18cc3a8dbd153c0e16b).
Deploy completed: 2026-12-28 16:52 PHT (build completed; served proof immediately after).
Hostinger build: 01a2bbd9-021d-7424-ad0d-880c036d341c (state completed; build script live:build — no migrations in this release).
Archive: hsa-4061b55b-20261228.zip (46,283,734 bytes, sha256 8e33cd377550982fce7f219bcca33299b64129e7815839723d3ee3d2f0857847), verified to carry APP_RELEASE = 36 before upload; the upload's landing was proven by the from-archive settings read (root directory jerwinmancenido-maker-hacien-staff-app-4061b55).
Backup: u981195404_7Yzwf-pre-r36-2026-12-28.sql.gz (239,020 bytes gzipped, sha256 3c63db8fc625df61392bd9a3d9daff6736718e9378f47e826ef605a0a5685558), the pre-Release-36 export of the live database taken before the deploy (phpMyAdmin export route), proven before use (gzip integrity with an exact byte-count round-trip — 1,887,161 bytes uncompressed — and 88 CREATE TABLEs, the full live table set).
Gates at the exact heads: both PRs were rebased onto the then-current main and re-gated in full at their rebased heads in the same session; both rebases were patch-identical to the originally reviewed heads (git range-diff: every commit unchanged) with zero file overlap against the base movement, so the original multi-pass reviews carry and the delta review of each rebase is that identity proof. PR #595 at rebased head 4b46cb042c511e4e447098a2c82f18c13ed4ddca: install 0 · scen-DB migrate deploy 0 · typecheck 0 · build 0 · lint 0 · unit 3,899 passed / 1 skipped · db 1,249 passed / 4 failed — all 4 in tests/db/store-catalogue-pr2.db.test.ts, the known data-volume load-flake family; the scoped re-run of that file at the same head on a proven-clean dedicated test DB passed 20/20, so the gate stands green. PR #596 at rebased head f922b087826651b833a51e72702739bed36e15dc: install 0 · migrate 0 · typecheck 0 · build 0 · lint 0 · unit 3,899 passed / 1 skipped · db 1,254 passed / 0 failed — fully green with no adjudication. The bump head 4061b55b was gated scoped (release-version tests 3/3, typecheck 0, build 0). GitHub CodeQL and Analyze green at both PR heads.
Reviews: PR #595 carried Duet's cold re-check CLEAR at its original head (Duet authored the audit it fixes; the signature route and its comment were left untouched per Jerwin's 2026-12-27 ruling). PR #596 carried an independent cold review and a scenario hunt, both CLEAR with no Majors, at its original head (Minors recorded on the PR as noted items). The M5 fail-first proof stands: the pre-fix list code hit the 5-second Prisma transaction timeout at 300 seeded catalogue records; the fixed code runs a constant 17 queries at 50 and at 300 records.
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; the root path redirects to /login (307); the gateway submissions endpoint POSTed without a key returns 401; the pricelist operate page refuses an unauthenticated hit (307 to /login). Not smoke-tested: any post-login page — the desk holds no live credentials — so the changed surfaces are proven by the gates and reviews above, and the sidebar release line (Release 36, in the authenticated layout) is proven by the archive itself, verified to carry APP_RELEASE = 36 before upload.
Auto-deploy note: after the deploy, the Hostinger git auto-deployments settings for app.haciensolutions.com read is_enabled = true (repo hacien-staff-app, branch main). No git-triggered build fired on any of today's three pushes to main — the builds list shows archive builds only, and the live build is the archive build named above. The setting is recorded here as found; flipping it is Jerwin's word.
Rollback: redeploy archive hsa-f18fd171-20261228.zip (Release 35, build 01a2b83c-d656-7522-a75b-fa20a80adda6). This release carries NO migration and no data change, so an archive redeploy rolls the app back cleanly; the pre-R36 backup above is the data floor if one is ever needed.
PRs: #595 (audit fixes), #596 (M5 catalogue list performance). Release diff vs Release 35: 29 files, +1,866/−1,195.
Migration: NO.

### Added
- Nothing new on screen — no new pages or features. (A seeded 300-record proof test for the catalogue list ships with PR #596.)

### Changed
- APP_RELEASE 35 → 36.
- The store-catalogue list now loads its rows in a fixed number of batched database queries instead of roughly eight queries per record inside one transaction; the row shape, ordering and filters staff see are unchanged.
- Dependency versions updated (security): Next.js and eslint-config-next 16.4.5 → 16.5.3, @sentry/nextjs 11.11.0 → 11.29.0, vite 8.3.5 → 8.4.6, semver 7.8.5 → 7.8.6 (and its nested 6.3.1 → 6.3.2). npm audit findings drop from 5 (1 critical, 3 high, 1 moderate) to 3 high — all three are the effect chain inside Prisma's own config package; the only offered fix is a breaking Prisma 8 upgrade, not taken.
- The Prisma schema file was reformatted with prisma format (whitespace/alignment only — validation passes and the migration diff against the old formatting is empty; no schema change).

### Fixed
- The store-catalogue list would have timed out as the catalogue grows toward the ~835 rows the P4 pass creates (measured timeout at 300 records before this fix); it now runs in constant queries at any list size.
- A pricelist DP too large for its DECIMAL(15,2) column now comes back as a row-level problem ("the DP is too large") instead of throwing and failing the whole parse.
- The S-104 database suite now skips cleanly when no test database is configured, instead of failing; with a database present it runs in full (19 passed).

### Removed
- Unused code in 14 files (dead helper captureWithholdingBreakdown with its two exclusive imports, unused imports and parameters) — no behaviour change; lint now reports 0 errors and 0 warnings.

## Release 35 — Pricelist Operator Door (2026-12-28)

Status: LIVE — deployed 2026-12-28 under Jerwin's delegated go for this release ("R35 go" plus "or you do it", main chat, 2026-12-27 ~18:26 PHT; Marco executed the release end to end). This release is the means to complete the P4 live pass Jerwin approved: the pricelist apply/retire services shipped in Release 34 without any screen caller, which halted the pass at its apply step; this door is how the pass resumes at Step 3.
Deployed head: f18fd171c51153b1fd01ba3980c2c2da7a6b5ce1 (PR #594, merge commit c4cfe11ae1312422f76c3521113f904a5ee5d2e7).
Deploy completed: 2026-12-28 00:03 PHT (build completed; served proof immediately after).
Hostinger build: 01a2b83c-d656-7522-a75b-fa20a80adda6 (state completed; build script live:build — no migrations in this release).
Archive: hsa-f18fd171-20261228.zip (46,274,216 bytes, sha256 23ddeafcf4b0519ba511f9b2bc1da5f401e3086a44bbc4e7d27c8eb83e8e21bd).
Backup: u981195404_7Yzwf-pre-r35-2026-12-27.sql.gz (238,252 bytes gzipped, sha256 10030cb2eb5726611fbeb26df4e59eb2d4b0b99d40680f50116d6e42f565ce1c), the pre-Release-35 export of the live database taken before the deploy (phpMyAdmin export route), proven before use (gzip integrity with an exact byte-count round-trip, 88 CREATE TABLEs — the full post-R34 table set).
Gate at the exact deployed head f18fd171: install 0 · scen-DB migrate deploy 0 · typecheck 0 · build 0 · lint 0 · tests 5,147 passed / 4 failed / 1 skipped (5,152; files 513 passed / 2 failed / 1 skipped of 516). All 4 failures are the known load-flake families under full-suite load: 3 in tests/db/store-catalogue-pr2.db.test.ts (Prisma transaction timeout, 5001 ms against the 5000 ms limit) and 1 in tests/db/money-batch2.db.test.ts (document-number collision family). Scoped re-runs of both files at the same head on a proven-clean dedicated test DB passed in full (store-catalogue-pr2 20/20; the two-file scoped run green, exit 0), so the gate stands green. GitHub CodeQL and Analyze green at the head.
Reviews at the head: the governing plan (pricelist-operator-door-plan-2026-12-27, rev 5) closed its special review CLEAR before the build. Cold review of the built diff: CLEAR with 3 Minors. Scenario hunt: 1 Major (S-14 — a recorded Phase B review could be silently replaced by a second review submit, because reviewBatchPhaseB has no existing-review check and the batch status does not move on a Phase B review); the fix round closed it door-side (the operate actions refuse a Phase B preview/review whenever a Phase B review already stands in the journal, before any service call) and folded in two Minors (the batch-list Operate link is now shown only to manage_settings users, per plan §3.1; the operate page now judges a recorded review segment by the same entry-level validation as the apply guard, so a malformed journal segment renders as no readable review record instead of wrong counts or a throw). Delta cold review and delta scenario hunt of the fix: both CLEAR. One residual is recorded honestly: two truly simultaneous Phase B review submits could still both pass the door-side read before either writes (last writer wins; no data is harmed — a review writes no catalogue data, and the Apply B confirmation re-reads the journal and re-displays the standing digest and counts before anything can apply). Closing that window fully needs a service-side check inside reviewBatchPhaseB, which the plan's no-service-change fence kept out of this release; it is a noted item for a later build. A one-line test-census fix (the new operate route added to the p2f route census as exempt, inheriting the pricelist skeleton) was verified by its scoped run (5/5).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; the root path redirects to /login (307); the leads gateway submissions endpoint without a key returns 401; the new operate page refuses an unauthenticated hit (307 to /login). Post-deploy live read-back: pricelist batches STAGED 58 / RETIRED 8 — the P4 halt state unchanged by the deploy. Not smoke-tested: any post-login page — the desk holds no live credentials — so the operate screens are proven by the gate, the panel reviews and the seeded state tests, and the sidebar release line (Release 35, in the authenticated layout) is proven by the archive itself, which was verified to carry APP_RELEASE = 35 before upload.
Rollback: redeploy archive hsa-b54497ea-20261227.zip (Release 34, build 01a2b6e6-8298-7bce-9edf-02d7b0f4c5e0) with the pre-R35 backup above as the data floor. This release carries NO migration and no data change, so an archive redeploy rolls the app back cleanly; one named consequence from the plan: a batch left REVIEWED at rollback loses its only apply path until the door is redeployed.
PRs: #594 (the operator door, the APP_RELEASE → 35 bump with its companion test pins, and the route-census fix).
Migration: NO.

### Added
- The pricelist operator door: a per-batch Operate page (/pricelist/[batchId]/operate, admins with manage_settings only) that loads a proven decision-set file, previews it through the apply service's own dry run (service digest and counts shown in full), records the review, and applies it — for Phase A and for Phase B in the services' own order (a Phase B review is recorded while the list is STAGED or REVIEWED; Phase B applies only after Phase A). The page also carries the missing Retire action for STAGED batches and a read-only journal report on applied batches, with unresolved Phase B links named in full.
- A pure decision-file validator (src/lib/pricelist/decision-file.ts): file rails (a real file, non-empty, at most 1 MB, .json) and entry-level shape checks before any service call; the services' own validation refusals surface verbatim.

### Changed
- APP_RELEASE 34 → 35.
- The batch list shows the Operate link only on STAGED, REVIEWED and APPLIED batches, and only to users with manage_settings.

### Fixed
- A recorded Phase B review can no longer be replaced through the door (see Reviews above).
- The operate page no longer renders counts or an Apply button from a malformed journal review segment, and cannot throw on one.

### Removed
- Nothing.

## Release 34 — Full pricelist stack (parser v2, composed identity, Phase-B options, retire/rollback acts) + P4 guards (2026-12-27)

Status: LIVE — deployed 2026-12-27 on Jerwin's go ("full stack go", ERP lane, 2026-12-27 ~14:22 PHT). The P4 data pass runs in the same window after this deploy, under the amended decision set (904 applies; NPG-71/73 held out pending the distributor key).
Deployed head: main b54497ea47910cfee0ebf7ad392fb5bb2baaef6d (PR #592 merge commit 2449c3daa89ce2ac2451be92eb6c22af4b03654f + the APP_RELEASE → 34 bump commit 4b34be8312a509a83504eacac10f1424ea81fb8c + PR #593 merge commit b54497ea47910cfee0ebf7ad392fb5bb2baaef6d).
Deploy completed: 2026-12-27 17:49 PHT (build completed; served proof immediately after).
Hostinger build: 01a2b6e6-8298-7bce-9edf-02d7b0f4c5e0 (state completed; build script live:build, which runs prisma migrate deploy and the seed before the app build — this release carries 8 migrations, all 8 verified applied on live in _prisma_migrations, 0 rolled back).
Archive: hsa-b54497ea-20261227.zip (46,251,646 bytes, sha256 a4d0dc9266fb9bb2859dc9d33f64be550a205c6403f4c40e126fd01c5e6078de).
Backup: u981195404_7Yzwf-pre-r34-2026-12-27.sql.gz (129,530 bytes gzipped, sha256 bff3f1acb45ed0a4469980f8bd8b12b50f442b07e841f5b5ba563960c31dc437), the pre-Release-34 export of the live database taken before the deploy (phpMyAdmin export route), proven before use (gzip integrity, 87 CREATE TABLEs — the full pre-deploy table set).
Gate at the exact deployed head b54497ea: scen-DB migrate deploy 0 · lint 0 · typecheck 0 · build 0 · tests 5,099 passed / 4 failed / 1 skipped (5,104). All 4 failures sat in tests/db/store-catalogue-pr2.db.test.ts under shared-server load (the known data-volume flake family); a scoped re-run of that file at the same head on a proven-clean dedicated test DB passed 20/20, so the gate stands green. GitHub CI and CodeQL green at the head.
Reviews at the head: the cold review of the combined diff at the pre-fix head 4b34be83 found one Major (M1 — the limb (iii) pre-apply verification mirror resolved target Items through the old rules while apply uses composed identity, so a variant product's unseen-record check could pass on the wrong Item); PR #593 fixed it by extracting one shared identity resolver (src/lib/pricelist/identity-context.ts) used by both apply and the limb verifier, with a fail-first-proven regression test; the delta review of the fix is CLEAR and M1 is closed. The scenario hunt over the stack is CLEAR with three Minors recorded (parseDp has no DECIMAL overflow bound where parseSrp does; WAP record-side coverage is re-derived from the Item name; Phase B links derive once, so the data pass runs all Phase A applies before any Phase B).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; the root path redirects to /login (307); the leads gateway submissions endpoint without a key returns 401 (route live, auth fence intact). Post-deploy live read-back: Items 8, pricelist batches 8, catalogue rows 5 — the step-0 anchors unchanged by the deploy — and the new selectionKey column is present as STORED GENERATED. Not smoke-tested: any post-login page — the desk holds no live credentials — so the pricelist screens are proven by the gate, the panel reviews and the staging rehearsals, not by a live login.
Rollback: redeploy archive hsa-c46158c-20261223.zip (Release 33, build 01a2a2e3-7aad-795c-94f9-afbaebd1e87e) with the pre-R34 backup above as the data floor. The 8 migrations in this release are additive (new pricelist tables/columns and the selectionKey generated column), so the R33 archive runs against the migrated database; restore the backup only if a data question arises.
PRs: #580 (pricelist parser v2 — model + configuration + SRP capture), #581 (composed product identity — part code + configuration + model), #582 (options land in a deferred Phase B — option Items, cost records, unit links), #583 (retire STAGED batch act), #584 (rollback-completion inactivation act), #585 (ACC-sheet block titles + (SL) block-model capture), #589 (NEAR_MATCH re-base adjudication gate + WAP coverage-duration identity), #591 (folded-code model deny — provablyDifferentModel / nearMatchRebaseAllowed), #592 (the staging→main merge carrying #580–#585 + #589 + #591), #593 (limb (iii) mirror fix, above) — plus the APP_RELEASE → 34 bump with its companion test pins.
Migration: YES — 8 additive pricelist migrations (20261215090000 parser v2, 20261215120000 identity, 20261215130000 folded snapshot, 20261215150000 options, 20261215160000 item identity, 20261215170000 retire, 20261215180000 selection-key guard no-op, 20261215190000 selection-key generated column), each with a rollback.sql alongside.

### Added
- The full pricelist programme on live: parser v2 (per-row model + configuration + SRP capture), composed product identity, Phase-B options landing (option Items, cost records, unit links), the retire act for STAGED batches, the rollback-completion inactivation act, and ACC-sheet block-title / (SL) block-model capture.

### Changed
- APP_RELEASE 33 → 34.

### Fixed
- NEAR_MATCH re-base is gated by per-row adjudication and WAP code 815ZZ721 splits into distinct Items by coverage duration (#589); the folded-code model deny guards name suggestions (#591); the limb (iii) pre-apply verification now resolves targets through the same composed-identity resolver as apply (#593).

### Removed
- Nothing.

## Release 33 — Sales Performance chart polish (template Slice 1) + centavo-exactness guards (2026-12-23)

Status: LIVE — deployed 2026-12-23 on Jerwin's go ("proceed recommendation" on the lane's merge-and-ship proposal, ERP lane, 2026-12-23 ~19:08 PHT).
Deployed head: main c46158c0b8987f79bfcdb2dc8df259d13cc88487 (PR #588 merge commit 1b3b0fa244c805314860d08793d129793e7469e6 + PR #590 merge commit 2d6b7c698e46017400785a971b411809f1bc5b58 + the APP_RELEASE → 33 bump commit c46158c0).
Deploy completed: 2026-12-23 20:33 PHT (build completed; served proof immediately after).
Hostinger build: 01a2a2e3-7aad-795c-94f9-afbaebd1e87e (state completed; build script live:build, which runs prisma migrate deploy before the app build — no migrations in this release).
Archive: hsa-c46158c-20261223.zip (46,076,054 bytes, sha256 4f443f9887bbc42fd072b57a797620be70a59826330a60e76a2fe42ef2d303f0).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; the root path redirects to /login (307); the leads gateway submissions endpoint without a key returns 401 (route live, auth fence intact). Not smoke-tested: any post-login page — the desk holds no live credentials — so the chart changes and the sidebar release line are proven by the gate, the panel reviews and the pre-merge visual captures, not by a live login.
Backup: u981195404_7Yzwf-pre-r33-2026-12-23.sql.gz (130,802 bytes gzipped, sha256 c03f1ff74238a3b6dd843800a6a8c204b8d7b884b1cafd82f1b5644404e11e98), the pre-Release-33 export of the live database taken before the deploy (phpMyAdmin export route), proven before use (mode 600, gzip integrity, 87 CREATE TABLEs — the full pre-deploy table set).
Rollback: redeploy archive hsa-e4a788b-20261221.zip (Release 32, build 01a297f9-cb61-78a7-87c3-65cfa421f388) with the pre-R33 backup above held for any data question. This release carries NO migration and no data change, so an archive redeploy rolls the app back cleanly.
PRs: #588 (template Slice 1 — sales-performance charts and drill sheet to the MASTER v1.5 pattern) and #590 (centavo-exactness pins + the pricelist restore price guard) — both direct to main on Jerwin's go, carrying the APP_RELEASE → 33 bump with its companion test pins.
Migration: NO.
Review: each PR was gated and panel-reviewed at its own head before merge (PR #588: 4,807 passed / 1 skipped at ba45a73f, Actions SUCCESS, Majors closed with live proof; PR #590: 4,805 passed at 2953de39, Actions SUCCESS, cold review + scenario hunt CLEAR). The combined shipping head c46158c0 was then gated in full: tests 4,820 passed / 4 failed / 1 skipped, typecheck 0, build 0, lint 0 errors (18 warnings). All 4 failures sat in one untouched suite (tests/db/store-catalogue-pr2.db.test.ts) under extreme shared-server load — the known data-volume transaction-timeout flake, the same suite that failed identically at PR #590's first head; a scoped re-run of that suite on a freshly reset test database at the same head passed 20/20, so the combined head is green. A delta cold review of the combined diff against Release 32 closed CLEAR with no Majors: the two PRs are file-disjoint, the merged files are byte-identical to each PR's reviewed head, the restore guard is pre-write and all-or-nothing in the merged tree, and the version pins agree on 33. Auto-deploy verified OFF (both merges landed on main with no build; the deploy was run by hand).

### Added
- Regression tests pinning centavo-exactness on the money path at every layer — the collection form parser, the input schema, the collection service and the database (PR #590). The investigation behind them proved the reported whole-peso rounding is not in the code: ₱90,364.80 is stored and applied exactly with a ₱0.00 residue; the reported ₱0.20 residue arises only when an amount is keyed in whole pesos. The tests now fail the build if that ever changes.

### Changed
- Sales Performance charts brought to the settled template pattern (PR #588, template plan Slice 1): chart bars now render in the approved neutral greys #525252 / #a3a3a3 (previously #404040 / #8c8c8c as built), the drill-down sheet dismisses safely by mouse, keyboard and backdrop (with a no-JavaScript fallback), touch targets meet 44px, and reduced-motion is honoured. Figures were verified 100% against SQL ground truth in the pre-merge captures; the printed page is unchanged.
- The sidebar release line now reads "Release 33" (APP_RELEASE → 33 in `src/lib/release.ts`, with its companion test pins).

### Fixed
- Pricelist review-and-restore accepted a typed price with more than 2 decimals and silently rounded it to the centavo when saving (PR #590). A price beyond 2 decimals is now refused before anything is written, with a named error, and the whole restore aborts — nothing is restored on a bad price.

### Removed
- None.

## Release 32 — Sales Performance dashboard (/sales-performance) (2026-12-21)

Status: LIVE — deployed 2026-12-21 on Jerwin's go ("P4 deploy, 586 deploy", main chat, 2026-12-21 14:46 PHT).
Deployed head: main e4a788b72da58c62a92f8da7a15c5c4cf6c9c93c (PR #586 merge commit b954dbcdf89bf35bb03d7037beb3091ffadbd843 + the APP_RELEASE → 32 bump commit e4a788b7).
Deploy completed: 2026-12-21 17:42 PHT (build completed; served proof immediately after).
Hostinger build: 01a297f9-cb61-78a7-87c3-65cfa421f388 (state completed; build script live:build, which runs prisma migrate deploy before the app build — no pending migrations in this release).
Archive: hsa-e4a788b-20261221.zip (46,047,608 bytes, sha256 4f291342228fdb2ccea0dd6eee2ac670c3f5ce3a7c4c07c72f3424a93b02ddbd).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed; /sales-performance without a session redirects to /login (307) — the route is live and auth-gated. The deployed archive's src/lib/release.ts reads APP_RELEASE = 32 (verified in the archive before upload and at the deployed head).
Backup: u981195404_7Yzwf-pre-r32-2026-12-21.sql.gz (122,689 bytes gzipped, sha256 e79a8716f64e970c7c7281fd0ea214ec8ff2f608ee819462e957c590ea46ee82), the pre-Release-32 export of the live database taken before the deploy, proven before use (mode 600, gzip integrity, 87 CREATE TABLEs — the full pre-deploy table set).
Rollback: redeploy archive hsa-b666416-20261214.zip (Release 31, build 01a270f8-29d8-7428-8ef3-3805acca68ab). This release carries NO migration and no data change — it adds one read-only dashboard route — so an archive redeploy rolls the app back cleanly.
PRs: #586 (Sales Performance dashboard, branch feat/sales-performance-dashboard, authored by OpenBot; verification + fix round by this lane) — direct to main on Jerwin's go, carrying the APP_RELEASE → 32 bump with its companion test pins.
Migration: NO.
Review: the PR was verified at head 745b9aa8 (full gate 4,784 passed / 1 skipped; GitHub Actions verify SUCCESS) and the lane's own dataset verification cleared 16 of OpenBot QA's 17 blocked items (55/55 rendered figures matched independent SQL ground truth; the 17th, the 5-width visual check, was closed in the fix round). Two Majors found by the cold review + scenario hunt — a negative gross margin rendering as a malformed percent ("-19.-9%") and the zero-result state hiding live as-of widgets (overdue AR, AR outstanding, open quotes, lifecycle) — were fixed on the same branch (head e448e18f) with regression tests and re-gated in full (4,788 passed / 1 skipped; Actions verify SUCCESS; delta panel consensus CLEAR; 5-width visual pass analyzed at 1440/1280/768/390/360, no overflow). Deploy history, stated plainly: the first three Hostinger builds of this archive failed the builder's own TypeScript check (TS1192 on tests/next-config-staletimes.test.ts) on files byte-identical to Release 31's, whose build had passed the same check, and the exact head passed build + typecheck locally and in Actions — a builder-environment failure, not a code defect. Root cause: the HOSTINGER_BUILD flag the repo's next.config relies on (it makes the Hostinger builder skip its duplicate type check) was absent from the live app's environment. The Hostinger API offers no safe add-one-variable write (its only env write is a full replace and values are masked), so Jerwin added HOSTINGER_BUILD=1 in hPanel himself on 2026-12-21 (~17:37 PHT); hPanel's apply automatically redeployed the Release 31 archive (build 01a297f7-6cef-729f-a333-bba8ac7103ea, completed — same R31 code, harmless), after which the Release 32 archive was re-uploaded (builds consume the uploaded archive; hash re-verified byte-identical, landing re-proven by the from-archive settings read) and build 01a297f9 completed with the flag in effect. Type safety is unchanged: the lane gate + GitHub Actions type-check every deploy head in full; the builder's check was a duplicate. Auto-deploy verified OFF throughout.

### Added
- Sales Performance dashboard at /sales-performance (PR #586): period invoiced and collected KPIs with drills, AR outstanding and AR overdue (private-sector only, grace-aware), a monthly trend with prior-year comparison and YoY, lifecycle stage counts that reconcile to confirmed orders, top-5 customers with capped subtotals, open-quotes and overdue-invoices tables — all figures computed from live ERP data, with the design tokens Jerwin approved on 2026-12-16 (20px-radius no-border cards, neutral chart bars) inside MASTER v1.5.

### Changed
- The sidebar release line now reads "Release 32" (APP_RELEASE → 32 in `src/lib/release.ts`, with its companion test pins).

### Fixed
- Negative gross margin rendered as a malformed percent ("-19.-9%" instead of "-19.9%") on the KPI card and every margin drill line — the whole percent-format class now goes through one shared formatter, and tiny negatives round to "0.0%" (fixed on the PR branch before merge, with regression tests).
- The dashboard's zero-result state replaced the entire page with "No records match these filters" whenever the selected period or category had no dated activity, hiding as-of data (overdue AR, AR outstanding, open quotes, lifecycle) — it is now a scoped notice above the full dashboard, and the as-of widgets render with live data (fixed on the PR branch before merge, with regression tests).

### Removed
- None.

## Release 31 — Pricelist importer completion (sheet-by-sheet staging + lineages) and tax category as a Settings value (2026-12-14)

Status: LIVE — deployed 2026-12-14 on Jerwin's go ("deploy", ERP chat, 2026-12-14 ~03:10 PHT).
Deployed head: main b666416d543a5d6c4150c23607bc193b27126d2a (staging → main via PR #578; PR head 4bb51622186ec77a3b06ed748dd65b478cb1c67c — the merge tree is byte-identical to the gated PR head tree).
Deploy completed: 2026-12-14 03:55 PHT (build completed; served proof immediately after).
Hostinger build: 01a270f8-29d8-7428-8ef3-3805acca68ab (state completed; build script live:build, which runs prisma migrate deploy before the app build).
Archive: hsa-b666416-20261214.zip (46,007,198 bytes, sha256 379ef2c3dafc8366963d53f80748b148a574cf222569f5af41039111c50dff79).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on three fresh fetches after the build completed. The archive's src/lib/release.ts reads APP_RELEASE = 31 (verified in the archive before upload).
Backup: 27942937b0062bf22dc7849bccf350d2110f6b3c0d73ab617deb23a18402b14b — u981195404_7Yzwf-pre-r31-2026-12-14.sql.gz (103,564 bytes gzipped), the pre-Release-31 export of the live database taken before the deploy, proven before use (gzip integrity, 85 CREATE TABLEs — the full pre-deploy table set).
Rollback: redeploy archive hsa-15c9464-20261213.zip (Release 30). This release carries ONE additive migration (two new tables, new columns, and the import-batch uniqueness widened from the file hash alone to the file + sheet + header-row selection key); no pricelist import has ever run on live, so no live batches exist for the wider uniqueness to affect, and the Release 30 code does not reference the new tables — an archive redeploy rolls the app back cleanly while the empty additive tables remain in place.
PRs: #574 (importer sheet selection + header-row offset; db:import-pricelist runner fix), #576 (tax category as a Settings value), #575 (importer note-row treatment; db:apply-pricelist runner fix), #577 (hash-guard scope amendment build: selection-key uniqueness + the lineage layer) — all to staging — and #578 (release to main, carrying the APP_RELEASE → 31 bump with its companion test pins).
Migration: YES — one additive migration (20261214120000_pricelist_b7_lineage) applied on live by the build's prisma migrate deploy step. Confirmed after the build with a fresh export of the live database: table count 85 → 87, with PricelistLineage and PricelistLineageRedirect both present.
Review: every slice passed its own full panel before merging to staging (full gate at its exact head + a separate cold review + a scenario hunt; the hash-guard build's panel caught and fixed a cross-lineage rollback that could have resurrected a second active price record, a staging deadlock race, and a fence over-refusal). The release PR was gated in full at its exact head 4bb51622186ec77a3b06ed748dd65b478cb1c67c (lint 0, typecheck 0, build 0; tests 4,747 passed, 1 skipped, 0 failed of 4,748 — 492/493 files); Actions verify SUCCESS at that head (run 49153977128). Upload note: the single-shot TUS upload of the 46 MB archive returned 404 twice at the files host (a server behaviour change since Release 30; a HEAD probe proved the created resource alive and a from-archive check proved nothing had landed); the upload was completed over the same route in 8 MiB chunks — every chunk accepted with advancing offsets — and the landing was proven by the from-archive settings read (HTTP 200, showing this release's root directory and script list) before the build was started. NOT ACTIVATED by this release: no pricelist import or apply has run on live yet. Jerwin ruled on 2026-12-14 that the WSI file on hand is the WSI list and that the current (Nov/Dec 2026) lists are to be used without waiting for the January 2027 lists — so the next steps are: stage the current lists on live, Jerwin's pick-and-price sitting, then the first apply on his go. The daily sweep's live cron is NOT installed and no pricelist:sweep API key exists yet — both are cutover steps. PENDING FOLLOW-UP carried over: the armed quote-terms data migration has still NOT run on live — it is parked by Jerwin's 2026-12-12 decision (the live database password is not to be changed); quote terms keep working from their current home, and its completion will be recorded in a later release note.

### Added
- The pricelist importer now reads distributor workbooks as they are sent: the operator names the sheet and the header row (`--sheet`, `--header-row`), so cover sheets and title blocks no longer block an import; the defaults keep the original first-sheet, row-1 behaviour exactly (#574).
- Sheet-by-sheet staging of one workbook: an import is now unique per file + sheet + header-row selection (the same selection twice still refuses, naming the earlier staging), and a supplier/brand's sheets group into a lineage — one list over time — so freshness, rollback and governing-price reads follow the list, not the file. Staff get audited acts to re-label, merge and retire lineages, a classification-validity check before any apply effect, and a designation-coverage display grouped by lineage and by file (#577).
- Tax category as a Settings value: the customer-facing tax label on prints now derives from the one category setting (the existing VAT-registered toggle) instead of free text a person could type wrong — today it prints "NON-VAT"; if the category is ever flipped, staff get a standing warning on the Settings page and at every document issuance while any fenced wording still says Non-VAT, until the gated wording pass clears it (#576).

### Changed
- The sidebar release line now reads "Release 31" (APP_RELEASE → 31 in `src/lib/release.ts`, with its companion test pins) (#578).
- A lone over-long single-cell row in a pricelist file (the distributor disclaimer shape) is now a skipped NOTE row — counted and reported with its row number and length — instead of refusing the whole file; a file with no product rows at all still refuses (#575).
- The `db:import-pricelist` and `db:apply-pricelist` commands now run under the tsx runner, as documented (#574, #575).
- The import-batch uniqueness rule widened from the file hash alone to the selection key (file hash + sheet + header row) (#577).

### Fixed
- The Release 30 importer could not stage any of the real distributor lists (every workbook opens with a cover or title sheet, and headers sit below row 1) — proven in the §7A.1 rehearsal on a live-database clone and fixed by this release; the rehearsal now stages all seven lists, 240 rows (#574, #575).

### Removed
- None. (The single-column unique index on import batches was replaced by the composite selection key inside the additive migration — no capability was removed.)

## Release 30 — Distributor pricelist system (W0 wave): import, apply/rollback, price floor, freshness, daily sweep (2026-12-13)

Status: LIVE — deployed 2026-12-13 on Jerwin's go ("go for release", 2026-12-13 ~17:08 PHT).
Deployed head: main 15c946457fd4c6686d5a26718565c3a1e8468d7e (staging → main via PR #572; PR head 4720404bb663c154680c201c5bfd7c52e5e53380 — the merge tree is byte-identical to the gated PR head tree).
Deploy completed: 2026-12-13 17:43 PHT.
Hostinger build: 01a26ec8-0788-7a97-aeba-d2d5640992ca (state completed; build script live:build, which runs prisma migrate deploy before the app build).
Archive: hsa-15c9464-20261213.zip (45,928,141 bytes, sha256 2c5f830a6271985b0e2703098988738f079a13377ddf786988b980088ae610a6).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on three fresh fetches after the build completed; the site root redirects to /login (307) as before. The live site's root directory is the deployed archive's folder, whose src/lib/release.ts reads APP_RELEASE = 30 (verified at that commit).
Backup: 2d0aaa9d8ecaea0f679400ef7b3dd093ee8fd9c6b24559d721d555b6d7497b43 — u981195404_7Yzwf-pre-r30-2026-12-13.sql.gz (101,800 bytes gzipped), the pre-Release-30 export of the live database taken before the deploy, proven before use (gzip integrity, 80 CREATE TABLEs — the full pre-deploy table set).
Rollback: redeploy archive hsa-399421f-20261213.zip (Release 29). This release DOES carry schema migrations, all additive (five new private tables, new columns, one unique constraint); no live pricelist data exists yet (no import has run on live), and the Release 29 code does not reference the new tables, so an archive redeploy rolls the app back cleanly while the empty additive tables remain in place.
PRs: #566 (B1 pricelist data model + committed-source designations), #567 (B2 importer: parse/staging/diff), #568 (B3 apply/rollback + ingestion attach), #569 (B4 §4.7 price floor), #570 (B5 §5.1 freshness classifier, event demotion, review-and-restore + bulk-confirm screens), #571 (B6 §5.3 daily sweep, run log, banner + watchdog) — all to staging — and #572 (release to main, carrying the APP_RELEASE → 30 bump with its companion test pins).
Migration: YES — five additive migrations (20261213090000_pricelist_b1_data_model, 20261213120000_pricelist_b2_import_rows, 20261213180000_pricelist_b2_fixround, 20261213190000_pricelist_b3_apply_journal, 20261213210000_pricelist_b6_sweep_run) applied on live by the build's prisma migrate deploy step. Confirmed after the build with a fresh export of the live database: table count 80 → 85, with PricelistImportBatch, PricelistImportRow, ItemCostRecord, CommittedSourceDesignation and PricelistSweepRun all present.
Review: every slice passed its own full panel before merging to staging (full gate at its exact head + a separate cold review + a scenario hunt; nine Majors across the wave were caught in review, fixed on-branch and re-verified — including a same-file re-import race, a review-digest binding gap, an item-relink floor bypass, a rolled-back list governing forever, and a review flag that did not bind the publish gate). The release PR was gated in full at its exact head 4720404bb663c154680c201c5bfd7c52e5e53380 (lint 0, typecheck 0, build 0; tests 4,654 passed, 1 skipped, 1 failed of 4,656 — the single failure is the known store-catalogue race flake in the off-approve suite, disproven by two scoped re-runs at the exact head on fresh databases, 13/13 each); Actions verify SUCCESS at that head (run 49092907338). NOT ACTIVATED by this release: no pricelist import or apply has run on live (the §7A.1 rehearsal gate on a live-database clone comes first, with the fresh January 2027 lists); the daily sweep's live cron is NOT installed and no pricelist:sweep API key exists yet — both are separate later steps; the first live apply also waits on Jerwin's pick-and-price pass and committed-source designations. PENDING FOLLOW-UP carried over: the armed quote-terms data migration has still NOT run on live — it is parked by Jerwin's 2026-12-12 decision (the live database password is not to be changed); quote terms keep working from their current home, and its completion will be recorded in a later release note.

### Added
- Distributor pricelist import: a pricelist file is parsed by the ERP's own bounded reader, staged, and diffed against the previous applied list for the same supplier and brand — new, changed, unchanged and removed rows, with near-matches listed but never attached on their own (#567).
- Pricelist apply and rollback: a person-reviewed batch applies in one transaction — creating Items for confirmed candidates, writing distributor cost records, and attaching website prices by the settled formula (indicative by default; firm only on a recorded committed source) — and a batch can be rolled back from its journal without deleting anything a person later edited (#568).
- Committed-source designations: an admin records and revokes Jerwin's committed sources through one audited service; revoking a source demotes the prices that stood on it in the same transaction (#566, #570).
- The §4.7 price floor: a website selling price below the governing distributor price divided by the floor divisor (a live ERP setting, interim 0.95) is refused at save, blocked at publish, and re-checked when an import attaches a price (#569).
- Freshness tracking: every priced product carries a Fresh / Aging / Stale / Unpriced state and a price-valid-until horizon; flagged prices are set aside into a review queue with a review-and-restore screen (old vs new distributor price, proposed restore price, floor result), and a bulk-confirm surface for exact matches (#570).
- The daily freshness sweep with a run log, a "Freshness & review" banner on the pricelist page, and morning watchdog alerts (06:30 alert, 08:00 escalation) when no successful sweep has run (#571).
- The pricelist data model underneath all of it: import batches and staged rows, per-Item cost records, committed-source designations, and sweep run records (#566, #567, #571).

### Changed
- The sidebar release line now reads "Release 30" (APP_RELEASE → 30 in `src/lib/release.ts`, with its companion test pins) (#572).
- The catalogue publish gate now also refuses a record that is flagged for review and a price that sits below the floor (#569, #570).

### Fixed
- None against Release 29 — this release is new capability only. (The defects the slice panels caught were fixed before their slices merged and never shipped.)

### Removed
- None.

## Release 29 — Typed products become Items on quote save (auto-Item) (2026-12-13)

Status: LIVE — deployed 2026-12-13.
Deployed head: main 399421f2f30075829f9721d2a95ef8ed75406eb3 (staging → main via PR #564; PR head f71028bc0e5fb921a69fa9d5005db60cdbdfa47b).
Deploy completed: 2026-12-13 02:54 PHT.
Hostinger build: 01a26b99-b4ea-7c66-b431-a445ec5f97bc (state completed).
Archive: hsa-399421f-20261213.zip (45,755,709 bytes, sha256 09c547be5ae5538270df5e4d2d89c15a79e2980ea724ac31e2039ce373843ebf).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on two fresh fetches after the build completed. Keyless GET /api/v1/store-catalog answered the guard's 401 — the route is live and refusing without a key, unchanged.
Backup: e5243988cfce263751a40704c5bee5853002cbecd4ddf9cf44af265e030029de — u981195404_7Yzwf-pre-r29-2026-12-13.sql.gz (99,201 bytes), the pre-Release-29 export of the live database, proven before use (gzip integrity, 80 CREATE TABLEs, clean FK-constraint + COMMIT footer, table list identical to the proven pre-Release-28 export).
Rollback: redeploy archive hsa-7c5c28f-20261212.zip (Release 28). No schema migration in this release, so rollback is a straight archive redeploy.
PRs: #561 (typed-product auto-Item — the whole content of this release, to staging) and #564 (release to main, carrying the APP_RELEASE → 29 bump with its companion test pins).
Migration: NO — the release diff touches no prisma/ files; nothing to apply.
Review: PR #561 passed its own full gate at its exact head plus a separate cold review and scenario hunt, all CLEAR, before merging to staging. The release PR was gated twice at exact heads, both green with identical counts: at 4a4e159a68f5b5fe2428b7ae0ea9332e6998028f (lint 0, typecheck 0, build 0, 477/478 test files and 4,460/4,461 tests passed, 1 skipped; Actions verify SUCCESS, run 48997006837) and — after current main was merged into the release branch to resolve the version-line conflict (the only conflict: src/lib/release.ts and its test pins, resolved to 29) — at the final PR head f71028bc0e5fb921a69fa9d5005db60cdbdfa47b (same counts; Actions verify SUCCESS, run 49001223782). Noted Minors from the #561 panel, none blocking: the resolution notices ride a ?notice= URL parameter (escaped, never stored; a server-side flash would remove the spoof surface); one test comment overstates its race branch; the deactivate-then-record pair on the duplicates page is two writes (the list self-heals on read). PENDING FOLLOW-UP carried over: the armed quote-terms data migration has still NOT run on live — it is parked by Jerwin's 2026-12-12 decision (the live database password is not to be changed); quote terms keep working from their current home, and its completion will be recorded in a later release note.

### Added
- A product typed on a quote now becomes a real Item automatically when the quote is saved: it is matched exactly to an existing Item (same name, kind and unit, under one shared normalisation) or created new and linked — no extra step for staff (#561).
- A "Possible duplicates" page under Items: when a newly created Item is a near-match of an existing one, the pair is flagged there for staff review — keep both, or deactivate one. A quote save never blocks on a possible duplicate (#561).
- Lot components resolve the same way as top-level lines, and a component-created Item carries no selling price (a component's cost never becomes a selling price) (#561).
- Resolution notices: after a save, staff see what was created, linked or flagged — on the saved quote, and appended to the duplicate/revision messages on quote copies (#561).

### Changed
- The sidebar release line now reads "Release 29" (APP_RELEASE → 29 in `src/lib/release.ts`, with its companion test pins) (#564).
- The "+ Add to Items" drawer is now optional enrichment only: its fields write only onto Items the line itself creates, and never overwrite a linked Item (#561).
- Editing an existing quote resolves all of its lines on save (migration-on-touch): the existing quotes' free-text lines link or create their Items the first time each quote is edited (#561).
- Typing over a lot component's description no longer clears the component's Item link (#561).

### Fixed
- The sales-order fence is pinned by regression tests: the auto-Item force lives in the quote service only, and sales-order saves behave exactly as before — an SO line typed as a new product still stores as text and creates no Item (#561).

### Removed
- The warn-and-block gates on quote save (the near-match warning prompt and the 191-character line block): a typed line over 191 characters now stays text-only, per Jerwin's noted decision, instead of failing the save (#561).

## Release 28 — Next fix batch: print brand block, Settings sibling-save class fix, privacy guards, booklet + caret Minors (2026-12-12)

Status: LIVE — deployed 2026-12-12.
Deployed head: main 7c5c28fef6b3f59b389bdece40a9c60e273360f2 (staging → main via PR #562; PR head 455149f16d5b6b26444cc499ef51e1df2d4e5ee3).
Deploy completed: 2026-12-12 23:12 PHT.
Hostinger build: 01a26ace-1fde-7f2f-9a83-b5f20a2d2326 (state completed). The first build attempt (01a26acc-b46c-772b-8f66-ab0187c3e47c) failed in 3 seconds — "package.json file not found": the first archive had been built without the top-level folder prefix, so the builder found no package.json under the root directory. Nothing went live from it (the previous build kept serving). The archive was rebuilt with the standard prefix and the second build completed.
Archive: hsa-7c5c28f-20261212.zip (45,732,731 bytes, sha256 b033e55c879dba6646bdd87776d662c52021e2267c5241023108704118d69537).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed. Keyless checks answered the guard's 401: GET /api/v1/store-catalog and POST /api/v1/gateway/submissions — the routes are live and refusing without a key, unchanged.
Backup: 60d1a4bf63dd35bb41f52df2a3cf224714a35c379ffa486255080f06e47be37a — u981195404_7Yzwf-pre-r28-2026-12-12.sql.gz (99,194 bytes), the same-day pre-Release-28 export of the live database, proven before use (gzip integrity, 80 CREATE TABLEs).
Rollback: redeploy archive hsa-9243432-20261211.zip (Release 27). No schema migration in this release, so rollback is a straight archive redeploy.
PRs: #553 (PR-A print brand block), #554 (PR-B Settings census + WithholdingForm fix), #555 (PR-C runPublish run-136 Minors), #556 (PR-D TIN masking, missing-TIN warnings, address-completeness rule), #557 (PR-E visual grouping), #558 (PR-F Store Orders empty-state status line), #559 (PR-G idempotency Minors), #560 (PR-H booklet wording, delete-allowance comment, money-field caret) — all to staging — and #562 (release to main, carrying the APP_RELEASE 27 → 28 bump with its companion test pins). NOT included: #561 (typed-product auto-Item) — still in review at deploy time; it merges to staging only after this release ships, and its live ride is a later release decision.
Migration: NO — the release diff touches no prisma/ files; nothing to apply.
Review: gate of record at the release PR head 455149f16d5b6b26444cc499ef51e1df2d4e5ee3 — lint 0, typecheck 0, build 0, 473/474 test files and 4,433/4,434 tests passed (1 skipped, as before); Actions verify SUCCESS at that head (run 48983549817). Before the release PR, the combined verification at staging head 6b5c6ee7 ran the full gate green, the store-catalogue off-approve suite 13/13 on a fresh database, a browser smoke of the Store Orders empty state and the Settings page, and a PR-A print-emulation capture — all PASS. Every batch PR passed its own full gate plus a separate cold review and scenario hunt before merging. DOC-1 (the leads contract-sample comparison, 41 request fields + 3 response blocks) closed with 0 divergences — no document change. One noted tail, dispositioned not fixed: the withholding save's in-transaction guards return instead of throwing, so a hand-crafted admin payload could partially persist rate rows while the admin is told to fix them — not reachable through the form (the shared schema blocks duplicate codes before any write in normal use); recorded for the next fix batch in pr-b-withholding-tail-disposition-2026-12-12.md (goal files). PENDING FOLLOW-UP carried over: the armed quote-terms data migration has still NOT run on live — it is parked by Jerwin's 2026-12-12 decision (the live database password is not to be changed); quote terms keep working from their current home, and its completion will be recorded in a later release note.

### Added
- The Store Orders empty state now shows a connection status line — "Listening for website orders. No website order has arrived yet.", or the last website order arrival time when orders exist (#558).
- Missing-TIN warnings on the two withholding worksheets (customer Form 2307 worksheet and supplier EWT worksheet): one warning line when records in the result have no TIN; the totals are computed exactly as before (#556).
- An address-completeness flag from one shared rule (street, city/municipality, province and ZIP present; barangay optional), shown on the customer Addresses section, the quote detail and the quote editor (#556).

### Changed
- The sidebar release line now reads "Release 28" (APP_RELEASE 27 → 28 in `src/lib/release.ts`, with its companion test pins) (#562).
- Print brand block: documents settle on the brand-kit letterhead artwork as the fallback logo, and the dark preview places a white plate behind the letterhead so it stays legible (#553).
- Books home tiles are now tappable stat tiles in the same order; every empty state in the app carries an explicit icon; the Messages page is regrouped — summary first, controls under it, the long UniSMS explanation below the controls (#557).
- The booklet claim-release success message is now case-aware: it says whether the released number is free to be claimed again, or stays marked voided/spoiled and cannot be claimed again. The release rules themselves are unchanged (#560).
- The Settings money-field caret on forward-delete across a comma now follows the significant digits instead of the text index (the two pinned cases move from caret 3 → 4 and 7 → 8); value formatting is unchanged (#560).

### Fixed
- The print cascade defect the PR-A analysed proof caught before merge: the document title and number printed navy-on-dark at about 1.2:1 contrast. The lift block was relocated and a cascade-order guard test pins the fix — the re-capture measured 15.42:1 (#553).
- The Settings sibling-save class (the same class as the Release 27 print-form fix): a census of all 16 stateful Settings cards found one still affected — WithholdingForm could remount from stale seed data and discard unsaved edits when a sibling card saved. Its seed comparison now covers all 8 rate-row fields (#554).
- runPublish's remaining run-136 Minors: the OFF-landing witness is now a full-set comparison of audit-row ids (no wall clock in the decision), and the kind-change retire re-reads the row under the entry lock, with saveItem pinned to ReadCommitted (#555).
- TIN privacy on the purchase-order detail page: it now renders only the masked TIN (bullets + last four digits). The stored TIN, the PO print (full TIN kept) and the supplier editor are unchanged (#556).
- Idempotency projection hardening: path segments such as `__proto__` can no longer delete keys from the stored comparison body (proven live at the old head with a sacrificial probe key); the leads idempotency exclude-path list is pinned by a unit test wired to the one route that uses it (#559).
- A stale code comment: the delete-allowance key's header now lists all five importing files, including `src/lib/store-catalogue/sync-retention.ts` (#560).

### Removed
- Nothing removed.

## Release 27 — Settings rebuilt on the spec renderer + the explicit-Publish race fix (2026-12-11)

Status: LIVE — deployed 2026-12-11.
Deployed head: main 92434320dd2d0f9234f66409c0ac0cd39b0c37be (staging → main via PR #551; PR head 12f4fd9eb28bf4ea1aeb7a436b348823f4ba2968).
Deploy completed: 2026-12-11 22:24 PHT.
Hostinger build: 01a2657c-9d16-7ab0-978a-6b04ac45fb3b (state completed).
Archive: hsa-9243432-20261211.zip (45,684,185 bytes, sha256 59f6e3b31ea5885bc74a21b65521275f1cc3963f94081b513405ff70708a347d).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed. Keyless checks all answered the guard's 401 ("API key is not valid"): GET /api/v1/store-catalog, POST /api/v1/gateway/submissions and the tracking GET — the routes are live and refusing without a key, unchanged. The public store-photo route answers 404 for a nonexistent id (the gated route is live).
Backup: 506a4d3b720278b9ebb9b0be763376137903b3be272b8aecfbbe91437dde1df5 — u981195404_7Yzwf-pre-r27-2026-12-11.sql.gz (99,004 bytes), the same-day pre-Release-27 export of the live database, proven before use (gzip integrity, 80 CREATE TABLEs).
Rollback: redeploy archive hsa-256c257-20261210.zip (Release 26). The one schema migration is additive (below); the Release 26 code ignores it, so rollback is a straight archive redeploy.
PRs: #538 (renderer spike on the Users list), #539 (catalog foundation — all 32 Settings cards catalogued, Money handling, label registry, hardened validator/renderer), #540 (the Settings shell goes spec-rendered), #541 (Users), #542 (Businesses, Features, Email alerts, App identity), #543 (PR 4 fix round), #544 (Tax and BIR), #545 (Invoice booklet), #546 (Print & company + Quote terms), #547 (Approval rules), #548 (Audit), #549 (Documents + API keys + consistency sweep) — all to staging — and #551 (release to main, carrying the race-fix rounds below).
Migration: YES — one additive schema migration, 20261209120000_audit_action_reveal (from #548), applied on live by the build's `prisma migrate deploy` step. PENDING FOLLOW-UP: the armed quote-terms data migration (`tests/ops/migrate-quote-terms-home.ops.test.ts`, from #546) has NOT run on live yet — it needs the live database password, which only Jerwin can hand over (as a mode-600 file on the server desk, never in chat). Until it runs, quote terms keep working from their current home; its completion will be recorded in the next release note.
Review: gate of record at the release PR head 12f4fd9eb28bf4ea1aeb7a436b348823f4ba2968 — lint 0, typecheck 0, build 0, 461/462 test files and 4,321/4,322 tests passed (1 skipped, as before); Actions verify SUCCESS at that head (run 48798569206). The race fix on this PR went through six review rounds (full gate + separate cold review + scenario hunt each round, verdicts before merge). The last Major (round 5, F5-R5-1) is closed by the probe-instant fix described under Fixed; round 6 closed CLEAR on Majors, with two Minor notes recorded, both in the safe direction: in rare timing coincidences a publish can refuse when it could have proceeded (a switched-off listing is never published over, and simply retrying the publish succeeds) — F6-R6-1 (the lock probe cannot tell which writer held the entry lock) and F6-R6-2 (a same-millisecond tie breaks toward refusing).

### Added
- The Settings area is rebuilt on the in-house spec renderer (the A2UI direction): every one of the 32 Settings cards — Users, Businesses, Features, Email alerts, App identity, Tax and BIR, Invoice booklet, Print & company, Quote terms, Approval rules, Audit, Documents, API keys — is now described as data and rendered by the app's own components, so wording, order and layout stay consistent and future Settings changes are small data edits instead of new screens (#538–#549).
- The Audit change log gained readable diffs: field labels from the shared label registry, person-pair rows shown as people, and a pager for long logs (#548).
- The Invoice booklet card gained the linked-group toggle and a sticky save bar, so long cards keep their save action in reach (#545).

### Changed
- The sidebar release line now reads "Release 27" (APP_RELEASE 26 → 27 in `src/lib/release.ts`, with its companion test pins).
- Money fields across Settings now format as you type and accept the comma decimal separator without mangling the value (typing 0,5 no longer becomes 5) (#539, #547).
- Bank account numbers on the Print & company card are masked in the editor, and the Quote terms card moved to its settled home with summary hints and a save bar (#546).

### Fixed
- The explicit-Publish race (the Release 26 defect that stopped this release's first attempt): if a listing was switched OFF at the very moment someone published it, the publish could win and put a switched-off listing live. The publish decides the race with two checks — the audit trail's record of the switch-off, and a lock probe that sees whether a switch-off is still in flight. Before, the two checks were read at two slightly different moments, and a switch-off landing exactly between those moments slipped past both. Now both checks are judged at ONE single instant: the moment the publish first touches the database (the probe). In plain words, that instant is the line that decides what "landed first" means — a switch-off already landed at that instant stands complete in the record the publish re-reads under its lock, so the publish never acts on a state it has not seen; a switch-off still in flight at that instant is caught by the probe; one landing later is caught by the audit check against the same instant, or waits behind the publish's lock and lands after it through the normal switch-off path. That definition is written in the code where the decision is made (`runPublish` in `src/lib/store-catalogue/service.ts`).
- Label association, save-bar span and error presentation defects the Settings train's own cold review caught in PR 4 (#543).

### Removed
- Nothing removed.

## Release 26 — Store catalogue, website sync and the "Show on website" switch (2026-12-10)

Status: LIVE — deployed 2026-12-10.
Deployed head: main 256c2572475a15965b3984e87135fa79e1f58b24 (staging → main via PR #536; PR head 05255bba).
Deploy completed: 2026-12-10 21:01 PHT.
Hostinger build: 01a26009-9f76-7841-899f-569ce200f3e3 (state completed).
Archive: hsa-256c257-20261210.zip (45,512,515 bytes, sha256 0ce63244683f1ee6eb3a99a97165c1945956ec10390e01cb2b8cedf56fd24fbb).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed. Keyless checks: GET /api/v1/store-catalog returned the guard's 401 ("API key is not valid") — the sync route is live and refusing; under Release 25 it did not exist (404). The leads routes still answer 401 without a key (POST /api/v1/gateway/submissions and the tracking GET), unchanged.
Backup: 28e505ccd2381dbd956da4546b5204250f62fc950693a29cbc026a74724ffb04 — pre-r26-2026-12-10.sql.gz (99,646 bytes), the same-day pre-Release-26 export of the live database, proven before use (gzip integrity, 73 CREATE TABLEs).
Rollback: redeploy archive hsa-eaf9c23-20261207.zip (Release 25). This release's migrations are additive only (new tables, below); the Release 25 code ignores the new tables, so rollback is a straight archive redeploy. One note: if the website has started pulling the sync feed by then, a rollback removes that endpoint and the website keeps serving its last good catalogue copy, per its settled failed-sync behaviour.
PRs: #521 (catalogue schema + domain core), #523 (catalogue screen + category vocabulary editor), #526 (listing photos), #527 (specs editor, storefront preview, change history), #530 (catalogue seed), #531 (sync feed endpoint + prune command), #532 (Item Website panel + "Show on website" switch), #533 (switch-off Approver gate), #534 (FAQ editor + Google snippet preview) — all to staging — plus #525, #528 and #529 (test-suite fixes, below), #535 (APP_RELEASE 25 → 26 bump with its companion test pins, to staging), #537 (Hide/Unhide Approver gate, to staging and cherry-picked byte-identically into the release tree), and #536 (release to main).
Migration: YES — additive only: the store catalogue tables (#521) and 20261208090000_store_catalogue_sync_feed (#531); applied on live by the build's `prisma migrate deploy` step.
Review: gate of record at the release head 05255bba2c21e3a6c07c0ccdf5b792596efc2faf — lint 0, typecheck 0, build 0, 444/444 test files and 4,022/4,022 tests passed; Actions verify SUCCESS at that head. Every train PR passed its own full gate plus a separate cold review and scenario hunt before merging. The release cold review found one Major — Hide/Unhide of an already-published listing was not behind the Approver gate — fixed as PR #537 and cherry-picked byte-identically into the release tree; the delta cold review of that fix was CLEAR and the scenario hunt on the release head was CLEAR.
The state this leaves live: the catalogue and the sync feed are live but empty — no listing exists yet, and no store:read API key has been created. The key is created in the ERP at the store cutover (an admin step), the first catalogue seed run is a separate later step, and scheduling the sync-feed prune rides the same cutover.

### Added
- The Store Catalogue: each Item can carry a website listing prepared inside the ERP — public short description, public specs, governed category, SEO title and description, search terms and FAQs — behind a readiness gate, so nothing reaches the website half-prepared (#521, #523, #527, #534).
- Listing photos: uploaded in the ERP, ordered by drag-equivalent controls, and served publicly only while the listing itself is live (#526).
- The "Show on website" switch — on the Item page's Website panel, as a quick toggle in the Items list, and as a checkbox on the item create form. All three are one switch over one publish/unpublish flow; an item created from a quote gets a hidden draft listing automatically (#532).
- A sync feed for the website: GET /api/v1/store-catalog under the new store:read API key scope. It serves the full published set or just the changes since the last pull (with a checksum), and sends a removal notice whenever a listing stops being served, so the website's copy never keeps a dead product (#531).
- A catalogue seed command that loads listing drafts from the store file and prints a reconciliation report — entries it cannot match are reported, never force-created, and a price without a committed source lands as indicative, never firm (#530).
- A prune command for old sync-feed rows, keeping at least 90 days of history (#531).
- A category vocabulary editor for the governed store categories (#523).

### Changed
- The sidebar release line now reads "Release 26" (APP_RELEASE 25 → 26 in `src/lib/release.ts`, in PR #535 with its companion test pins).
- Publishing authority is tightened: switching off, hiding or unhiding a listing that is already published now requires an Approver. Staff can still prepare and edit drafts exactly as before (#533, #537).

### Fixed
- Test-suite defects the train's own gates caught (test code only; no user-facing behaviour changed): a leads test with a hard-coded date that would have started failing the day after it was written (#528), a catalogue test that leaked a category into later suites and failed them (#529), and a slug-token collision in the twin-slug tests (#525).

### Removed
- Nothing was removed: no feature, data, or setting was dropped by this release.

## Release 25 — Website leads intake: website enquiries now land in the ERP (2026-12-07)

Status: LIVE — deployed 2026-12-07.
Deployed head: main eaf9c237b8590f966061721cc1b30396904b0364 (staging → main via PR #522; PR head 07b56e5).
Deploy completed: 2026-12-07 17:28 PHT.
Hostinger build: 01a24fd4-0421-7329-8721-c9beb4950ed8 (state completed).
Archive: hsa-eaf9c23-20261207.zip (45,265,116 bytes, sha256 2936f0a4e88cf029d82df38a69b305f1de7b316d1a19d4a84fae28ec28eba54b).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed. Keyless checks against the new leads routes returned the guard's 401 ("API key is not valid") on both the submission POST and the tracking GET — the routes are live and refusing; under Release 24 they did not exist (404). No live API key has been created and no live lead has been fired: the live key is Jerwin's step, and the joint live proof with the Website lane follows it.
Backup: 0715fd56f6168a02a1bcf9a0854cd03e6d821a5a388cbc71037f858e8b7e80af — pre-r25-2026-12-07.sql.gz (98,763 bytes), the same-day pre-Release-25 export of the live database, proven before use (gzip integrity, 71 CREATE TABLEs, User and Session tables present).
Rollback: redeploy archive hsa-0969730-20261206.zip (Release 24). This release carries an additive migration (below); the new tables are ignored by the Release 24 code, with ONE caveat from the scenario hunt: if a LEAD DocumentSeries row has been created on live, the Release 24 Prisma client does not know that series — check before any rollback once leads exist.
PRs: #515 (leads schema), #516 (intake endpoint), #517 (tracking reads), #518 (staff leads inbox), #519 (intake review fixes), #520 (idempotency replay fix) — all to staging — and #522 (release to main, including the APP_RELEASE 24 → 25 bump with its companion test pins and both release-branch fix rounds below).
Migration: YES — 20261206183000_add_lead_tables, additive only (the new Lead tables); applied on live by the build's `prisma migrate deploy` step.
Review: the leads train passed the full gate per PR on staging (PR #520 at head 60b4372d: Actions verify run 47739147024 SUCCESS), and the joint test fire with the Website lane passed all 9 cases against staging (real submission 201 + reference; replay with fresh per-attempt fields deduped, never 409, no serial consumed; same-key/changed-body 409 with the exact contract body; concurrent double-submit produced exactly one lead; tracking and timeline shapes exact; the /track page rendered against the real response; the Slice 3 cart re-walk passed; sends fail closed with no key). On PR #522 the cold review was CLEAR and the scenario hunt found one Major (M1, admin-triggered, in the leads tracking/settings area) — fixed on the release branch (73604617); the delta passes on that fix found a flaw in the fix itself (M1-F1: the pin sat in the shared settings schema, where an already-stored value could clash with it) — fixed in round 2, and delta round 2 closed CLEAR on both passes at the merged head. Noted Minors are recorded in PR #522 and do not block.
The unlock for this release: Jerwin's "approve all" on 2026-12-07, given after the joint test fire passed. The website side already carries the sender (their PR #132, dormant in their v9.6); the chain goes live when Jerwin creates the live leads key in Settings → API Keys and the value is placed in the website's hPanel env — until then the intake sits dormant.

### Added
- The website leads intake: POST /api/v1/gateway/submissions accepts the website's lead submissions (quote requests, contact enquiries, callback requests, quick RFQs) under a Bearer API key holding the new leads:write scope, behind the existing API guard. An Idempotency-Key is required; an honest retry of the same submission returns the original reference instead of a duplicate or an error (#516, #520).
- Public tracking reads for a lead reference — GET /api/v1/gateway/submissions/{ref}/tracking and GET /api/v1/timeline/public/references/{ref} — under the new leads:read scope, returning status and dates only (#517).
- A staff Leads inbox in the ERP for the received leads, including the guarded proposal that matches a lead to an existing customer (#518).
- Two new API key scopes, leads:write ("Leads — create (website intake)") and leads:read ("Leads — read tracking status"), so the website's key holds exactly those and nothing else (#515).

### Changed
- The sidebar release line now reads "Release 25" (APP_RELEASE 24 → 25 in `src/lib/release.ts`, in PR #522 with its companion test pins).
- The API idempotency guard gained an opt-in exclusion list for per-attempt volatile fields; only the leads route uses it — the store-orders and customers routes still compare the full body exactly as before (#520).

### Fixed
- Honest website retries no longer hit a 409 wall: the idempotency comparison excludes the fields that legitimately change per attempt (the single-use Turnstile token, the anti-spam verification timestamp, the submitter IP, and the payload's submitted-at time), so a lost-response retry replays to the original lead; a changed stable field still conflicts with a 409 (#520).
- Intake validation now matches the database columns exactly (length caps and integer ranges), so an oversized or out-of-range submission is refused with a clean 400 instead of a 500 that lost the lead; the inbox bulk change is capped and reported, and the customer-match cascade keeps its ambiguity guards (#519).
- Two flaws caught by this release's own review passes and fixed on the release branch before deploy: the scenario hunt's Major in the leads tracking/settings area, and — found by the delta passes on the first fix — a pin placed in the shared settings schema that an already-stored value could clash with. The second fix round closed both; delta round 2 passed CLEAR (#522).

### Removed
- Nothing was removed: no feature, data, or setting was dropped by this release. Existing API routes are unchanged in behaviour, except for the opt-in idempotency exclusion that only the new leads route uses.
## Release 24 — Booklet serial release: an admin can free an orphaned booklet number (2026-12-06)

Status: LIVE — deployed 2026-12-06.
Deployed head: main 0969730a27a9d5df6dec7d85c144dc7e689d3831 (staging → main via PR #513; tree 23e49dc9613e60452917e070d0af72631400f028 — the gated staging tree, with main's release-note history preserved verbatim).
Deploy completed: 2026-12-06 17:53 PHT.
Hostinger build: 01a24ac4-b189-715a-9f96-4a2bf31df0d4 (state completed).
Archive: hsa-0969730-20261206.zip (45,211,654 bytes, sha256 0e1dc6b597b9511917cd885ca5382f7496c78743a35b121beb7eec5040637aea).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed.
Backup: b95aed674e1628ca9a72dceaa30ded879322ac8838a2cafe42538bb168638e34 — the same-day pre-Release-24 export of the live database, proven before use (gzip integrity, 71 CREATE TABLEs, login-critical tables present).
Rollback: redeploy archive hsa-66086a1-20261206.zip (Release 23). No migration in this release, so the Release 23 code serves this release's data unchanged — rollback is a straight archive redeploy.
PRs: #509 (booklet claim release action, to staging), #512 (APP_RELEASE 23 → 24 with its companion test pins, to staging), and #513 (release to main).
Migration: NO MIGRATION — no schema change in this release.
Review: PR #509 passed the full gate at its rebased head 2b9f72ee — the rebased patch is byte-identical to the build-gated patch (range-diff '='), so the build-phase passes carry over unchanged: cold review CLEAN, scenario hunt NO BREAKS, and both mutation proofs (guard disabled → exactly the 5 holder-refusal tests fail; claim lock removed → the concurrency test breaks, giving 2 successes instead of 1 success + 1 refusal + 1 audit row). The gate's full suite read 3,582/3,587, the only failures being the known shared-test-DB serial-collision flake family in the customer-return tests, cleared by a scoped re-run at the same exact head (5/5 PASS); Actions verify run 47631000287 SUCCESS. PR #512 passed at its exact head 7b009419 (417 files / 3,587 tests ALL PASSED, Actions verify 47632845653 SUCCESS). The release head 0969730a received CI run 47634540746 SUCCESS at the exact head. One design decision is recorded in PR #509's body: the codebase hard-blocks deletes except through the symbol-keyed allowance gate in `src/lib/no-delete.ts`, so the claim release is sanctioned as the app's second gated delete path — the gate scoped to exactly `["BookletSerialClaim"]`, admin-only, audited; the two no-delete test pins were extended to name the new file and no assertion was weakened. The post-release delta re-round (Review Board run 130, signed DELTA-COMPLETE 9.5) closes finding 1645 as FIXED on this evidence.
Known follow-ups (queued for the next fix batch; neither blocks anything): the success message over-promises "free to be claimed again" in the voided-spoiled case — a state no app code can reach today; and a stale header comment in `src/lib/delete-allowance-key.ts` still says "exactly two" importing files where there are now three.

### Added
- An Admin-only "Release claim" action on the booklet page (#509): when a booklet serial number's (SI/DR/CR) claim is orphaned — the claiming document is gone and the number was never marked spoiled — an admin can now free the number so it can be claimed again. The release runs inside the write transaction behind a lock on the claim row, refuses while any billing, delivery or collection still holds the number in any state (a voided document keeps its claim) or while an active spoiled record holds it, requires a reason, and writes an audit-log entry in the same transaction as the claim is released.

### Changed
- The sidebar release line now reads "Release 24" (APP_RELEASE 23 → 24 in `src/lib/release.ts`, #512).

### Fixed
- Finding 1645: an orphaned booklet serial claim — its document deleted, never marked spoiled — could never be released, so the serial number stayed blocked permanently and there was no path in the app to free it. The new Admin-only release action above is the fix.

### Removed
- Nothing was removed from the app: no feature, data, or setting was dropped by this release. The one deletion this release performs is its purpose: releasing a claim deletes that claim record — admin-only, reason required, and audit-logged in the same transaction.

## Release 23 — Terms of Sale version line moves to v3.1 (2026-12-06)

Status: LIVE — deployed 2026-12-06.
Deployed head: main 66086a1bb1d3b23550370fa4c7af1bd9ae323810 (staging → main via PR #510; tree d8ab59658488fd3b59822fe194c1f67819c99c1a — the gated staging tree, with the Release 22 entry above preserved).
Deploy completed: 16:27 PHT.
Hostinger build: 01a24a75-aa36-707f-96f4-c6d39179c746 (state completed).
Archive: hsa-66086a1-20261206.zip (45,203,320 bytes, sha256 467a8c8e4dff2ee5c47f5c8be960e51253cee38046047e7b6fb790e1bd729228).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed. The sidebar on the live app was read in Jerwin's Chrome after the deploy and shows "HACIEN Staff · Release 23".
Backup: 87af234fd271475ea8ff8c60ea3ba83d04912eec9fa5210d41f62689b3820622 — the same-day pre-Release-23 export of the live database, proven before use (gzip integrity, 71 CREATE TABLEs, login-critical tables present).
Rollback: redeploy archive hsa-262ea25-20261206.zip (Release 22). No migration in this release, so the Release 22 code serves this release's data unchanged — rollback is a straight archive redeploy. The Settings step below is data, not code: rolling the code back does not undo it, and the v3.1 line is the correct wording under either release.
PRs: #507 (Terms of Sale version-line bump, to staging), #508 (APP_RELEASE 22 → 23 with its companion test pins, to staging), and #510 (release to main).
Migration: NO MIGRATION — no schema change in this release.
Review: PR #507 passed the full gate at its exact head c417fa20512a4da96f6a2e395f9ea4eb308c0947, with print proof as a hard gate: before/after prints of a COD quote and a custom-terms quote differ by exactly one line — the version line — with both Point 2 variants byte-identical; cold review CLEAN, and a scenario hunt that caught the live-Settings catch recorded below. PR #508 passed at its exact head 3abf675e with Actions SUCCESS. The release head 66086a1b received CI run 47627137264 SUCCESS at the exact head.
Live Settings step (part of this deploy, done 2026-12-06 16:31 PHT): live prints read the policy version line from the stored Settings, not from the code default — and the live stored line still read "Terms of Sale v1.1 · Warranty v1.1 · Privacy v2.3 · haciensolutions.com/policies", older than the code's v3 default. After the deploy, the field was set in Settings → App identity to "Terms of Sale v3.1 · Warranty v1.1 · Privacy v2.3 · haciensolutions.com/policies", saved and read back after a reload; it is Settings Version 11, in effect since Dec 6, 2026, 4:31 PM. Documents already issued keep the version line pinned in their own settings snapshot; documents created from now on carry v3.1.
The unlock for this release: the printed wording has been the v3.1 text while the version line stayed at v3, held until the retained lawyer confirmed v3.1. Jerwin confirmed on 2026-12-06 that the lawyer has read v3.1 and given the go. The three optional refinements suggested by an AI review were not adopted — the go was on the text as written.
The post-release delta re-round on the Review Board closes findings 128 and 175 as DECIDED on the 2026-12-06 evidence dig (both proven not defects), and records the dig's identified dispositions on findings 119, 134 and 174 without closing them — 119 and 134 are data-completeness records whose fix options are still to be planned, and 174 is pure data variation under one print rule, with no build proposed.

### Added
- Nothing — this release adds no feature. It carries one version-label fix (below) and the release-number bump.

### Changed
- The sidebar release line now reads "Release 23" (APP_RELEASE 22 → 23 in `src/lib/release.ts`, #508).

### Fixed
- The printed policy version line now matches the terms wording that has actually been printing: "Terms of Sale v3.1" instead of v3 (#507 — the single source constant `TERMS_OF_SALE_VERSION` in `src/lib/print/terms-block.ts`, with the seed default, test pins and snapshots moved in lockstep; the two Point 2 texts are byte-identical to before). On the live site the stored Settings line was older still (v1.1) and was brought to the full v3.1 line by the Settings step above, so new live prints now show v3.1.

### Removed
- Nothing was removed: no feature, data, or setting was dropped by this release.

## Release 22 — Fix batch: menus, booklet paging, TIN masking, print stamp, search fit, sidebar release line (2026-12-06)

Status: LIVE — deployed 2026-12-06.
Deployed head: main ae2862cebeed1e7629ab9a9da6256c0a9c81fffc (staging → main via PR #505; gated head staging 262ea25d8cb742db41a6c66d01e0b6b61cd9c1ad — merge tree proven equal to the gated staging tree d9c7306390f32b34636e8b0846cf812027999dec by git merge-tree before the merge).
Deploy completed: 13:34 PHT.
Hostinger build: 01a249d7-8ee3-707b-9d7e-4eda3267a4ca (state completed).
Archive: hsa-262ea25-20261206.zip (45,201,205 bytes, sha256 b8fe9e8b8ffb0ba1adf4bce59e1a2d3947e701223c8c89dd4e3dd7f414cc55d0).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed.
Backup: 99692b7a6d35ffc82b544f3a53b73b83f7a482db5cc7a7d6b42537a86d8cc6ee — the same-day pre-Release-22 export of the live database, proven before use (gzip integrity, 71 CREATE TABLEs, login-critical tables present).
Rollback: redeploy archive hsa-3e59bd2-20261205.zip (Release 21). No migration in this release, so the Release 21 code serves this release's data unchanged — rollback is a straight archive redeploy.
PRs: #497 (B3 tile titles), #498 (B1 menu clamp + click ownership), #499 (B6 search placeholders), #500 (minimatch bump), #501 (B4 supplier-TIN masking), #502 (clarity sidebar release line), #503 (B5 print stamp), #504 (B2 booklet paging) — all to staging — and #505 (release to main). B7 (finding 714, Backups leg) was evidence-only and carries no PR.
Migration: NO MIGRATION — no schema change in this release. `prisma/schema.prisma` and `prisma/migrations/` do not appear in the release diff (25 files), verified from the diff file list in PR #505.
Review: every batch PR passed the full gate at its own exact head plus an independent cold review and scenario hunt during the build phase. The release head 262ea25d received its own passes: CI run 47609230470 SUCCESS at the exact head (verify job green), a cold review of the full release diff CLEAN (review-release22-cold.md; two non-blocking observations — the lockfile carries npm dev-flag churn beyond the one minimatch version change, and one search-affordances test pin was deliberately replaced with an exact-match pin, documented in the code), and a scenario hunt NO BREAKS (review-release22-hunt.md) covering migration safety, rollback compatibility, the booklet paging + dropped save-cap decision, and the TIN masking surfaces. The hunt adds one rollback-runbook note: if an admin widens a booklet range while Release 22 is live and the release then rolls back, narrow the range in Settings around the rollback — Release 21's unpaged grid has the same wide-range memory exposure this release fixes (a pre-existing Release 21 behaviour, not something this release introduces). The post-release delta re-round on the Review Board closes this batch's findings: 1668, 1669, 1670, the 51/214 stamp leg, the 763 N-21 leg, the 162 TIN follow-up leg, and 714 on evidence.
Known follow-ups (named, none blocks this release): the purchase-order detail page still shows the supplier TIN in full — this release masks the suppliers list and top search only; the PO page is the one remaining unmasked surface and is a named follow-up for the delta re-round. Finding 225 (native date inputs render in each browser's locale) was closed by decision on 2026-12-05 — KEEP, no build — and files as DECIDED at the delta re-round, together with findings 1419/1420 (rounding artefacts of a one-off ARTA report PDF, proposed DECIDED under Jerwin's 2026-12-03 ruling). Residuals 119/128/134/174/175 remain open, still waiting on the data named in the improvement plan.

### Added
- The sidebar now shows which release the app is running — "Release 22" — read from one place in the code (`src/lib/release.ts`, APP_RELEASE), so the version is visible in the app for the first time (#502).

### Changed
- minimatch, a file-matching library used only by the build and test tools, moves from 11.0.5 to 11.0.10 (lockfile only, #500). It clears a known advisory (GHSA-cf2h-pxjq-68xw — a crafted pattern could make the matcher grind); it never runs in the live app and changes no app behaviour.

### Fixed
- Dropdown menus (Actions, More, row menus) now stay inside the screen at every width — including the 641–768px band — and an open menu owns its clicks, so a tap on a menu item can no longer land on the row underneath and open the wrong record (findings 1668 and the 1654 residual band, #498).
- The booklet page now shows a very large series range one page at a time instead of building every slot at once, so a wide range can no longer exhaust the app's memory and kill the page (finding 1670, #504). The delivery skipped-serial count is now computed arithmetically and matches the paged grid (#504).
- Tile titles with long unbroken text now wrap inside their own tile instead of spilling across the neighbouring tiles (finding 1669, #497).
- Supplier TINs are now masked on the suppliers list and in the top search results, the same masking the rest of the app already used (finding 162 follow-up, #501).
- The DRAFT / VOID stamp on printed documents now repeats on every page instead of appearing on page 1 only, so no later page of a draft or voided document can pass as final (findings 51/214 residual leg, #503).
- Search box placeholder text now renders whole, with its margin, at phone and desktop widths instead of being cut off (finding 763, N-21 leg, #499).

### Removed
- The save-time cap on the booklet series range is removed (#504): a wide stored range is legitimate data, and the paged grid — not a save cap — is the fix for the memory problem. Nothing else was removed: no feature, data, or setting was dropped by this release.

## Release 21 — Documents sub-tabs on the sales order page (2026-12-05)

Status: LIVE — deployed 2026-12-05.
Deployed head: main 3e59bd2165896ca563c25dfd62c0109de1485b68 (staging → main via PR #495; merge tree verified equal to the gated tree).
Deploy completed: 2026-12-05 17:09 PHT.
Hostinger build: 01a24576-3652-706d-9cf9-44781173fff3 (state completed).
Archive: hsa-3e59bd2-20261205.zip (45,185,124 bytes, sha256 71d3705ed58cbca81b9fda63774f9185049a447c71fcabd7b4df468eaf79706d).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed. The Documents tab itself sits behind sign-in, so the new sub-tab row was not directly re-read on the live page; the deployed archive was built from the exact tree that passed the gate and both review passes, and the sub-tab surface was screenshot-proven at PR #493.
Backup: c2692e741470f2415b5399cd9e7709907446ac05a88b5dedac38d99362ae4599 — the same-day pre-Release-21 export of the live database, proven before use (gzip integrity, 71 CREATE TABLEs, login-critical tables present).
Rollback: redeploy archive hsa-bae3c48-20261205.zip (Release 20).
PRs: #493 (Documents sub-tabs, to staging) and #495 (release to main).
Migration: NO MIGRATION — no schema change in this release.
Review: PR #493 passed at its own head c6187c78 (full gate 409 files / 3,540 tests green, cold review CLEAN, scenario hunt NO BREAKS 8/8, Actions verify SUCCESS, desktop + 390px captures analyzed). The release head 7c852786 received its own passes: CI run 47499962676 SUCCESS at the exact head, a cold review of the release diff CLEAN, and a scenario hunt NO BREAKS (9 areas, ~15 cases). The release diff is exactly three files: the sub-tabs page change, its test, and the Release 20 entry above catching up on main (merged to staging after Release 20 shipped — the same catch-up pattern Release 20's release had with Release 19's entry).

### Added
- The sales order Documents tab now carries a sub-tab row — Source | Billings | Collections | Delivery receipts | Purchase orders, each with its count in the same badge style as the top-level tabs — and shows one document type at a time instead of one long stacked card (#493).

### Changed
- The Overview card's "View billings →" link now lands on the Billings sub-tab of the Documents tab, so it still opens the billings list directly (#493).
- Nothing else changed: every document, link and table column is exactly as before.

### Fixed
- Nothing — this release carries no defect fix. It is the sub-tabs improvement Jerwin asked for from his SO-2026-0005 screenshot: the five stacked sections sat open all at once and the empty ones got in the way.

### Removed
- Nothing was removed: no feature, data, or setting was dropped by this release. All five sections are still there — each under its own sub-tab.

## Release 20 — Done Review fix wave: the run-122 findings, fixed (2026-12-05)

Status: LIVE — deployed 2026-12-05.
Deployed head: main bae3c48661973df0cea76955b3ec5e4373f30896 (staging → main via PR #492, merge commit 833c75478dc6f876db641ba84ada36ae527dd0ad; merge tree verified equal to the gated tree).
Deploy completed: 2026-12-05 16:10 PHT.
Hostinger build: 01a2453f-f7d7-707b-af7b-2805893ef1ec (state completed).
Archive: hsa-bae3c48-20261205.zip (45,179,047 bytes, sha256 7470e7e378cb54c2a048489d73635efda8db46a0c59b96d9709cbe5f1b5140f6).
Live smoke: https://app.haciensolutions.com/login returned HTTP 200 on a fresh fetch after the build completed.
Backup: b83da40fb1afbd98b5047778284e3ce96d05b5ab12c2bbf395481a84b4787440 — the same-day pre-Release-20 export of the live database, proven before use (gzip integrity, 71 CREATE TABLEs, login-critical tables present).
Rollback: redeploy archive hsa-1668498-20261203.zip (Release 19). Caution recorded with this release: before any future rollback to Release 19, check OrderTextSent for rows in the new `claimed` / `released` states this release introduces.
PRs: #439–#491 (the 53 Step 5 wave PRs to staging — 51 task PRs plus follow-ups #445 and #451; tasks 1.1 and 7.20 closed by diagnosis with no PR) and #492 (release to main).
Migration: HAS MIGRATION — two additive migrations, both single ALTERs adding new nullable/defaulted columns; no existing column or table changed or dropped. `20261203120000_order_text_claim_state` adds the claim-state column to the order-text dedup record; `20261203180000_order_text_claimed_at` adds the nullable claim timestamp used to fence claim ownership.
Review: this release answers Review Board run 122 (the full review of the finished ERP, signed complete-with-failures, 8.5/10). The post-wave delta re-round 125 signed delta-complete, 9.5/10: 78 findings closed — 77 fixed and 1 closed as not-reproduced (finding 1647, the Settings toggles item, was a test-harness artefact — the driver never confirmed the save dialog; it was never marked fixed). Gate chain: every wave PR passed the full local gate at its exact head plus an independent cold review and a scenario hunt; the final union gate ran 409 files / 3,540 tests, all green; PR #492's CI run 47398776317 SUCCESS at bae3c486, cold review CLEAN, scenario hunt NO BREAKS (including migration safety and rollback compatibility).
Known limits: the re-round filed three NEW findings at this head — none is a regression of this wave and none blocks the release: 1668 (Major — a card-row Actions dropdown can open partly off-screen at 390px and the next row can steal its clicks), 1669 (Minor — tile titles with long unbroken strings spill across tiles), 1670 (Major — the booklet page can exhaust memory when an admin booklet range is very large; live booklets run 1–500, so this needs a deliberately huge range). Finding 225's native date-input leg stays open as a decision for Jerwin — no browser lever produces one consistent date format, and this wave did not build a custom date picker. Named residuals riding along: the Actions menu in the 641–768px band, a supplier-TIN masking follow-up, and the DRAFT stamp appearing on page 1 only of multi-page prints.

### Added
- Global search now finds collections by CR number and deliveries by DR number, with the same permission fencing as the existing groups (#460).
- The billing print now carries the document's real references — the source quotation number and the DR number where they exist — and a human payment-terms label, instead of one synthetic "Billing for sales order …" line (#456).
- The packing list now carries the quote number and the buyer PO reference, a COD collection line for the driver on COD orders, a ruled write-in space for hand-written serial numbers, and a total-pieces line (#458, #490).
- The customer record's Transactions tab shows its count, and the Overview surfaces the customer's document numbers (#461).
- Tap (press) feedback on every tappable control class, and keyboard focus now returns to the control that opened a dialog or panel when it closes (#472, #475).
- SO Aging rows are clickable through to the order, and its sortable columns show their sort state (#489).
- A plain shared-device caution beside "Keep me signed in" on the login form (#486).
- Collection-form guards a cashier can see: a warning when a withholding entry looks implausibly large for the amount being settled (warn-only — posting is never blocked), and a notice showing the peso difference when the preset 2307 rates differ from the ruled 1% + 5% split (#442, #446).
- Settings refuses to save a holiday list that repeats a date, with a message naming the duplicate (#444).

### Changed
- Order texts are now claimed before they are sent: the dedup record is written first and the unique claim decides, so two triggers firing at the same moment can no longer both send. A failed send releases its claim so a legitimate retry still works (#441).
- Staff push notifications for the same section are coalesced inside a short window, so one event no longer pushes twice to every phone (#447).
- The printed version line now names the same versions as the terms blocks printed above it — the line reads Terms of Sale v3, matching the block (#452).
- The QR code caption on prints now says "Scan to view our policies" — what the scan actually does. The code still encodes the policies page; it no longer promises a verification the scan cannot perform (#454).
- Sales Order prints now open their terms speaking of the sales order, not of a quotation; the quotation variant is unchanged (#459).
- Terms point 1 now states the delivery-fee treatment truthfully from the document's own facts instead of the bare "quoted separately" line, and point 5 states the warranty position plainly (the manufacturer's warranty period applies; HACIEN handles the claim) (#463, #468).
- The DRAFT watermark now renders behind the document content: it stays unmistakable on paper but no longer sits over the amounts and terms, and it no longer leaks into the PDF text layer (#457).
- Books screens (registers, monthly profit, operations, backups, reminders) take the app's standard blue link and tab treatment (#474).
- Names and jargon are unified: "Purchase Orders" everywhere, the ATC column and withholding labels are explained in place, and the Books profit explainer states both period bases without seeming to contradict itself (#488).
- Animation timings now come from the shared motion tokens instead of four hard-coded durations — no visible change; one token edit now retunes everything (#471).
- The Billing landing carries the list search, and list empty states now distinguish "No matches for …" from a genuinely empty list (#464).
- Search placeholders and hints tell the truth: the global search placeholders name the real coverage, and the Quotes / SO / PO / Customers lists show a "press Enter" hint where filtering happens on Enter (#469).
- The 2307 worksheet header labels its units — certificates counted separately from ATC lines (#477).
- Home comparison captions name their basis ("vs the same days last month") and show an honest no-comparison state when the earlier period is zero; the "Needs action" rows carry the amounts that make them actionable (#481, #484).
- Statuses on the Sales Order Documents tab render through the shared label chips, and the SO Aging grand-total label names all three figures it totals (#466, #465).
- Avatar initials derive from letters only, so a name ending in a bracketed word no longer produces an initial like "A(" (#482).
- Customer TINs are masked on the customers list; the full value remains on the record itself (#487).
- The letterhead Website field is validated (an email address can no longer be saved silently as the company website), and a bad value stored earlier can no longer break the app shell when settings are read (#443, #445).
- Print pagination keeps a document's closing block with its body: a document that fits one page prints one page (#462).

### Fixed
- Duplicate customer texts: two near-simultaneous order-confirmation triggers could each send the "Order confirmed" text (reproduced 3 of 5 rounds in the review). The claim-first dedup makes it exactly one send (#441).
- Money sliced mid-number on phones: billing amounts, balances and stat values at 390px were cut by a no-wrap rule (₱10,0…). Record rows now stack at phone width and money always renders whole (#449).
- The record Actions menu opened 32px off the left edge of a phone screen, slicing every label; it is now clamped inside the viewport (#450).
- The quote editor's closed Business and Customer pickers truncated the company name mid-word at 390px — the two HACIEN businesses differ exactly in the cut-off suffix. The selected value is now identifiable (#453).
- Money forms fail closed where they silently posted before: a collection 2307 line with an amount but no rate is refused (mirroring the payables rule), a supplier payment applying withholding with no ATC code is refused, and a PAID billing can no longer be edited (#440, #439, #467).
- Settings saves no longer fail silently in the letterhead path, and the holidays duplicate above replaces a silent read-time dedupe (#443, #445, #444).
- Books registers sort document numbers numerically — INV-9 now lands before INV-10 on same-date rows (#448).
- Joined-up text fixed: "Phone alertsNot set up yet" in the bell panel header and "Send a new linkBack to sign in" on the reset-password page now render with their gaps (#473).
- Sales Order and Purchase Order lists in the 641–768px band no longer crush customer names into 3–5 wrapped lines or push the Progress column off-screen (#476).
- The booklet chip row no longer slices "Collection Re…" mid-word at 390px, and the booklet grid's legend now sits ahead of the grid with Voided and Spoiled distinguishable at a glance (#480, #491).
- Search placeholders no longer clip mid-word on the Items, Contacts and Sales Orders lists (#483).
- The quote editor's icon-only line controls (move up / move down / remove) gained visible labels (#479).
- The Apply Credit confirmation dialog formats its amounts through the peso formatter instead of raw decimals (₱5,450.00, not ₱5450.00) (#478).

### Removed
- The bank / e-wallet payment block no longer prints on the packing list. Delivery documents go to drivers and receiving staff; payment instructions belong on quotations and billings, which keep theirs (#455).
- The duplicate phone-only 1701Q strip above the income-tax filings card on Home — it repeated the card's first row and linked where the card already links (#485).
- The duplicated "Cash we receive after withholding" totals box in the quote editor, and the "Waiting for approval" status on a quote that has never been saved (#479).
- Nothing else was removed: no feature, data, or setting was dropped by this release.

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
