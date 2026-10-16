# Push Notifications v1 — Cloudflare Worker sender, all in-bell kinds

Status: draft, 2026-10-16. Decisions locked: scope = every in-bell kind pushes; sender = Cloudflare Worker (no Blaze); server key only in Worker secrets.

## 1. Outcome & scope

Every `notify()` inbox write also attempts a push. Kinds that push:
`review | reply | listing | promotion | system | report | reservation`.

Bell badge/list unchanged — push is additive. Android only — repo has no `ios/` folder. No richer media, no FCM topics, no scheduled/reminder pushes, no promo-specific tuning beyond a harder rate cap (section 5).

Out of scope (explicitly):
- iOS/APNs (no ios target; no Capacitor push on iOS in this repo).
- Rich media / image payloads, action buttons, notification channels beyond default.
- FCM topics/subscriptions, scheduled or reminder pushes, digest/summary push.
- Saved-place/background push beyond notify call sites.
- Changes to `notifications` Firestore rules spam hardening.
- Replacing Cloud Function (none in repo; Blaze not enabled).

## 2. Device plumbing

- Install `@capacitor/push-notifications`, then `npx cap sync`.
- Manifest: add `<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />`; `VIBRATE` explicitly skipped (optional, not worth). (`android/app/src/main/AndroidManifest.xml:38-43`.)
- `google-services.json` downloaded BY THE HUMAN from Firebase console into `android/app/google-services.json`. Never committed (gitignored). Gradle plugin line already wired (`android/app/build.gradle:47-54`). CI note: file must be injected before build; builds without it succeed with push disabled.
- Token lifecycle: on registration, POST token to `users/{uid}/devices/{tokenId}`:
  `{ token, platform: 'android', createdAt, updatedAt }`.
  - Register on login and on FCM token refresh.
  - Delete doc on logout.
  - Delete doc on FCM `NotRegistered` error (Worker pruning, section 4).
  - Token id = FCM registration token (or its hash); last-write-wins by `updatedAt` on refresh race.
- Permission-denied path: bell/inbox only, no error spam, no retry-loop logging (one `console.warn`).

## 3. Firestore rules

New block, inserted inside `match /users/{uid}` alongside `notifications` (`firestore.rules:256-275`), for devices:

```
match /devices/{tokenId} {
  allow get: if isOwner(uid);
  allow list: if false;        // never enumerable by any client
  allow delete: if isOwner(uid);
  allow create, update: if isOwner(uid) && isEnabled()
    && request.resource.data.keys().hasOnly(['token','platform','createdAt','updatedAt'])
    && request.resource.data.token is string
    && request.resource.data.token.size() <= 256
    && request.resource.data.platform == 'android'
    && request.resource.data.createdAt is timestamp
    && request.resource.data.updatedAt is timestamp;
}
```

No cross-user read/list. Other users' (and admins') device docs unreachable. `notifications` create unchanged.

## 4. Worker (`workers/push/`)

Endpoint: `POST /push` with body `{ to, kind, title, body, link }`, header `Authorization: Bearer <Firebase ID token>`.

- Verify ID token via Google JWKS (`iss`/`aud` = `go2m-71c83`, `exp`, `sub`); the JWKS set is refetched after an hour.
- Inbox binding: before sending, verify a matching UNREAD inbox doc exists for `to` (Firestore REST `runQuery` on `users/{uid}/notifications`, `read == false` + matching `kind` and `link` + `createdAt` within the last 15 min). No match → `400`, no FCM send and no quota spent. Check runs after payload validation, before the rate caps. The `createdAt` range needs the composite index in `firestore.indexes.json`.
- `kind` must be in the 6-kind allowlist else `400` (`review`, `reply`, `listing`, `promotion`, `reservation`, `system` — `report` was dropped; nothing ever created one and the rules already rejected it).
- `to` = recipient uid (string matching `^[A-Za-z0-9_-]{1,128}$`), `title` ≤ 120, `body` ≤ 400, `link` ≤ 200.
- Rate cap: 20/hr per recipient via Workers KV (`kv.put` counter with TTL 3600s; read-before-increment; returns `429` when exceeded). Per-kind cap on `promotion` = 5/hr within the same bucket (query param via separate counter `push:{uid}:promotion`). Caller cap = 200/hr across recipients (`push:from:{sub}`), read first so a caller cannot aim its budget at someone else's inbox.
- Load recipient tokens: Firestore REST via service-account (datastore user role) from `users/{uid}/devices`. A full 300-doc page means more exist → refuse (`too_many_devices`, `500`) rather than fan out to a partial list.
- Send per token: FCM HTTP v1 (`projects/go2m-71c83/messages:send`).
- Prune dead tokens: on `UNREGISTERED`/`NOT_FOUND` result → delete device doc via Firestore REST.
- Responses: `200 {sent, pruned}`, `400` bad kind/payload, `401` bad/missing token, `429` rate limited.
- Logging: log `e.code` / status only; never tokens or bodies. Never log recipient payload.
- Secrets (Worker env): `FCM_SERVICE_ACCOUNT_JSON`, `FCM_PROJECT_ID`. Nothing in repo. Wrangler config references by `{{secret}}` / `.dev.vars` (gitignored). Cloudflare account + API token are human-owned (section 8).
- Auth check: token `aud` must equal project id; reject mismatched project.

## 5. App wiring

- `NotificationService.notify()` (`src/app/services/notification.service.ts:52`) keeps its signature `(recipientId, kind, title, body, link='')`.
- After the Firestore inbox write succeeds, fire-and-forget `fetch(WORKER_URL + '/push', {method:'POST', headers:{Authorization:'Bearer ' + idToken}, body: {to: recipientId, kind, title, body, link}})`.
- Failure (network, 4xx, 5xx) never fails the inbox write and surfaces no UI error — wrapped in try/catch + `.catch()`; do not `await` in the main action path.
- Worker URL from `environment` (add `pushWorkerUrl` to both `environment.ts` and `environment.prod.ts`).
- ID token from `AuthService` currentUser → `getIdToken()` (refreshed).
- All call sites (reservations, reviews/replies, admin, listing approvals, report triage) inherit automatically because they all call `notify()`.
- Promo pushes use the same path; hardest cap = 5/hr (enforced Worker side, section 4).

## 6. Validation & errors

- Bell works without push: offline, denied permission, missing `google-services.json` in dev → graceful, bell still shows items.
- Token-refresh race → last-write-wins by `updatedAt` (client stamps; rules allow).
- Logout wipes token doc (`deleteDoc`).
- Uninstall pruning via FCM `NotRegistered`.
- Missing env (`pushWorkerUrl`) in dev → skip push silently.
- Inbox-write order is load-bearing: `notify()` writes the inbox doc first, then fires the push POST. The Worker matches against that committed doc, so a push never arrives ahead of its bell entry; a reversed order would show up as a Worker `400`, which is swallowed like any other push failure.
- Permission prompt (Android 13+): runtime request on first notify-eligible screen or login; denied → never prompt again this session, store bell-only flag.
- Out-of-bell (no person logged in / no recipient) → `notify()` early returns unchanged.

## 7. Testing

- Unit: kind filter (7-allowlist), rate cap bucket, token verify (fixture JWKS/public key, no live Google), pruning map logic.
- Rules: manual Rules Playground verify for devices block (owner create/delete, cross-user denied, list denied, bad keys/token size).
- Staging: Worker + real device (human-run).
- Production: dry-run to own device first; monitor 429 counts; cap defaults.

## 8. Rollout slices

1. Slice 1 — device plumbing + token storage (no pushes wired): install dep, manifest, google-services gradle (already gradle line), login/logout token lifecycle, Firestore rules devices block.
2. Slice 2 — Worker + secrets + staging test: create `workers/push/`, deploy, inject secrets, hit from curl, dry-run to own device.
3. Slice 3 — wire `notify()` + permission copy: fire-and-forget POST, permission prompt UX, prod env URL.

Manual human steps:
- Download `google-services.json` → `android/app/` (never commit; update `.gitignore` from commented `# google-services.json` to active rule; CI must inject).
- Cloudflare account + API token (account-level, for deploy).
- FCM service-account key (Firebase console → Project settings → Service accounts → Generate new private key) → Worker secret `FCM_SERVICE_ACCOUNT_JSON`.
- Play permission disclosure copy for `POST_NOTIFICATIONS` (Play console).
- `npx cap sync` after dep install.

## 9. References

- `src/app/services/notification.service.ts` `notify()` shape (lines 52-67).
- `src/app/models/notification.model.ts` `NotificationKind` union (7 kinds, line 6).
- `firestore.rules:256-275` notifications block; users block `:129-161`.
- `capacitor.config.ts` (no plugins block beyond splash; push added via sync).
- `android/app/src/main/AndroidManifest.xml:38-43` permissions.
- `android/app/build.gradle:47-54` google-services conditional apply.
- `android/.gitignore:64-65` google-services (currently commented).
- `.firebaserc` project `go2m-71c83`.
- Environment files `src/environments/environment.ts` + `environment.prod.ts`.
- `src/app/services/auth.service.ts` (logout + getIdToken).
- Existing spec analogue: `docs/superpowers/specs/2026-10-15-reservations-design.md`.
