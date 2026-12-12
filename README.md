# Go2M

Go2M is a cross-platform (mobile-first) restaurant discovery app: customers browse nearby restaurants, chat with owners, leave reviews, and request table reservations; restaurant owners manage listings, menus, and promotions.

**Stack:** Angular 22 + Ionic 9 (Capacitor 8 for Android), Firebase (Auth, Firestore, FCM), a Cloudflare Worker for push delivery and service-account writes, and Supabase Storage for photos.

## Local setup

The repo is developed on Node 25 with Angular CLI 22 (`@angular/build`). Use a current Node version; older LTS lines may fail the build.

```bash
npm ci
npm start       # ng serve — dev server
npm run build   # ng build — production output in www/ (Capacitor webDir)
npm test        # ng test (watch mode); for CI: npx ng test --watch=false
npm run lint    # ng lint (angular-eslint)
```

`ng test` runs vitest via the `@angular/build:unit-test` builder (see `angular.json`).

## Firebase

- Project id: `go2m-71c83`.
- `src/environments/environment.ts` (replaced by `environment.prod.ts` at build time via `fileReplacements`) holds the Firebase web config. The web API key is **not** committed: both files ship an empty `apiKey` and the real key is injected by your build/deployment config (see below).
- `android/app/google-services.json` is required for Android builds. It is gitignored (`android/.gitignore`), so a fresh clone must be given the file before `npx cap sync android` / Gradle builds work.

### Firebase API key (security)

The old Google/Firebase web API key was committed to this repo by mistake and has been removed from `src/environments/environment.ts` and `environment.prod.ts`. Before deploying:

1. **Rotate/restrict the old key** in the Google Cloud console (APIs & Services → Credentials): restrict it to the Firebase/Identity Toolkit APIs and your app's HTTP referrers, or delete it and create a replacement.
2. **Insert the new key** into the `firebase.apiKey` field in both environment files, or inject it from your deployment/secret config. Never commit the key. `.env*` is gitignored if you use env vars.

### Google sign-in

1. Firebase console → Authentication → Sign-in method → enable Google.
2. Android needs its own Android OAuth client for package `com.go2m.app`: run `android\gradlew.bat signingReport` (Windows) or `./gradlew signingReport`, add the debug SHA-1 it prints to the Firebase project settings, then re-download `android/app/google-services.json` so it contains the Android client. Without this, native sign-in fails with a configuration error.
3. Native setup lives in `capacitor.config.ts` (`plugins.FirebaseAuthentication.providers: ['google.com']`) and `android/variables.gradle` (`rgcfaIncludeGoogle = true`, `androidxCredentialsVersion = '1.3.0'`); run `npx cap sync android` after changing them.
4. The browser signs in via the Firebase popup; Android signs in with the native plugin and exchanges the ID token for a JS SDK session so Firestore rules apply. Logout clears both sessions. An existing password account with the same email is not auto-linked — the app shows an error instead.

## Firestore deploy order (mandatory)

Deploy in this sequence:

```bash
firebase deploy --only firestore:rules,firestore:indexes
# then deploy the Worker (see below)
# then build the app
```

Why this order:

1. **Rules/indexes before the Worker** — new notification writes (kind `reservation` now requires a `reservationId`) only pass `firestore.rules` once the updated rules are deployed; the notification index in `firestore.indexes.json` must exist for the app's queries.
2. **Worker before the app build** — the app calls the Worker's `/recount-rating` route; rating aggregates only update once the Worker is deployed.

Note: a freshly created index reports `FAILED_PRECONDITION: The query requires a COLLECTION_GROUP_ASC index ... not ready yet` until its build finishes; `/promote` returns 500 `upstream` during that window. Deploy `firestore:indexes` first (see sequence above) and wait for the build.

## Cloudflare Worker: `workers/push`

Worker `go2m-push` (see `workers/push/wrangler.toml`). All routes require a verified Firebase ID token (Google JWKS) and CORS-allowlisted origins.

| Route | Purpose |
|---|---|
| `POST /push` | Sends one push per device via FCM (Android/GMS), loads recipient device docs from Firestore REST, prunes dead tokens. |
| `POST /identity` | Resolves the real name/photo behind the restaurant's own conversation ids, on the owner's behalf, using the service account. |
| `POST /reservation-ack` | Writes the restaurant's one thank-you message into the reservation thread with the service account (client rules cannot do it). Best-effort: skips are `200 { sent: false }`. |
| `POST /recount-rating` | Recomputes a restaurant's `rating`/`ratingCount` from the reviews — clients may not write the aggregate. |
| `POST /promote` | Fans the owner's promotion to the first 20 customers who favourited the listing and pushes one device per fan. Owner-only. |

### `POST /promote`

Owner-only: the caller must be the listing id (the listing id IS the owner uid, so nobody promotes another restaurant). Body `{ restaurantId, title, body }` with ≤120 and ≤400 chars; the Worker sets `link` to `/tabs/place/{restaurantId}` itself. It writes a `kind:'promotion'` inbox notification to the first 20 favouriters (via a collection-group query with the service account — clients cannot enumerate favouriters), then pushes to one device per fan. Rate limit: 2 blasts per restaurant per hour. Response `{ recipients, sent, pruned, truncated }`.

Triggered by the app when an owner creates a promotion (`restaurant.service.ts` `announcePromotion`). Requires the `favorites.placeId` COLLECTION_GROUP index in `firestore.indexes.json`.

Deploy and test, from `workers/push/`:

```bash
npx wrangler deploy
npx vitest run
```

Smoke test that proves the service account works:

- Unauthenticated, each route returns 401 (`-H "Authorization: "` omitted) — this only proves auth.
- Authenticated, `POST /recount-rating` must return `200 {"rating":…,"count":…}`. A 500 `upstream` means the service-account secret or an index is broken.

Typecheck:

```bash
npx tsc --ignoreConfig --noEmit --target es2022 --module esnext --moduleResolution bundler --strict --skipLibCheck --lib es2022,dom src/index.ts src/index.test.ts
```

Required secrets (set with `npx wrangler secret put`, never in the repo; also in gitignored `.dev.vars` for local `wrangler dev`):

- `FCM_PROJECT_ID` (required) — Firebase project id, also the ID-token `aud`
- `FCM_SERVICE_ACCOUNT_JSON` (required) — Firebase service-account key JSON, piped raw from the key file — never a re-typed or escaped copy:

  ```bash
  # PowerShell
  Get-Content key.json -Raw | npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON
  # bash
  cat key.json | npx wrangler secret put FCM_SERVICE_ACCOUNT_JSON
  ```

  A malformed secret makes every route that uses Firestore/FCM return 500 `upstream`.

KV binding: `PUSH_KV` (hourly push counters per user), declared in `wrangler.toml`.

## Supabase Storage

Photos are hosted on Supabase (`go2m-photos` bucket) because Firebase Storage requires the Blaze plan. The Supabase publishable key in `environment.ts` is public by design. Writes are authorized by the Firebase ID token forwarded with each request; policies live in `supabase-storage-policies.sql` (repo root). Client code: `src/app/services/supabase-storage.service.ts`.

## Android

Build the web assets, sync, then open the native project:

```bash
npm run build
npx cap sync android
```

Open `android/` in Android Studio (Capacitor app id `com.go2m.app`; webDir `www`).

The Android project is committed. A machine still needs its own `android/app/google-services.json` (gitignored) before it can build an APK.

## Tests

Two separate pipelines:

- Angular app specs: `src/**/*.spec.ts` via `ng test` (vitest, `src/test-setup.ts`).
- Worker suite: `workers/push/src/index.test.ts` via `npx vitest run` from `workers/push/`, with its own `vitest.config.ts`.

## Deploy status

Rules, indexes and the Worker are live for `go2m-71c83`; the Worker is at
`https://go2m-push.fermanotifier2026.workers.dev`. The 50 seeded owner accounts
have unique passwords kept in the gitignored `scripts/seed-restaurants.credentials.json`
(copy them into a password manager; the console can reset any of them).

## Pre-launch checklist

- [x] Firestore rules + indexes deployed.
- [x] Worker deployed; routes return 401 without a token, and authenticated `POST /recount-rating` returns `200 {"rating":…,"count":…}`.
- [x] Promotion notifications wired and proven live (owner announce → recipient inbox readable through rules; non-owner gets 403).
- [x] 50 seeded restaurant accounts rotated to unique passwords.
- [x] All source files committed; a fresh clone builds.
- [ ] Notifications of kind `reservation` now require a `reservationId` — installs older than this release will not produce them. Rebuild and release the app so installs update.
