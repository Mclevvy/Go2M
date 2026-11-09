# AGENTS.md

Guidance for AI coding agents working in this repository. Human contribution rules live in `CONTRIBUTING.md`; read it first.

## Toolchain

- Node 24 LTS (24.15+), per `.nvmrc` and `package.json#engines`. Node 20 is unsupported.
- Install with `npm ci`; the committed lockfile is authoritative.
- Angular 22 standalone components, Ionic 9, strict TypeScript (`strictTemplates`, `noPropertyAccessFromIndexSignature`), vitest.

## Commands

| Task | Command |
|---|---|
| Dev server | `npm start` |
| Lint | `npm run lint` |
| Unit tests | `npm test -- --watch=false` |
| Production build | `npm run build` (outputs `www/`) |
| Worker tests | `cd workers/push && npx vitest run` |
| Worker typecheck | `cd workers/push && npx tsc --ignoreConfig --noEmit --target es2022 --module esnext --moduleResolution bundler --strict --skipLibCheck --lib es2022,dom src/index.ts src/index.test.ts` |

All checks must pass before you report a task complete. If one fails for an environmental reason, name the check and the reason; do not skip it silently.

## Map

- `src/app/pages/` routed pages; `src/app/services/` domain logic; `src/app/models/` types and mappers; `src/app/guards/` role gates.
- `firestore.rules` is the security boundary. Never weaken it to satisfy a client.
- `workers/push/src/index.ts` is a Cloudflare Worker with a service account; every route verifies a Firebase ID token.
- `docs/superpowers/specs/` holds design intent. Read the relevant spec before changing a feature.

## Non-negotiables

1. Never commit secrets: `google-services.json`, `.dev.vars`, service-account JSON, seed credentials, `.env*`.
2. Never add service-account credentials or admin-only writes to the client.
3. Preserve `isolate: true` in `angular.json`; `admin.service.spec.ts` depends on per-file module isolation.
4. Keep changes consistent with existing patterns. No drive-by refactors.
5. Update or add a design spec for non-trivial behavior changes.
6. Deploy order is rules/indexes → Worker → app.

## Known gaps

Documented and accepted; do not fix incidentally:

- Client-trusted statistics counters (`±1`).
- Client-written review revision history.
- Orphaned Supabase photos when a review's photos are edited.
