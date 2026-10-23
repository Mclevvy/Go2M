# Spec: Seed 50 restaurants within 10 km

## Objective
Create 50 distinct restaurant listings around the app's default center so Discover/Nearby has realistic density. Each restaurant gets: (1) a Firebase Auth owner account with a unique random email, role `restaurant`; (2) a `restaurants/{uid}` listing within 10 km of center with logo + cover background; (3) at least one menu item (`restaurants/{uid}/menu`) whose name + photo come from `D:\ufs-recipes-photos` (+ manifest title). Logos come from `D:\culinary-logos`, backgrounds from `D:\restaurant-covers`. Photos upload to Supabase (`go2m-photos` bucket); Firestore stores only public URLs, never bytes.

## Tech Stack
Ionic 9 + Angular 22 + Capacitor 8. Firebase Auth + Firestore (project `go2m-71c83`), geohash via `geofire-common`. Photos on Supabase Storage (bucket `go2m-photos`, public URLs). Seed runner: one Node script (plain JS, `node --env-file-if-exists=.env`), reusing `geohashForLocation` logic and `MENU_CATEGORIES`/`CRAVINGS` values. No app code changes.

## Commands
- Seed (dry run): `node scripts/seed-restaurants.mjs --dry-run --count 50`
- Seed (live): `node scripts/seed-restaurants.mjs --count 50`
- Verify: `node scripts/seed-restaurants.mjs --verify`
- Build: `node ./node_modules/@angular/cli/bin/ng.js build --configuration development` (npx.ps1 is blocked by execution policy)
- Test: `node ./node_modules/vitest/vitest.mjs run` (no new app tests; seed script self-checks counts + radius)

## Project Structure
- `scripts/seed-restaurants.mjs` → the only new file (seed runner, deterministic with `--seed N`)
- `scripts/seed-restaurants.credentials.json` → GITIGNORED output (email/password/uid per owner). Never commit.
- `SPEC-seed-50-restaurants.md` → this spec
- Reads (never moves): `D:\ufs-recipes-photos\` (+ `manifest.json` for dish titles), `D:\culinary-logos\` (52 files, use first 50 sorted), `D:\restaurant-covers\` (52 files, use first 50 sorted)
- Writes: Firebase Auth users, `users/{uid}`, `restaurants/{uid}`, `restaurants/{uid}/menu/{autoId}`, Supabase objects under `restaurants/{uid}/...`

## Code Style
Small Node ESM script, stdlib only + `firebase-admin` (iff service key available; otherwise documented fallback). Deterministic PRNG (mulberry32, `--seed 42` default) so reruns pick the same dish/logo/cover mapping. Example shape:
```js
// one restaurant, one dish — no abstractions, no frameworks
const owner = await createOwner(`resto-${i+1}-${rand}@go2m.seed`, password);
const { lat, lng } = pointWithin(center, 10_000, rng);
await setDoc(`restaurants/${owner.uid}`, { name, lat, lng, geohash, logo, coverPhoto, status: 'approved', ... });
await addDoc(`restaurants/${owner.uid}/menu`, { name: dish.title, photo: dishUrl, price, category, available: true });
```

## Testing Strategy
No Vitest additions (seed tooling, not app logic). Script verifies itself: `--dry-run` prints the 50-row mapping table without writes; live run asserts 50 users + 50 listings + 50 menu items, every listing ≤ 10 km from center, every stored photo URL resolves (HTTP HEAD 200), then writes the credentials file. Human spot-checks Discover shows seeded pins near Calapan City.

## Boundaries
- Always: dry-run first; deterministic mapping; record every credential to the gitignored JSON; public photo URLs only in Firestore; keep existing productions docs (additive, skip-or-reuse on collision, never wipe).
- Ask first: creating 50 real Auth users + Firestore docs in the live `go2m-71c83` project; uploading ~150 images to the live Supabase bucket; adding the `firebase-admin` dependency; setting listing `status` to `approved` directly (client flow would be `pending` + admin triage).
- Never: commit passwords, service-account keys, Supabase secret keys, or the credentials JSON; move/copy the source photo folders; change app code, rules, or policies.

## Success Criteria
- [ ] 50 Auth users exist, each with `users/{uid}` role `restaurant`
- [ ] 50 `restaurants/{uid}` docs, all within 10,000 m of (13.3117, 121.4478), each with distinct name, logo URL, coverPhoto URL
- [ ] 50 menu items (≥1 per restaurant), name = UFS manifest title, photo = matching UFS file uploaded to Supabase
- [ ] 50 logos from `D:\culinary-logos`, 50 covers from `D:\restaurant-covers`, no repeats
- [ ] Credentials JSON written, gitignored; no secrets in git
- [ ] Discover `getNearby(center, 10000)` returns the seeded set

## Open Questions
1. Center = Calapan City (13.3117, 121.4478, the app fallback)? If not, give lat/lng.
2. Email domain + password: ok with `resto-NN-<random>@go2m.seed` and one shared strong password (stored in credentials JSON)?
3. Names/prices: derive restaurant names from dish titles (e.g. "Kare-Kare House") with ₱80–₱450 prices, or do you have a name list?
4. Approve immediately (`status: approved`, visible at once) or seed as `pending` for admin triage?
5. Do you have a Firebase service-account key + Supabase service_role key available for the script (Admin path), or must it run as 50 client-side registrations?

## Decisions (approved 2026-10-12)
- Center: **13.157483, 121.186686** (custom pin, not the Calapan fallback).
- Emails: `resto-NN-<random>@go2m.seed` + one shared strong password, saved to gitignored credentials JSON.
- Names: transcribed from the logo artwork itself (logos carry real brand text, e.g. "Gourmet Atelier").
- Visibility: seed as `approved` (visible immediately).
- Write path: Admin SDKs — user provides Firebase service-account key + Supabase `service_role` key.
