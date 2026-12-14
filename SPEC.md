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
- Completion does not move the schedule.
- Done early: the next due date is the following occurrence after the one just satisfied. Example: due Mon, done Sun, next due is the Mon after.
- Done late: the chore shows overdue until completed, then jumps to the next scheduled weekday after today.
- Rule: `next = first scheduled date strictly after max(today, current due date)`.

On creation, the first due date defaults to `today + interval` (floating) or the next matching weekday (fixed). It is editable.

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

1. **Today / Chores** (default). Sections: Overdue, Due today, Upcoming (sorted by date). One-tap complete. A toast offers **Undo**, which restores the previous due date and removes the completion log entry. Filter by category and by assignee ("mine" / "all").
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

**Deliberate deviation from "magic link":** magic links need transactional email. Free email APIs only deliver to arbitrary addresses once you verify a domain you own, which costs roughly $10/year plus DNS setup. Passkey enrollment links give the same "no password, only my two people" property with zero extra services. If you'd rather have email magic links, it's an add-on (§9).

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
- `chore_completions(id, chore_id, user_id, completed_at, due_date_before, due_date_after)`: the `before` value enables undo
- `routine_items(id, period, title, sort_order, archived)`
- `routine_checks(id, item_id, local_date, user_id, checked_at)`: a row exists if checked, and unchecking deletes it
- `tasks(id, title, notes, category_id, assignee_id, due_date, done_at, done_by)`
- `digest_log(user_id, local_date, sent_at)`

Due dates and routine dates are stored as **local calendar dates** (`YYYY-MM-DD`) in the **household timezone** (a single server-side config value), not UTC instants. Completion and check times are stored as UTC timestamps. Using household time, not the phone's, avoids off-by-one days when traveling.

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

## 8. Verification: how each feature is proven to work

Legend: **U** = unit test, **I** = API/DB integration test (Workers + local D1), **E** = Playwright e2e (Chromium with WebAuthn virtual authenticator, mobile viewport), **M** = manual check on real iPhones. Push and Home Screen behavior can't be automated, so those are manual.

| Feature | How verified |
|---|---|
| **Floating recurrence** | **U**: table-driven tests with an injected clock. Early, on-time, and late completion. Day, week, month, and year units. Month-end clamping (Jan 31 + 1mo), leap years, DST boundaries |
| **Fixed-weekday recurrence** | **U**: done early (Sun for Mon), on the day, and late (Wed). Missed for multiple weeks. N-week intervals. Confirms `next = first scheduled date > max(today, due)` |
| **Complete + Undo** | **I**: completing writes a completion row and updates the due date. Undo restores `due_date_before` and removes the row. Double-tap or idempotency is safe. **E**: the toast appears and Undo works |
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
| **Deploy and migrations** | **I**: migrations apply cleanly to an empty DB in CI. **M**: after a deploy, run a post-deploy smoke checklist (login, complete a chore, receive a test push) |

**Definition of done for v1:** all U/I/E tests pass in CI, and the manual iPhone checklist (install, passkey login, sync across both phones, digest push, nudge push) passes on both devices.

---

## 9. Possible later work (not committed)

Per-chore reminder times and snooze, skip-occurrence, seasonal and monthly recurrence, email magic-link login (needs a domain), routine streaks, shared "household notes", and a data export button.

---

## 10. Assumptions and open items

- **Household timezone** is a single value in config. You'll need to set it at deploy time.
- **Hostname** should be decided before enrolling passkeys (see §5).
- The Cloudflare free-tier limits (Workers requests, D1 reads and writes, cron triggers) should be re-checked at build time. They are far above what two people generate, but the numbers change.
- App name is "Home Upkeep" unless you want a different one.
