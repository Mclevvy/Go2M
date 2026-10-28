# Go2M: A Location-Based Restaurant Discovery and Management Mobile Application

*A Final Project*

Presented to the Faculty of the College of Computer Studies

**MINDORO STATE UNIVERSITY - MAIN CAMPUS**
Alcate, Victoria, Oriental Mindoro

In Partial Fulfillment
Of the Requirements for the Course
&lt;Course Code and Title&gt;

| Submitted by: |
|---|
| &lt;Name of Student 1&gt; |
| &lt;Name of Student 2&gt; |
| &lt;Name of Student 3&gt; |
| &lt;Name of Student 4&gt; |

**2026**

---

# CHAPTER 1 INTRODUCTION

## BACKGROUND OF THE STUDY

Dining decisions are commonly made with little local information at hand: a customer knows where they are, but not which nearby eating places are open at that hour, what those places serve, or how other customers rated them. Go2M addresses this by combining a restaurant catalogue with location-aware discovery. Each restaurant has a listing document carrying its name, address, coordinates, weekly opening hours, price level, craving tags, contact details, imagery, and menu; the catalogue is readable before login, so browsing requires no account.

Go2M is a cross-platform, mobile-first application built with Angular 22 and Ionic 9, packaged for Android through Capacitor 8. Data is stored in Firebase Firestore (project `go2m-71c83`) and secured by Firestore security rules and composite indexes. Push delivery and privileged writes run on a Cloudflare Worker (`go2m-push`) that verifies Firebase ID tokens and acts with a service account, and photos are hosted on Supabase Storage (`go2m-photos` bucket). Three roles — customer, restaurant owner, and administrator — are distinguished by role-based access rules. The prototype catalogue was seeded with 50 owner accounts for testing, and listing rating aggregates (`rating`, `ratingCount`) are recomputed only by the Worker's `/recount-rating` route, so no client can alter a listing's score.

## OBJECTIVES OF THE STUDY

Generally, the aim of the study is to develop **Go2M**, a location-based mobile application that lets customers discover nearby restaurants, reserve tables, message owners, and leave moderated reviews, while giving restaurant owners listing-management tools and administrators a web-in-app console.

Specifically, it aims to;

1. implement geolocation-based discovery returning restaurants nearest the user through geohash range queries, a Leaflet map view, and a list sorted by distance;
2. provide keyword search across names, descriptions, and menu items, with preference filters (cravings, maximum price level, maximum distance, open-now only) applied on Discover;
3. let customers save restaurants and dishes and write one review per restaurant with an overall 1–5 rating, optional aspect scores (food, service, value), tags, and up to six photos, with the owner's reply displayed;
4. implement table reservations with statuses (pending, approved, declined, cancelled, completed), party sizes of 1–20, and a 90-day booking window, with duplicate booking prevented by document design;
5. provide one-to-one messaging with in-app notifications and FCM push through the Cloudflare Worker;
6. give owners a dashboard for listing profile, menu, promotions, reservation answering, review reporting, and daily statistics;
7. give administrators a console for account and listing moderation, report triage, review oversight with private revisions, categories, and system configuration; and
8. secure all of the above with Firestore security rules, with privileged operations verified server-side.

## SCOPE AND LIMITATIONS

To discuss the scope of the study, the following are the system's features:

1. **Accounts and roles.** Customer registration; Firebase Authentication (email/password with reset at `/reset-password`, plus Google sign-in); one profile document per account with roles `customer`, `restaurant`, `admin`. Admins may disable an account, suspending its Firestore writes.
2. **Discovery.** Device location via Capacitor Geolocation, with a flagged fallback center when no fix exists. Nearby results use geohash bounds (`geofire-common`) over an ordered `restaurants` query, filtered to approved listings, recomputed by haversine distance, and sorted nearest-first; a Leaflet map (OpenStreetMap tiles) and a list view are toggleable.
3. **Search and filters.** Search over listing names, descriptions, and fetched menus; tiles for 19 craving categories (e.g., Filipino, Sisig, Silog, Korean, Coffee); filters from the user's saved preferences (max price level 1–3, max distance, open now).
4. **Restaurant details.** Cover photo and logo, description, weekly hours with manual temporary closure (`manuallyClosedUntil`), price level, contact, map pin, menu grouped by category (Featured, Meals, Burgers, Chicken, Drinks, Desserts, Others), promotions, review summaries, and a Reserve button only when the owner opted in.
5. **Reviews.** One review per customer per restaurant (the document id is the author's uid; owners cannot review their own listing). Overall rating 1–5 is mandatory; food, service, and value are optional. Five descriptive tags, a comment up to 2,000 characters, up to six photo URLs. The owner may reply once; pre-edit versions are archived as revisions readable only by admins; the customer's list is maintained via pointers at `users/{uid}/myReviews`.
6. **Reservations.** Date, time, party size (1–20), contact, note; a 90-minute default window (maximum 240); statuses pending → approved/declined → completed, with customer cancellation. The id is `{customerUid}_{slotStart}`, so a second request for the same slot is an update the rules refuse — double booking is impossible by construction. The owner's one thank-you message is written by the Worker's `/reservation-ack` route.
7. **Messaging.** One thread per customer–restaurant pair (`conversations/{customerId}_{restaurantId}` with a `messages` subcollection); participants only; read receipts; the owner-side customer identity is denormalized or resolved by the Worker's `/identity` route, since profile documents are owner-readable only.
8. **Notifications.** An in-app inbox at `users/{uid}/notifications` carrying `review`, `reply`, `message`, `reservation`, `promotion`, `listing`, and `system` kinds, each proven to come from the other party of a real relationship; plus FCM push (Android/GMS) sent by the Worker's `/push` route to tokens at `users/{uid}/devices`, with dead-token pruning and hourly rate counters in Workers KV.
9. **Promotions.** Owners announce promotions through the Worker's `/promote` route to the first 20 customers who favorited the listing (service-account collection-group query), rate-limited to 2 blasts per restaurant per hour.
10. **Owner dashboard.** Listing editor with Leaflet click-to-pin picker, menu CRUD with photos, promotions, reservation answering, per-review report filing, and statistics: daily views at `restaurants/{rid}/statsDays/{yyyy-mm-dd}` and a saves counter at `stats/saves`.
11. **Admin console.** A web-in-app, role-gated page: dashboard statistics, users (enable/disable), restaurant moderation (pending/approved/rejected/suspended, verification), listing reports, review reports, platform-wide reviews with private revisions, a category taxonomy, and system configuration (maintenance, announcement, registration switch) at `config/app`.
12. **Photo storage.** All images upload to Supabase Storage (`go2m-photos`), authorized by the Firebase ID token forwarded per request; policies live in `supabase-storage-policies.sql`.

(1) The Go2M system is limited for:

- **Android only.** The app is packaged by Capacitor 8 for Android (application id `com.go2m.app`); no iOS build or Apple push configuration exists, and push delivery is FCM over Android/GMS only.
- **Client-trusted statistics.** Views and saves are incremented by clients, bounded to a single ±1 step per write; the rules header notes these must move to a trusted backend before launch, since rules cannot make a tampered client honest.
- **Client-written review revisions.** The author writes their own edit-history snapshot; rules make revisions immutable and admin-readable only, but a dishonest author could forge an entry about their own past versions — a documented, bounded risk.
- **Geolocation dependency.** Distance ordering needs a location fix; the fallback center is flagged as fallback, never presented as a real distance.
- **Worker dependency for push.** Push requires the deployed Worker (`https://go2m-push.fermanotifier2026.workers.dev`), its service-account secret, and the notification indexes; installs older than the current rules cannot produce reservation notifications until rebuilt.
- **Admin console is web-in-app.** Administration happens at `/admin` inside the same application, not in a separate desktop system.
- **Supabase dependency.** Because Firebase Storage requires the Blaze plan, photo hosting depends on Supabase Storage and its SQL policies.
- **No payments or ordering.** The system does not process payments, place orders, or track delivery; reservations and messaging are its transactional surface.
- **Denormalized identity.** Profiles are readable only by their owner and admins, so review author names and conversation identity fields are copies, not live joins.

## DEFINITION OF TERMS

**Angular** — a TypeScript component-based web framework (version 22), used to build the app as standalone components without NgModules.

**Ionic** — a UI framework (version 9) providing mobile-styled components, tab navigation, and theming.

**Capacitor** — a native-runtime layer (version 8) that packages the web app into an Android app and exposes plugins such as Geolocation and Push Notifications.

**Firestore** — Google Firebase's NoSQL document database used for all Go2M data, secured by security rules and composite indexes.

**CRUD** — Create, Read, Update, Delete; the four basic document operations, each explicitly allowed or denied by the rules.

**RBAC (Role-Based Access Control)** — authorization that follows a role (`customer`, `restaurant`, `admin`), enforced by reading the role field from the user's profile inside the rules.

**FCM (Firebase Cloud Messaging)** — Google's push-notification service; the app registers Android device tokens and the Worker sends messages through it.

**Cloudflare Worker** — a serverless JavaScript function on Cloudflare's edge (`go2m-push`) that verifies Firebase ID tokens and performs privileged operations (push, rating recount, promotion fan-out, reservation acknowledgement, identity resolution) with a service account.

**Service Account** — a Firebase-issued credential held as a Worker secret authorizing server-side Firestore and FCM operations a client may not perform.

**Geohash** — an encoding of latitude and longitude into prefix-shared strings; each listing stores one and radius searches trade range queries over it (`geofire-common`).

**Leaflet** — an open-source JavaScript mapping library used for the OpenStreetMap map view and the owner's pin picker.

**Supabase Storage** — the object-storage service hosting all Go2M images in the `go2m-photos` bucket, chosen because Firebase Storage requires the paid Blaze plan.

---

# CHAPTER 2 SYSTEM DESIGN AND DESCRIPTION

## SITEMAP

The routes (from `src/app/app.routes.ts`) form an authenticated `/tabs` shell plus standalone pages; the tab bar adapts by role (customers: Home, Saved, Reservations, Account; owners: Home, Manage, Reservations, Account).

- `/login` — authentication (guest-only)
- `/tabs/discover` — discovery (list + map, search, filters); default tab
- `/tabs/saved` — saved places and dishes (customers)
- `/tabs/manage` — owner dashboard (`restaurantGuard`)
- `/tabs/reservations` — customer bookings or incoming requests (role-aware)
- `/tabs/messages` and `/tabs/messages/:conversationId` — threads and chat
- `/tabs/place/:id` — restaurant details
- `/tabs/account` — profile
- Standalone pages: `/preferences`, `/welcome`, `/notifications`, `/my-reviews`, `/settings`, `/reset-password`, `/decide`, `/admin` (`adminGuard`)
- Redirects for old links: `/home`, `/dashboard`, bare `/place/:id`; unknown paths fall back to `/tabs`.

## WIREFRAME

**Figure 1: Discover Home.** A search bar sits on top, followed by scrolling craving categories and filter controls (price, distance, open-now). The body holds a ranked list of restaurant cards (cover photo, open/closed state, rating, distance) or, toggled, a Leaflet map with numbered markers for every visible listing; the bottom bar offers Home, Saved, Reservations, and Account. Figure 1 shows both modes side by side at their shared scroll position.

**Figure 2: Place Details and Reviews.** The screen opens with the cover photo and identity row (logo, name, status, rating), quick actions (save, share, message, reserve), the info block (address, hours, contact, pin map), the menu by category, promotions, and reviews. Review cards show stars, optional aspect scores, tag chips, up to six photos, and the owner's reply; a floating action opens the composer. Figure 2 sketches the full scroll with the composer sheet raised.

**Figure 3: Owner Dashboard.** The Manage screen is segmented into Listing (editable profile form over a pin-picker map), Menu (items grouped by category with an add form), Reservations (requests with approve/decline/complete), and Stats (daily views, saves, promotion composer). Figure 3 lays out the four segments with the listing form dominant.

## VISUAL DESIGN ELEMENTS

### Color Scheme

The theme (`src/theme/variables.scss`) is a high-contrast, warm palette in a "poster" style — flat surfaces, ink typography, hairline borders instead of shadows — using the Poppins font family.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--ion-color-primary` | `#da291c` | `#f2544a` | Brand red; solid red fills keep `#da291c` in dark mode because white text fails contrast on the lightened red |
| `--ion-color-secondary`/`warning` | `#ffc72c` | `#ffc72c` | Brand yellow accents and rating highlights, contrast `#1a1a1a` |
| `--ion-color-success` | `#1b7f3b` | `#3fbf68` | Open badges, approved states |
| `--ion-color-danger` | `#e01b24` | `#ff5a5f` | Destructive actions, reports |
| `--ion-color-medium` | `#8a8178` | `#9b938a` | Muted text/icons |
| `--go2m-surface`/`text` | `#ffffff`/`#111111` | `#121212`/`#f5f5f5` | Card surface and ink |
| `--go2m-text-muted` | `#717171` | `#b3b3b3` | Secondary ink |
| `--go2m-ink-warning/success/danger/info` | `#7a5c00`/`#1b7a43`/`#7a1010`/`#1f4fa8` | `#ffd44b`/`#6fdd96`/`#ff9a92`/`#8ab4ff` | Text on the pale 12%-tint status chips (pending/approved/rejected/info) |
| `--go2m-hairline` | `rgba(17,17,17,.12)` | `rgba(255,255,255,.16)` | 1px hairlines replacing drop shadows |
| `--go2m-radius`/`-card` | 2px / 12px | 2px / 8px | Corner radii |

Light mode is flat white with near-black ink and two brand colors: red `#da291c` carried with white text at a verified 4.87:1 contrast ratio, and yellow `#ffc72c` with dark text. Dark mode inverts to a near-black canvas (`#121212`, surface-2 `#181818`, ink `#f5f5f5`), lightens the brand red to `#f2544a` for legibility while keeping solid red fills at `#da291c`, and lifts every status ink so chips stay readable against `#121212`. Dark mode is applied by the `ion-palette-dark` class and re-declared in this file with higher specificity to outrank Ionic's built-in dark-palette variants.

---

# CHAPTER 3 SYSTEM ARCHITECTURE AND STRUCTURE

## CONCEPTUAL FRAMEWORK

**Figure 4: Conceptual Framework.** The framework reads as Input → Process → Output.

**Input.** *Knowledge requirements:* component-based web architecture (Angular standalone components), Ionic mobile UI patterns, NoSQL modeling with denormalization, Firestore security-rule semantics (exact field allowlists via `diff()`, collection-group queries), geohash spatial indexing, Android push plumbing, and edge execution on Cloudflare Workers. *Software requirements:* Node.js (developed on Node 25) with Angular CLI 22; Ionic 9; Capacitor 8 with Android Studio and `google-services.json`; Firebase (`go2m-71c83`) for Auth, Firestore, and FCM; a Cloudflare account for the Worker; a Supabase project for photos; Vitest for app and Worker tests. *Data requirements:* listings (coordinates, geohash, hours, status, verification), menu items, promotions, reviews and revisions, reservations, conversations and messages, user profiles and preferences, per-user favorites/dish favorites/history/searches/notifications/devices, category taxonomy, and app configuration — plus photo files hosted on Supabase rather than in Firestore.

**Process.** The client performs discovery (geohash range queries bounded by haversine distance, search, preference filtering, open-now computation from weekly hours), writes under rule-checked Firestore paths, uploads photos with its Firebase ID token, registers FCM tokens, and computes review aggregates for display. The Worker performs the operations clients must not: sending push, recounting rating aggregates, writing the owner's reservation acknowledgement, resolving customer identity for owners, and fanning out promotions. Firestore rules arbitrate every write; admins moderate listings, reports, reviews, categories, and configuration.

**Output.** An installed Android application providing location-ranked discovery with map and list views, searchable menus, saved places and dishes, status-tracked reservations, messaging with push, moderated reviews with owner replies, owner dashboards with statistics and promotions, and an administrative console over accounts, listings, and content.

## PROGRAM FLOWCHART

**Figure 5: Program Flowchart.** Execution starts at the root route, which redirects to `/tabs` behind `authGuard`: an unauthenticated visitor is routed to `/login` (guest-only, with a password-reset branch) until Firebase Authentication returns a uid. The flow then branches by role: a customer enters `/tabs/discover` — optionally through `/welcome` (onboarding → `/preferences`) and `/decide` — while an owner enters `/tabs/manage` (re-enforced by `restaurantGuard`). From Discover the customer opens `/tabs/place/{id}`, which sub-branches to save, review (compose/edit with revision archive), reserve (validated against hours, booking window, and slot bounds), message, or report; parallel surfaces cover Saved, Reservations, Messages, Notifications, and Account, and every notification or push link deep-links back to its tab. The owner's Manage flow loops through listing edit → menu CRUD → reservation answering → promotion announce (exiting to the Worker) → stats review, and the admin flow passes `adminGuard` into `/admin`, looping through its moderation queues. Each loop returns to its tab; account deletion completes with cleanup of owned documents.

## DATABASE STRUCTURE

### Database Schema

Collections and principal fields, derived from `firestore.rules`, `place.model.ts`, and `admin.model.ts`:

**users/{uid}** — profile.

| Field | Type | Purpose |
|---|---|---|
| role | string (`customer`/`restaurant`/`admin`) | drives RBAC everywhere |
| fullName / email | string (≤80 / ≤200) | identity; email immutable after create |
| createdAt, photoURL, onboarded, preferences, favoritesPurged | timestamp, string, bool, map, bool | create stamp (pinned to `request.time`) and self-service fields |
| disabled | bool | admin-only suspension flag |

Personal subcollections under `users/{uid}`: `favorites/{placeId}` (saved listings), `dishFavorites/{restaurantId_itemId}` (saved dishes: restaurantId, itemId, name, photo, price), `history/{placeId}` (recently viewed), `searches/{slug}` (recent terms) — ids pin the entity so a repeat save is an update; `myReviews/{restaurantId}` (pointer: restaurantName, rating 1–5, createdAt, updatedAt) and `myReservations/{uid}_{slotStart}` (pointer: restaurantName, partySize, slotStart, slotEnd, status — no contact details or note; the restaurant mirrors status onto it); `notifications/{id}` (to, kind `review`/`reply`/`message`/`reservation`/`promotion`/`listing`/`system`, title ≤120, body ≤400, link, read, createdAt, reservationId required for kind `reservation`); and `devices/{tokenId}` (token ≤256, platform `android` only, createdAt, updatedAt).

**restaurants/{ownerUid}** — the listing; the document id is the owner's uid.

| Field | Type | Purpose |
|---|---|---|
| name (≤120), emoji, address, contact, description | string | identity/profile fields |
| lat, lng, geohash | number, number, string | coordinates and spatial index |
| tags (array), category, priceLevel (1–3) | — | taxonomy and budget tier |
| hours, openNow, manuallyClosedUntil | periods array, bool, timestamp | weekly schedule, manual closure |
| photo, logo, coverPhoto, promo | string | imagery on Supabase; promo blurb |
| status (`pending`/`approved`/`rejected`/`suspended`), verified | string, bool | moderation; admin-controlled |
| reservationEnabled | bool | owner opt-in for table requests |
| rating, ratingCount | number, number | recompute-only aggregates (Worker) |
| createdAt | timestamp | immutable |

Subcollections of `restaurants/{rid}`: `menu/{itemId}` (name, description, price, category `Featured`/`Meals`/`Burgers`/`Chicken`/`Drinks`/`Desserts`/`Others`, available, photo, addons, allergens); `promotions/{promoId}` (title, discount, foodItem, terms, startAt, endAt); `reviews/{authorUid}` (authorId, authorName ≤80, rating int 1–5 mandatory, optional food/serviceRating/valueRating int 1–5 — named to dodge the rules keywords `service` and `value` — tags, comment ≤2000, up to six photo URLs ≤1024 chars, createdAt/updatedAt, editCount, owner-only reply ≤1000 and repliedAt) with `reviews/{authorUid}/revisions/{n}` (immutable pre-edit snapshot: ratings, tags, comment, createdAt, savedAt; `n` is the edit count archived); `reservations/{uid}_{slotStart}` (customerUid, customerName ≤80, contact ≤120, partySize int 1–20, slotStart/slotEnd epoch ms with end > start and ≤240 min, status, note ≤500, editCount, timestamps); `statsDays/{yyyy-mm-dd}` (views, increment-only) and `stats/saves` (saves, single ±1 step).

**conversations/{customerId}_{restaurantId}** — customerId, restaurantId, participants (2-element array), lastMessage, lastMessageAt, updatedAt, customerName, customerPhoto (validated Supabase-object or Google-avatar URL); subcollection `messages/{messageId}` (text 1–1000, senderUid, senderRole `customer`/`restaurant`, createdAt, read flippable only by the recipient). **reports/{id}** (restaurantId, restaurantName, reason ≤400, reporterId, status `open`, createdAt) and **reviewReports/{rid}_{authorUid}** (restaurantId, restaurantName, reviewId = authorId, authorId, authorName, reason, detail ≤1000, status `open`/`resolved`, createdAt) are top-level moderation queues. **categories/{id}** (name, kind `food`/`restaurant`, order) is admin-writable and publicly readable; **config/app** (maintenance, announcement, allowRegistrations) is app-wide configuration.

### Physical Database Schema

All data lives as Firestore documents in project `go2m-71c83`; the paths below are document paths as written in the rules.

- `users/{uid}` — uid is the Firebase Auth uid (1:1 with an auth account); all eight personal subcollections hang beneath it, with auto ids under `notifications` (served by a composite index in `firestore.indexes.json`) and one `devices` document per registered FCM token, which the Worker reads via Firestore REST rather than through client rules.
- `restaurants/{ownerUid}` — the listing id equals the owner uid, the system's core identity relationship: ownership checks, promotion fan-out, and the self-review prohibition all rely on listing id = owner id. Its subcollections use chosen ids (menu/promotions auto ids) and derived ids: reviews keyed by author uid (so one review per customer is enforced by key structure) with revisions numbered by edit count, reservations keyed `{customerUid}_{slotStart}` (the pair cannot produce two pending documents), daily stats keyed `yyyy-mm-dd` (four path segments, which `doc()` accepts), and a fixed-id saves counter.
- `conversations/{customerId}_{restaurantId}` — deterministic id per pair, with append-only messages.
- `reports/{id}` (auto ids) and `reviewReports/{restaurantId}_{authorId}` — flat queues; the review-report id pins one report per restaurant per review.
- `categories/{id}` and `config/app` — flat shared collections.

Relationships are expressed by id derivation and paths, not foreign-key fields: a reservation's restaurant is its parent path, a review's author is its document id, a listing's owner is its document id. Cross-collection shortcuts (myReviews, myReservations) exist only as read-only summaries so the editable copy lives in one place. Collection-group queries (platform-wide review listing; favoriters via the `favorites.placeId` group) are served by indexes in `firestore.indexes.json`, and any path not matched by a rule block is denied by the final catch-all (`match /{document=**}: allow read, write: if false`).

---

# CHAPTER 4 PRESENTATION OF SYSTEM OUTPUT

## USER INTERFACE (UI) DESIGN

The interface is mobile-first Ionic: a per-page toolbar (`IonHeader`/`IonToolbar`/`IonTitle`), scrollable `IonContent`, and a bottom `IonTabBar` that switches by role. Pages are Angular standalone components (no NgModules) lazy-loaded via `loadComponent`. The visual language follows Chapter 2's poster style: white or near-black surfaces, Poppins typography, hairline separators, 2px radii inside 12px cards, and status conveyed by pale tint chips with dedicated ink tokens so pending/approved states read in both themes. Guards surface authorization in the UI: customers never see the Manage tab, owners never see Saved, and `/admin` is unreachable without the admin role.

## SCREENSHOTS OF FINAL PROJECT

All screenshots are to be captured from the installed Android build (`com.go2m.app`).

**Figure 6: Login Screen** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Email/password and Google sign-in with registration and password-reset links; the guest-only guard yields Discover on success.

**Figure 7: Welcome and Preferences** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Onboarding feeding `/preferences`, where cravings, maximum price, maximum distance, and open-now are set for Discover.

**Figure 8: Discover — List Mode** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Search bar, category tiles, filter chips, and ranked cards with open state, rating, and distance.

**Figure 9: Discover — Map Mode** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
The same results as a Leaflet map with OpenStreetMap tiles and numbered markers.

**Figure 10: Restaurant Details** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Cover photo, identity row, quick actions, hours and pin, menu by category, promotions.

**Figure 11: Review Composer** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Stars, the three optional aspect scorers, tag chips, comment, and the six-photo attach sheet.

**Figure 12: Reserve Table Sheet** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Date/time pickers, party size (1–20), contact, note, and the shared validation messages.

**Figure 13: Reservations Tab** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Role-aware: customer bookings with status chips and cancel; the owner queue with approve/decline/complete.

**Figure 14: Messages and Chat** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Thread list with last-message previews and an open conversation with read receipts.

**Figure 15: Notifications Inbox** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
The inbox with kind icons (review, reply, message, reservation, promotion), unread markers, and deep links.

**Figure 16: Owner Dashboard** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
Listing form with pin picker, menu editor, reservation queue, stats cards, promotion composer.

**Figure 17: Admin Console** — [SCREENSHOT PLACEHOLDER: capture from the installed Android build]
The `/admin` segments — dashboard, users, restaurants, reports, reviews with revisions, categories, system — with a pending listing or open report under moderation.

## PROGRAM LISTING

The complete source is in the repository; its principal units:

```
src/app/
  app.routes.ts               # route table (sitemap, Chapter 2)
  guards/auth.guards.ts       # authGuard, guestGuard, restaurantGuard, adminGuard
  tabs/tabs.page.*            # role-aware bottom tab shell
  home/home.page.*            # Discover: list/map, search, filters, Leaflet map
  models/place.model.ts       # Place, MenuItem, Review, Revision, Reservation + helpers
  models/admin.model.ts       # admin view models; hours.util.ts weekly-hours logic
  pages/                      # auth, place, saved, reservations, messages(+chat), account,
                              # preferences, welcome, decide, settings, notifications,
                              # my-reviews, reset-password, admin, dashboard
  services/
    auth.service.ts           # Firebase Authentication, role/profile bootstrap
    restaurant.service.ts     # geohash nearby query, listing/menu CRUD
    reservation.service.ts    # create/answer/cancel, pointer documents
    message.service.ts        # conversations and threads
    notification.service.ts   # in-app inbox writes/reads
    push.service.ts           # FCM token registration at users/{uid}/devices
    admin.service.ts          # admin queries (users, listings, reports, config)
    analytics.service.ts      # statsDays/saves counters, owner stats
    supabase-storage.service.ts  # photo upload with forwarded Firebase ID token
    photo/pin/location/theme services, geo.util.ts, message.model.ts
  components/                 # shared presentational components (loader, etc.)
src/theme/variables.scss      # --go2m-* tokens, light/dark palettes
src/environments/             # environment.ts / environment.prod.ts (fileReplacements)
workers/push/
  src/index.ts + index.test.ts  # Worker routes: /push, /identity, /reservation-ack,
                                # /recount-rating, /promote (Google JWKS verification)
  wrangler.toml                 # KV binding PUSH_KV; secrets via wrangler
firestore.rules                # per-collection security rules and data layout
firestore.indexes.json         # composite indexes (notifications, favorites group, geohash)
supabase-storage-policies.sql  # storage authorization policies
```

Representative behavior: `RestaurantService.getNearby` fetches `restaurants` ordered by `geohash` within `geohashQueryBounds` ranges, rejects unapproved statuses, filters by haversine distance, and sorts nearest-first; `reservationDocId(uid, slotStart)` makes duplicate requests collide into a refused update; the Worker authenticates each route against Google's JWKS and writes with its service account only where client rules cannot. Unit tests cover the app (`src/**/*.spec.ts` via `ng test`, Vitest) and the Worker (`workers/push/src/index.test.ts` via `npx vitest run`).

---

# FIGURES NEEDED

- **Figure 1: Discover Home — wireframe** [generated] — two panels: list mode (search, category tiles, filters, cards) and map mode (Leaflet, numbered markers, tab bar).
- **Figure 2: Place Details and Reviews — wireframe** [generated] — full-scroll restaurant screen with review cards and raised composer sheet.
- **Figure 3: Owner Dashboard — wireframe** [generated] — Manage screen: listing form with pin-picker map, menu list, reservation queue, stats cards.
- **Figure 4: Conceptual Framework** [generated] — Input (knowledge/software/data) → Process (client + Firestore rules + Worker) → Output (app surfaces), left-to-right arrows.
- **Figure 5: Program Flowchart** [generated] — app start → authGuard → login or role branch; customer, owner, and admin loops returning to tabs.
- **Figure 6: Login Screen** [screenshot] — signed out, email/password + Google button visible.
- **Figure 7: Welcome and Preferences** [screenshot] — onboarding and the preferences form.
- **Figure 8: Discover — List Mode** [screenshot] — seeded restaurants near a real fix, cards with ratings/distances.
- **Figure 9: Discover — Map Mode** [screenshot] — Leaflet map with markers over the same area.
- **Figure 10: Restaurant Details** [screenshot] — an approved listing's full page with menu and hours.
- **Figure 11: Review Composer** [screenshot] — stars, aspects, tags, comment, photo attach.
- **Figure 12: Reserve Table Sheet** [screenshot] — reservation form with pickers and a validation state.
- **Figure 13: Reservations Tab** [screenshot] — customer bookings with status chips (or owner queue).
- **Figure 14: Messages and Chat** [screenshot] — thread list and one open conversation.
- **Figure 15: Notifications Inbox** [screenshot] — inbox with mixed kinds and unread state.
- **Figure 16: Owner Dashboard** [screenshot] — owner session with nonzero stats and menu editor visible.
- **Figure 17: Admin Console** [screenshot] — admin page showing a moderation queue.
