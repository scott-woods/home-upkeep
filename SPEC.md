# Home Upkeep: v1 Spec

A private, installable web app for two people (you and your girlfriend) to track recurring home chores, daily routines, and one-off tasks. It works on both iPhones, stays in sync, costs about $0 to run, and is built to be easy for one engineer to maintain.

Status: spec only. No code written yet.

---

## 1. Goals and constraints

| Constraint | Decision |
|---|---|
| Works well on both phones | Mobile-first PWA, installed to the iOS Home Screen |
| Stays in sync | One shared server database. Clients refetch on open/refocus and after every change |
| Free or nearly free | Cloudflare free tier. No email provider and no domain required |
| No app store | PWA only |
| Simple to maintain | One TypeScript codebase, one deploy, one SQLite-style DB, no queues or extra services |

Users: exactly two, fixed. Both on iPhone.

---

## 2. Core concepts

The app has **three separate concepts**. They live in separate tabs and never share a list.

### 2.1 Chores (recurring maintenance)
Things that need doing periodically, such as vacuuming, changing the air filter, or taking the trash to the curb.

Fields: title, notes (free text, e.g. "filter size 16x25x1"), category/room (optional), assignee (optional: you, her, or unassigned), schedule, due date.

Two schedule types:

**A. Floating ("at least every N")**
- Interval: every N days, weeks, months, or years.
- It behaves like a quota, not a calendar slot. Completing it sets the next due date to `completion date + interval`, whether it was done early or late.
- Example: vacuum every 1 week, due Monday. Done Saturday, so next due is the following Saturday.
- Example: air filter every 3 months, done 2 weeks late, so next due is 3 months from the completion date.
- Month and year math clamps to the end of the month (Jan 31 + 1 month = Feb 28/29).

**B. Fixed weekday ("every Monday exactly")**
- Every N weeks (default 1) on a specific weekday.
- Completion does not move the schedule's anchor. The schedule is the series of dates `current due date + k × N weeks` (k = 1, 2, …), always stepping from the **current due date**, never from the completion date.
- Rule: `next = first date in that series strictly after max(today, current due date)`.
- Done early: due Mon Jan 5 (N=1), done Sun Jan 4, so next is Mon Jan 12.
- Done late: the chore shows overdue until completed, then steps forward in N-week increments until the date is after today. Due Mon Jan 5 (N=1), done Wed Jan 7, so next is Mon Jan 12.
- N=2, anchor Mon Jan 5: done Jan 5 or Jan 7, so next is Jan 19. Done Jan 20 (two weeks late), so Jan 19 is not after today and the next is Feb 2. The 2-week rhythm is preserved.
- Editing the due date by hand re-anchors the series. Editing the weekday moves the due date to the next matching weekday and re-anchors.

On creation, the first due date defaults to `today + interval` (floating) or the next matching weekday (fixed). It is editable.

#### Completion safety (two people, one chore)
- A completion request must include the **due date being satisfied** (`due_date` the client was showing). The server compares it to the chore's current due date inside the same transaction as the write. If they differ, the request is **rejected with 409 Conflict** and the response carries the chore's current state. No completion is written and no push nudge is sent.
- The client handles 409 by refreshing and showing "Already done by <name>" (or "Changed, please review"). Double-taps and retried requests are rejected the same way, so completion is safe to retry.
- **Undo applies only to the latest completion of that chore.** An undo request names the completion id and is accepted only if that completion is the chore's most recent one and the chore's current due date still equals that completion's `due_date_after`. Otherwise it is rejected with 409. Either user may undo the latest completion. Undo restores `due_date_before`, deletes that completion row, and does not send a nudge.
- Both rules apply to floating and fixed chores. Editing a chore's due date or schedule does not rewrite history, but it makes any pending undo for it stale, since `due_date_after` no longer matches.

### 2.2 Routines (daily checklists)
Two fixed checklists: **Morning** (feed the dog, give the cat treats, let the dog out) and **Night** ("close up shop": sink empty, trash out if needed, living room tidy).

- Items are user-defined and reorderable. Each belongs to Morning or Night.
- Each day is a fresh checklist. Unchecked items reset silently at the day rollover, with no overdue carry-over and no nagging.
- Every check records who and when. This is the history log.
- Day rollover is at **4:00 AM household time**, so a late-night "Night" checklist still belongs to that evening. It is a constant in v1.

### 2.3 Tasks (one-off to-dos)
A plain to-do list. Fields: title, notes, category (optional), assignee (optional), due date (optional). Completing a task marks it done. Done tasks go into a collapsible "Done" section, and history is kept. There is no recurrence, and tasks never appear in the chores view.

### 2.4 Categories / rooms
User-managed list (Kitchen, HVAC, Yard, …). Optional on chores and tasks. Used for grouping and filtering.

### 2.5 Completion history
Every chore completion, routine check, and task completion is logged with who, when, and (for chores) the due date it satisfied. Per-chore history is visible on the chore detail screen ("last done: Oct 3 by Sam").

---

## 3. Screens (mobile-first)

1. **Today / Chores** (default). Sections: Overdue, Due today, Upcoming (sorted by date). One-tap complete. A toast offers **Undo**, which restores the previous due date and removes the completion log entry, but only while that completion is still the chore's latest (see §2.1). Filter by category and by assignee ("mine" / "all").
2. **Routines**: Morning and Night checklists for today. Tap to check or uncheck.
3. **Tasks**: open tasks, with a Done section.
4. **Chore / task detail and edit**: notes, schedule, assignee, category, history.
5. **Settings**: my name, digest time, notification toggles, enable-push button, manage categories, manage routine items, household timezone (read-only display; it's configured server-side).

Design principles: big tap targets, one-handed use, no modal-heavy flows, works in light and dark mode.

---

## 4. Notifications (web push)

iOS web push only works for a PWA **added to the Home Screen** (iOS 16.4+). The app shows a guided "Add to Home Screen, then enable notifications" prompt on iPhone Safari.

**v1 notifications:**
1. **Daily digest**: per-user, at a time that person sets. Sent only if the count is greater than 0. Copy: "You have 3 chores due today (1 overdue)". It counts chores that are due today or overdue and are assigned to that person or unassigned. Routines and tasks are not included.
2. **Partner-completion nudge** (per-user toggle): "Alex completed *Vacuum living room*". Sent to the other person only.

Per-user settings: digest on/off, digest time, partner-nudge on/off.

**Mechanism:** a Cloudflare Cron Trigger runs every 15 minutes. For each user it checks whether their digest time falls in the current window and whether a digest has already been sent today. Sent state is stored so a digest is never sent twice. Nudges are sent inline when a completion is recorded. Dead push subscriptions (HTTP 404/410) are deleted.

**Deferred (see §7):** time-of-day reminders per chore, and location-based reminders. Location is not feasible in a PWA on iOS. A web app can't do background geofencing, and that would need a native app.

---

## 5. Authentication and access

- Exactly two accounts, created by the maintainer via a CLI script. There is **no public signup**.
- **Passkeys (WebAuthn)** are the only login method, with no passwords and no email.
- Enrollment: the script prints a one-time enrollment link (expires in 24h, single use). Each person opens it on their phone and registers a passkey, which syncs via iCloud Keychain.
- Session: secure, HttpOnly, SameSite cookie, long-lived (about 180 days) so the PWA rarely asks to log in.
- Recovery or new device: the maintainer runs the script again to mint a new enrollment link.
- Every API route requires a valid session. All data is household-wide, so the two users share everything.

**Deliberate deviation from "magic link":** magic links need transactional email. Free email APIs only deliver to arbitrary addresses once you verify a domain you own, which costs roughly $10/year plus DNS setup. Passkey enrollment links give the same "no password, only my two people" property with zero extra services. If you'd rather have email magic links, it's an add-on (§10).

**Caveat:** passkeys are bound to the hostname. Pick the final hostname before enrolling. Changing it later means re-enrolling both accounts, which is cheap with the script. A `*.workers.dev` hostname works. A custom domain is optional.

---

## 6. Recommended stack and reasons

| Layer | Choice | Why |
|---|---|---|
| Hosting and API | **Cloudflare Workers** with **Hono** (TypeScript) | Free tier is far above 2-user needs. One deploy serves both API and static frontend. Includes Cron Triggers. No server to patch |
| Database | **Cloudflare D1** (SQLite) | Free, relational (a good fit for chores, completions, history), simple migrations via SQL files, point-in-time restore |
| Frontend | **Svelte 5 + Vite** SPA, PWA manifest and service worker | Small bundles, little boilerplate, fast on phones. The service worker is required for iOS push and installability. It caches the app shell only, not data |
| Auth | **@simplewebauthn/server** (+ browser) | Standard WebAuthn library, runs in Workers |
| Push | Web Push (VAPID) via a Workers-compatible library (WebCrypto-based) | Works for iOS PWA push with no third-party service |
| Date logic | Plain pure functions with injected clock, plus a small date library (e.g. `date-fns`/`Temporal` polyfill) | The recurrence rules are the riskiest logic, so they must be isolated and unit-testable |
| Testing | Vitest (unit, plus Workers pool for API/DB integration), Playwright (e2e) | One toolchain, and the Workers pool tests against a real local D1 |
| Tooling | pnpm, Wrangler, TypeScript strict | Standard and boring |

**Why not a .NET stack?** You know C#/.NET, and ASP.NET Core + SQLite would work. But free hosting for an always-on .NET app is scarce (a VPS is about $5/month plus patching and TLS ops). Workers + D1 gives $0 and no ops. The frontend has to be JS/TS anyway, so one language across the stack keeps this small. If you'd rather stay in C#, the fallback is ASP.NET Core minimal APIs + SQLite on a small VPS or a Raspberry Pi behind Cloudflare Tunnel, with the same spec otherwise.

**Why not Supabase/Firebase?** They'd work, but they add a vendor SDK and auth model to learn, and the scheduled digest still needs a separate scheduler. Workers handles API, DB, cron, and static assets in one place.

**Realtime:** not used. Data is refetched on app open, on `visibilitychange`/focus, after each mutation, and on pull-to-refresh. This matches your "fresh on open/refocus" answer. Mutations apply optimistically and reconcile with the server response.

**Offline:** not supported in v1. With no signal the app shows a clear "offline, changes not saved" state instead of queueing writes.

### Repo layout (proposed)
```
/src/worker      Hono routes, auth, push, cron handler
/src/shared      recurrence logic + types (pure, no I/O)
/src/web         Svelte app, service worker, manifest
/migrations      numbered D1 SQL migrations
/scripts         create-user / enrollment-link CLI
/tests           unit, integration, e2e
wrangler.toml
```

### Data model (sketch)
- `users(id, name, digest_enabled, digest_time, nudge_enabled)`
- `passkeys(id, user_id, credential_id, public_key, counter)`
- `enrollment_tokens(token_hash, user_id, expires_at, used_at)`
- `push_subscriptions(id, user_id, endpoint, keys, created_at)`
- `categories(id, name)`
- `chores(id, title, notes, category_id, assignee_id, schedule_type, interval_n, interval_unit, weekday, due_date, archived)`
- `chore_completions(id, chore_id, user_id, completed_at, due_date_before, due_date_after)`: `before` is the due date that was satisfied (and is what the client sent), and enables undo. `after` lets undo detect that the chore has since changed
- `routine_items(id, period, title, sort_order, archived)`
- `routine_checks(id, item_id, local_date, user_id, checked_at)`: a row exists if checked, and unchecking deletes it
- `tasks(id, title, notes, category_id, assignee_id, due_date, done_at, done_by)`
- `digest_log(user_id, local_date, sent_at)`

Due dates and routine dates are stored as **local calendar dates** (`YYYY-MM-DD`) in the **household timezone** (a single server-side config value), not UTC instants. Completion and check times are stored as UTC timestamps. Using household time, not the phone's, avoids off-by-one days when traveling.

### Backups and recovery
- **Built-in recovery:** D1 Time Travel can restore the database to any point within a retention window. As of writing, the window is **7 days on the Workers Free plan** (30 days on paid). Confirm the current figure in Cloudflare's docs at build time. Anything older than the window, or a deleted database, is not recoverable from Time Travel.
- **Manual backup step (required):** run `pnpm backup`, a script wrapping `wrangler d1 export <db-name> --remote --output backups/home-upkeep-YYYY-MM-DD.sql`.
  - Run it **before every deploy that includes a migration** and **at least monthly** (a recurring chore in the app itself is a good reminder).
  - Store the file somewhere outside the repo and outside Cloudflare (e.g. a personal cloud drive). `backups/` is gitignored. The file contains household data, so don't commit it.
  - **Restore drill:** at least once, in milestone (a), import a backup into a fresh local D1 (`wrangler d1 execute --local --file`) and confirm the app runs against it. A backup that has never been restored is unproven.

---

## 7. Out of scope for v1

- Location-based reminders (infeasible for a PWA on iOS; would need a native app)
- Per-chore time-of-day reminders and snooze
- "Skip this occurrence" action for fixed chores
- Seasonal or specific-date recurrence ("every October"), monthly-on-the-15th, or multiple weekdays per chore
- Auto-rotating assignees, and assignment on routine items
- Routine reminders, streaks, or miss counts
- Offline mode and write queueing
- Live (push-based) UI sync
- Email magic-link login and Google sign-in
- More than two users, multiple households, or invites
- Native apps, and Android-specific polish (it should work, but it's not tested)
- Data import and export UI (DB point-in-time restore plus a manual `wrangler d1 export` is the backup story)
- Photos or attachments, and calendar integration

---

## 8. Milestones

v1 ships in four milestones. **Each one must be deployed, usable on both iPhones, and verified (exit criteria met) before the next one starts.** Verification rows refer to the table in §9.

### (a) Deploy skeleton with passkey login
- **Scope:** Worker + D1 + Svelte PWA shell deployed from CI. Numbered migrations. Hostname and household timezone chosen. `create-user`/enrollment-link script. Passkey enrollment and login, session cookie, auth guard on all API routes, a trivial authenticated "who am I" screen. PWA manifest and service worker (installable). `pnpm backup` script.
- **Usable means:** both of you can install it to the Home Screen and stay logged in.
- **Exit criteria:** auth, deploy/migrations, and PWA-install rows verified, including on both real iPhones. One backup taken and **restored locally** (restore drill, §6).

### (b) Chores and recurrence
- **Scope:** categories, chore CRUD, floating and fixed schedules, Overdue/Today/Upcoming view, complete with stale-due-date rejection, latest-only undo, per-chore history and notes, assignee and category filters, refetch on open/refocus and pull-to-refresh.
- **Usable means:** it replaces your chore list in real use.
- **Exit criteria:** recurrence (floating, fixed, N-week), complete/undo, concurrency (two users), CRUD, grouping, history, and sync rows verified. Use it for real for a few days before starting (c).

### (c) Tasks and routines
- **Scope:** one-off tasks (separate tab, Done section), Morning/Night routines with 4 AM rollover, routine item management, check history, settings screen for routine items.
- **Usable means:** the daily morning/night checklists and the to-do list are in daily use.
- **Exit criteria:** tasks-separation, routine reset/rollover, attribution, and history rows verified.

### (d) Push notifications
- **Scope:** push subscription and the Add-to-Home-Screen/enable-notifications flow, per-user settings (digest on/off, time, nudge toggle), 15-minute cron digest, partner nudge on completion, dead-subscription cleanup, dev-only "send test push" endpoint.
- **Usable means:** you get the daily digest and nudges on locked iPhones.
- **Exit criteria:** digest-logic, nudge, and iOS end-to-end push rows verified on both phones.

Milestone (d) is last on purpose: the app is fully useful by opening it, and push has the most platform risk.

---

## 9. Verification: how each feature is proven to work

Legend: **U** = unit test, **I** = API/DB integration test (Workers + local D1), **E** = Playwright e2e (Chromium with WebAuthn virtual authenticator, mobile viewport), **M** = manual check on real iPhones. Push and Home Screen behavior can't be automated, so those are manual.

| Feature | How verified |
|---|---|
| **Floating recurrence** | **U**: table-driven tests with an injected clock. Early, on-time, and late completion. Day, week, month, and year units. Month-end clamping (Jan 31 + 1mo), leap years, DST boundaries |
| **Fixed-weekday recurrence** | **U**: done early (Sun for Mon), on the day, and late (Wed). Missed for multiple weeks. N-week intervals step from the current due date: N=2 done on time, 2 days late, and 15 days late (skips to the next 2-week step, keeps the rhythm). Confirms `next = first date in due + k×N weeks that is > max(today, due)`. Editing the due date or weekday re-anchors |
| **Complete + Undo** | **I**: completing with the matching `due_date` writes a completion row and updates the due date. Undo restores `due_date_before` and removes the row. A completion with a stale `due_date` returns 409 and writes nothing. Double-submit by the same user: second request is a 409 no-op. **E**: the toast appears and Undo works |
| **Two users, same chore** | **I** (both floating and fixed): A and B both submit a completion for due date D. The first succeeds and the second gets 409 with the current state, and exactly one completion row exists and no second nudge is sent. After B refreshes (new due date D2), B can complete again validly. A completes then B completes (D2): A's undo of the first completion is rejected (not latest) and B's undo succeeds. A completes, then someone edits the due date: undo is rejected as stale. Undo by the other user of the latest completion is allowed. Run the race with truly concurrent requests to confirm the transactional check. **E**: two browser contexts show "Already done by <name>" on the loser |
| **Chore CRUD, categories, assignee** | **I**: validation and persistence. **E**: create, edit, archive, and filter by category and assignee through the UI |
| **Overdue / Today / Upcoming grouping** | **U**: bucketing function against the household-timezone date. **E**: seed chores and confirm section placement |
| **Routines: daily reset** | **U/I**: checks belong to a `local_date` with the 4 AM rollover. A check at 1 AM counts toward the previous day's Night. Next-day checklist starts empty, and history rows persist |
| **Routines: check and uncheck, attribution** | **I**: a row is written and deleted. The correct user is recorded. **E**: toggle and reload |
| **Tasks are separate from chores** | **I**: separate tables and endpoints. **E**: a task never appears on the Chores screen, and completing it moves it to Done |
| **Completion history log** | **I**: each completion type writes the expected record. **E**: the chore detail shows "last done" with the right person and date |
| **Auth: allowlist and passkeys** | **I**: no data endpoint returns without a session. Enrollment tokens are single-use and expire. A token can't be reused or cross accounts. **E**: enroll with a virtual authenticator, then log out and in. **M**: enroll and log in with iCloud Keychain on both iPhones |
| **Sync between two users** | **E**: two browser contexts. User A completes a chore, and User B sees it after refocus or refresh. **M**: verify on both phones |
| **Digest notification logic** | **U/I**: the cron handler with a mocked clock and a mocked push sender. Sent at the user's time only. Not sent when the count is 0. Never sent twice in one day. Correct counts for assigned and unassigned chores. Expired subscriptions are removed |
| **Partner nudge** | **I**: the completer's action pushes to the other user only, honors the toggle, and doesn't push to the actor |
| **Web push on iOS (end to end)** | **M**: add to Home Screen, enable notifications, trigger a digest via a dev-only "send test push" endpoint, and confirm delivery on a locked phone. Also confirm that the nudge arrives on the other phone |
| **PWA install and mobile UX** | **M**: Add to Home Screen, standalone launch, safe-area insets, one-handed reach, dark mode. Lighthouse PWA/perf check as a smoke test |
| **Offline behavior** | **E**: with the network blocked, the app shows the offline state and does not pretend to save |
| **Backup and restore** | **M**: `pnpm backup` produces a non-empty SQL export. Importing it into a fresh local D1 and running the app against it shows the expected chores and history. Done once in milestone (a), and repeated after any schema-changing milestone |
| **Deploy and migrations** | **I**: migrations apply cleanly to an empty DB in CI. **M**: after a deploy, run a post-deploy smoke checklist (login, complete a chore, receive a test push) |

**Definition of done per milestone:** the milestone's exit criteria in §8 are met, all U/I/E tests pass in CI, and its manual iPhone checks pass on both devices.

**Definition of done for v1:** all four milestones are done, including the full manual iPhone checklist (install, passkey login, sync across both phones, digest push, nudge push), and a restorable backup exists.

---

## 10. Possible later work (not committed)

Per-chore reminder times and snooze, skip-occurrence, seasonal and monthly recurrence, email magic-link login (needs a domain), routine streaks, shared "household notes", and a data export button.

---

## 11. Assumptions and open items

- **Household timezone** is a single value in config. You'll need to set it at deploy time.
- **Hostname** should be decided before enrolling passkeys (see §5).
- The Cloudflare free-tier limits (Workers requests, D1 reads and writes, cron triggers) should be re-checked at build time. They are far above what two people generate, but the numbers change.
- App name is "Home Upkeep" unless you want a different one.
