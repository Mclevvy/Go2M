# Contributing to Go2M

## Before you start

- **Node 24 LTS (24.15+)** is the supported toolchain. `nvm use` or `fnm use` picks up `.nvmrc`. Angular 22 also accepts Node 22.22.3+ and 26+, but CI runs 24; Node 20 is unsupported.
- Install with `npm ci`. The committed `package-lock.json` is authoritative — if npm rewrites it, review the diff before committing.
- Android builds additionally need JDK 17+, Android Studio, and `android/app/google-services.json` (gitignored). See `README.md` for the full setup.

```bash
npm ci
npm start
```

## Branches and commits

Branch from `master` with a short, scoped name:

- `feat/<topic>`
- `fix/<topic>`
- `chore/<topic>`
- `docs/<topic>`

Commits follow Conventional Commits, matching the existing history:

```
feat(reservations): add owner approval
fix(admin): guard the review delete path
chore(deps): bump @angular/core
```

Keep commits focused. Do not mix formatting-only churn with behavior changes.

## Checks before opening a PR

Run these from the repo root:

```bash
npm run lint
npm test -- --watch=false
npm run build
```

If you changed `workers/push`, also run from `workers/push/`:

```bash
npx vitest run
npx tsc --ignoreConfig --noEmit --target es2022 --module esnext --moduleResolution bundler --strict --skipLibCheck --lib es2022,dom src/index.ts src/index.test.ts
```

CI runs the same commands on Node 24. All of them must pass.

Specs run with `isolate: true` (`angular.json`). `admin.service.spec.ts` relies on `vi.mock('firebase/firestore')`, which only works when each spec file gets a fresh module graph. Do not disable isolation to make the suite faster.

## Pull requests

- Open against `master` and complete the PR template.
- CI must be green; `@Mclevvy` is the required reviewer (`CODEOWNERS`).
- Squash-merge unless the individual commits are meaningful on their own.
- Delete the branch after merge.
- Link the relevant design spec from `docs/superpowers/specs/` for non-trivial changes.

## Repository layout

| Path | Contents |
|---|---|
| `src/app/pages/` | Routed pages (auth, home, dashboard, reservations, admin, ...) |
| `src/app/services/` | Firestore and domain services; most business logic lives here |
| `src/app/models/` | Types, mappers, and pure helpers |
| `src/app/guards/` | Auth and role route guards |
| `src/app/tabs/` | Shell for the signed-in experience |
| `firestore.rules` | **The client security boundary** — review every change |
| `firestore.indexes.json` | Composite and collection-group indexes |
| `supabase-storage-policies.sql` | Storage policies for the `go2m-photos` bucket |
| `workers/push/` | Cloudflare Worker: push, identity, reservation ack, rating recount, promotions |
| `docs/superpowers/specs/` | Feature design documents |

## Security rules

- **Never commit** `google-services.json`, `.dev.vars`, `FCM_SERVICE_ACCOUNT_JSON`, service-account keys, seed credentials (`scripts/seed-restaurants.credentials.json`), or `.env*` files.
- Public values in `src/environments/*` (Firebase web config, Supabase publishable key) are intentional. Secrecy is not the boundary; `firestore.rules` and the Supabase policies are.
- Do not widen a Firestore rule just to make a client call succeed. Write down the threat model in the PR.
- The Worker is the only component allowed to use a service account. Never move service-account credentials or admin-only writes into the client.
- Do not log tokens, message bodies, or recipient identifiers from the Worker.

## Deploy order

Firestore rules/indexes → Worker → app build. Notification writes and new indexes fail until the rules are live, and rating aggregates only move once the Worker is deployed. Commands are in `README.md`.

## Reporting bugs and vulnerabilities

Use the issue templates for normal bugs and feature requests. Do not file a public issue for a security vulnerability — contact `@Mclevvy` privately.
