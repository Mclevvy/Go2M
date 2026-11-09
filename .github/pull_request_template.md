## Summary

<!-- What changed, and why. Link the design spec if this is a non-trivial feature. -->

## Test plan

- [ ] `npm run lint`
- [ ] `npm test -- --watch=false`
- [ ] `npm run build`
- [ ] Worker (only if `workers/push` changed): `cd workers/push && npx vitest run`
- [ ] Worker typecheck (only if `workers/push` changed)

## Security checklist

- [ ] No secrets committed: `google-services.json`, `.dev.vars`, service-account JSON, seed credentials, `.env*`
- [ ] `firestore.rules` changes do not widen access without a documented threat model
- [ ] Rules/indexes will be deployed before dependent Worker or app changes

## Screenshots

<!-- Required for UI changes. Before/after on a phone-width viewport. -->
