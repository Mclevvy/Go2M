# Go2M Discover home — implementation contract
Frames approved 2026-10-27: **A "Night shelves" = dark**, **B "Day shelves" = light** (verbatim owner choice). Source of truth: `.design/home-refs.html` (375×812). One Angular template, two themes, switched **only** by `:host-context(.ion-palette-dark)` in `home.page.scss` (ThemeService already toggles `.ion-palette-dark` on `:root`). No second component, no duplicated markup, no `if (dark)` in TS. The frames' bottom tab bars are **not** ours — the existing `ion-tabs` bar stays (`tabs.page.scss` untouched). New fonts/deps: none (Poppins 400–800 only).

## 1. Tokens — `src/theme/variables.scss`
Add/update these `--go2m-*` under `:root` (light) and `:root.ion-palette-dark` (dark). Leave `--go2m-gutter`, `--go2m-radius` (2px), `--go2m-ink-*` as-is (other pages use them).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--go2m-surface` | `#fff` (unchanged) | **`#121212`** (was `#0f0f10`; canvas lift only, all pages shift imperceptibly) | page/header canvas |
| `--go2m-surface-2` | new `#f7f7f7` | new `#181818` | offer tiles (light), shelf cards + rail tiles + placeholder tiles (dark) |
| `--go2m-text` | `#111` (keep) | `#f5f5f5` (keep) | primary type |
| `--go2m-text-muted` | **`#717171`** (was `#6b6b6b`, mock value, 4.9:1 on white) | **`#b3b3b3`** (8.9:1 on #121212) | meta / See all / counts |
| `--go2m-hairline` | rgba(17,17,17,.12) → keep | rgba(255,255,255,.16) → keep (renders ≈#2f2f2f on canvas, matches mock #2a2a2a) | header underline, borders |
| `--go2m-radius-card` | new `12px` | new `8px` | photo/tile radius both themes (mock shotB 12 / shotA 8) |
| `--go2m-radius-shelf` | new `12px` | new `10px` | dark shelf-card container; light has no card container |
| `--go2m-shadow-1` | new `0 1px 2px rgba(0,0,0,.08)` | `none` | light search pill only |
| `--go2m-shadow-2` | new `0 6px 14px rgba(0,0,0,.14)` | new `0 6px 14px rgba(0,0,0,.5)` | map pill |
| `--go2m-red-solid` | new `var(--ion-color-primary)` (#da291c) | new **`#da291c`** (pinned, not `--ion-color-primary`) | red **surfaces** carrying white text: dark offer card, chips, bell dot |

Accent red elsewhere (icons, borders, see-more, promo text in light) = `var(--ion-color-primary)` — in dark that is the palette's `#f2544a`, which passes 1.4.11 on `#2a1211` (~5.3:1) and `#121212` (~5.6:1). `--go2m-red-solid` exists because **white on `#f2544a` fails (3.3:1)** while white on `#da291c` = 4.87:1. Text **never** red on canvas in dark (3.6–3.85:1 < 4.5 — measured; banned).

## 2. Compact card — the single `#card` template, `compact` context (shelf + all-places grid share it)
Same markup as today (`tile-card > tile-open > tile-photo/img|tile-initial, tile-name, tile-meta` + `fav-btn`), restyled only. Light default values first, dark overrides after via `:host-context(.ion-palette-dark)`.

- `.tile-card`: relative, min-width 0. **Shelf context** fixed width via `.hshelf .tile-card { width:160px; flex:none }` (dark: 132px); grid context: full column width.
- `.tile-photo`: `aspect-ratio: 4/3`, `border-radius: var(--go2m-radius-card)`, `overflow:hidden`, `background:#f2f2f4`; dark: `aspect-ratio: 1/1`, bg `#232323`. `img` object-fit cover, `display:block`. **`.img-off`** on the `<img>` when `!p.openNow`: `filter:grayscale(1); opacity:.82` (mock `.gry`) — Closed is grey photo + word, never colour-only.
- `.tile-initial` (no photo): fills the photo box, centered initial 34px/800. Light: bg `#f2f2f4`, ink `#717171`, 1px inset hairline; dark: bg `#232323`, ink `#b3b3b3`.
- `.tile-name`: **clamp 2 lines**, fixed 2-line reserve so cards align: light `14px/600, line-height 18px, height 36px`; dark `13px/700, line-height 16px, height 32px`; `margin-top` 6px light / 5px dark; `-webkit-line-clamp:2`, overflow hidden.
- `.tile-meta`: one line, `nowrap + ellipsis`, tabular-nums. Light `12px/500, lh 15px`, margin-top 2px; dark `11px/500, lh 14px`, margin-top 1px. Rating: `★ 4.8` (`#717171`→light rating span bolded `#111`; both pass). No-rating place shows `New` in promo style. Then `· 0.4 km`. Then **promo text** (light only): `color: var(--ion-color-primary); font-weight:700` (4.87:1). **Dark promo = chip** `.tile-promo { background: var(--go2m-red-solid); color:#fff; border-radius:4px; padding:0 4px; font-size:10px; font-weight:700; line-height:12px }`. **Closed**: light `#6e6e74` /600; dark `#8a8a90` /600 (5.1:1 on #181818). No old badges (`badge`, `open-badge`, `dist-badge` stay only on the owner-preview large card).
- `.fav-btn`: **44×44 hit area** at photo `top:0; right:0`; visual disc 26px, centered: `background:rgba(0,0,0,.42); color:#fff; border-radius:50%`; icon 13px inside. Active `isFav(p)`: disc bg `var(--go2m-red-solid)`, white filled heart (ionicon `heart`/`heart-outline`, keep). **Delete** the dark-mode override painting the disc `#f5f5f5` — mock scrim works on both themes. `aria-label` logic unchanged.

## 3. Header (existing markup kept — brand • search row • bell • messages • avatar)
Defaults from mock (`.bHd/.bPill/.bGo`, A's `.aHd`); overrides in dark.
- `.home-header`: `background: var(--go2m-surface)`; dark: `border-bottom: 1px solid var(--go2m-hairline)` on the toolbars row. Toolbars keep `--min-height: 46px`, padding gutters (see §9).
- Brand: keep logo 24px + `GO2M` 12/800, `letter-spacing .22em`.
- Search pill (`.search-wrap .main-search`): light `height:44px; background:#fff; border:1px solid #ddd; border-radius:22px; box-shadow:var(--go2m-shadow-1)`, font `12px/500`, placeholder `#717171` (**not** mock `#8a8a8e`, 3.45:1 fails AA), leading `search-outline` icon in muted; dark: `background:#1f1f1f; border:0; border-radius:22px; box-shadow:none`, placeholder/icon `#b3b3b3`. ion-searchbar internals via vars (`--background`, `--border-radius:22px`, `--box-shadow`, `--color`, `--placeholder-color`, `--icon-color`); remove the old `border-bottom` underline style + focus rule → focus gets the global ring (§12).
- **Red circular search button**: a `pointer-events:none` decorative `<span class="search-go" aria-hidden="true">` after the searchbar in `.search-wrap` (dark: `display:none`), 28px circle — the **whole 44px pill is the single tap target**: search is live (250ms debounce already), so no sub-44px control exists. Light: `background:var(--ion-color-primary); color:#fff`, `search-outline` glyph 14px, positioned at the pill's right edge.
- Filter button `.filter-btn`: **44×44 circle** (was 40). Icon `options-outline` 20px. Light: bg `var(--ion-color-primary)`, icon/dot `#fff`. Dark: bg `#1f1f1f`, icon `#fff`, dot `var(--ion-color-primary)` (#f2544a, 5.6:1 on #1f1f1f). `.filter-dot`: 6px, `top:6px; right:6px`, shown when `hasFilters()` — state stays text-labelled via `aria-label "Filters, active"`. Keep `(click)="openFilters()"`.
- Bell / messages: keep 44px targets + unread pill; pill restyle: `border-radius:50%; background:var(--go2m-red-solid); color:#fff; border:2px solid var(--go2m-surface)` (mock dot), keep count.
- Avatar: keep 44px btn, inner 30px photo/initial.

## 4. Category rail (`.crail`, replaces `.chips`) — customer only (`@if (!isOwner())`)
`@for (c of cravings; track c)` → buttons `.crail-item` + `<ion-icon [name]="cravingIcon[c]" aria-hidden="true">` + `<span>{{ c }}</span>`. Requires TS: `import { FOOD_ICONS } from '../icons/food.icons'` and `addIcons({ ...current, ...FOOD_ICONS })`; expose `readonly cravingIcon = CRAVING_ICON`. Keep `[class.on]`, `aria-pressed`, `(click)="toggleCraving(c)"`, group `role="group" aria-label="Filter by craving"`.
- Row: `display:flex; gap` (light 6px / dark 8px), `padding: 6px 0 2px` inline-gutters (§9), `overflow-x:auto`, scrollbars hidden, min-height 56px.
- **Light (Airbnb tabs)**: item `width:56px`, transparent bg, `border:0; border-bottom:2px solid transparent`, column, gap 3px, `padding-bottom:5px`, icon 24px, label `10px/600`, ink `var(--go2m-text-muted)`. `.on`: `border-bottom-color: var(--go2m-text)`, ink `var(--go2m-text)`, label 700. (Black underline = black is state #1; icon changes too — fine.)
- **Dark (Spotify tiles)**: item `width:64px; height:56px; justify-content:center; background:var(--go2m-surface-2); border:1px solid var(--go2m-surface-2); border-radius:10px`, icon 22px, label 10/600, ink `#b3b3b3`. `.on`: `background:#2a1211; border-color: var(--go2m-red-solid); color: var(--go2m-red-solid)…` **not** `--ion-color-primary` (#f2544a) — mock pins `#da291c` on `#2a1211`; label 700. Measured: icon 3.6:1 (passes non-text 3:1); 10px label ≈3.6:1 — approved deviation from the mock, flagged in §13; if QA rejects, label → `#f5f5f5` in `.on` only.
- No "All" chip (not in mock); clearing lives in the filters sheet (`Clear all`, kept).

## 5. Section header (`.sec-head`, reused by shelf and All places)
`display:flex; justify-content:space-between; align-items:center; padding: <t> gutter gutter-gutter>` — top margin 12px light / 8px dark. Title `.sec-title`: `20px/800`, `letter-spacing:-.01em`, `line-height` 25px light / 24px dark, color text. Right slot:
- Shelf: `.sec-see` `<button type="button" class="sec-see" (click)="scrollToAll()" aria-label="See all places">See all</button>` — 11px/600, muted, min-height 44px for a11y (visual text 11px; hit padded). Smooth scroll: TS `scrollToAll()` → `this.content?.scrollToPoint(0, allElTop - 8, 300)` using `#allPlaces` template ref (`ViewChild('allPlaces')`, does nothing if absent).
- All places: `.sec-count` `<span class="sec-count" aria-live="polite">{{ shown().length }} nearby · {{ openCount() }} open</span>` — 11px/500 muted, tabular-nums (mock `.aNear/.bNear` style, carries `openCount()`).

## 6. Shelf — `sections()[0]` only
`@if (!isOwner() && loading() === false && error() === '' && sections()[0]; as shelf)`: `target of a `.sec-head` (title `{{ shelf.title }}` → "Open now" / "Recommended for you") + `.hshelf`.
- `.hshelf`: `display:flex; gap:10px`, `padding: 8px 0 2px 0` inline gutters, `overflow-x:auto`, scrollbar hidden (`.sh` behaviour). Cards peek (fixed widths from §2: light 160px / dark 132px).
- Contents: `@for (p of shelf.places; track p.id)` → `ngTemplateOutlet #card { compact: true }`.

## 7. Offers — `@if (promoted().length && !isOwner())`
Own `.sec-head` (`<h2 class="sec-title">Offers</h2>`, no right slot).
- `.offers-grid` (existing name, keeps `(click)="open(p)"` + aria-label): light `grid-template-columns: repeat(2,1fr); gap:10px`; tiles `background:var(--go2m-surface-2); border-radius:12px; padding:10px 12px`, column. `.offer-promo` light `14px/700` red, lh 18px; `.offer-name` `12px/500` text, nowrap ellipsis; `.offer-dist` — mock B has none: **drop the distance span light**; dark card keeps it (see below). No shadow.
- Dark: `:host-context(.ion-palette-dark) .offers-grid { grid-template-columns: 1fr }` (one full-width row each); tile `background:var(--go2m-red-solid); border-radius:12px; padding:10px 14px; row layout, align-items:center, gap:10px`; `.offer-promo` `14px/800` **white** (lh 19px); `.offer-name` `12px/500` `rgba(255,255,255,.88)`; `.offer-dist` shown, same white/α88; trailing `<ion-icon name="chevron-forward-outline" aria-hidden="true">` 16px white `.9` `margin-left:auto` (dark only — light hides it).

## 8. All places grid
`@else if (!isOwner())` branch after loading/empty checks: `#allPlaces` anchor (`id="all-places"` + template ref) wrapping its `.sec-head` (All places + count, §5) and `.all-grid`.
`.all-grid`: `grid-template-columns: repeat(2,1fr); column-gap` 10px light / 14px dark; `row-gap` 14px light / 12px dark; `padding: 6px gutter 0`. Every card = `#card` compact. **Dedup with the shelf is intended** (shelf is a shortcut row). Show `shown()` in full.

## 9. Gutters & breakpoints
Global: replace raw `14px/24px` of the mock with `var(--go2m-gutter)` (16px) everywhere horizontal padding appears (header wrap, rail, sec-head, hshelf, all-grid, footer, offer row). `.page { max-width: 1100px; margin-inline:auto }` (existing).
- **375 default**: grid 2 cols, shelf 160/132, radii per tokens.
- **≥768**: `.all-grid` → 3 cols; dark-day grid keeps 1:1 photos; header/gutters unchanged (tab bar widens per tabs.page.scss, map pill keeps 92px bottom offset, below).
- **≥1200**: `.all-grid` → 4 cols (≈4×260px inside the 1100px cap). Shelf stays fixed-width (peeks the same at any width) — deliberate, matches Spotify shelves.
- Keep the map-container phone trim block (§10) inside the existing `max-width:767.98px` media.

## 10. Map pill + map + view modes (both themes)
- **Markup**: move the view toggle out of the sticky `.map-bar` into `<ion-button class="map-fab" slot="fixed">` at the top level of `ion-content` (Ionic keeps `slot="fixed"` above the tab bar). Keep `#mapEl` map-container mounted with `[class.hidden]="view() === 'list'"`. Add `view()`-driven class on the list body: `<div class="page" [class.map-view]="view() === 'map'">`.
- `.map-fab`: height 40px, `border-radius:20px`, `padding:0 16px`, gap 7px, font `13px/700`, `box-shadow: var(--go2m-shadow-2)`, `margin:0`, min tap height 44 (padding-bottom keeps hit). Dark: `right: 14px`, `bottom: 86px` (58px phone tab bar + 16px lift + 12px gap), `background:#000; color:#fff`, inner `map` icon OR 6px red dot `background: var(--go2m-red-solid)` — dark uses the **dot** + text `Map`/`List` (mock A); ≥768: `bottom: 92px`. Light: `left:50%; transform:translateX(-50%); bottom:86px` (92px ≥768), `background:#fff; border:1px solid #ddd; color:var(--go2m-text)`, leading `map` 16px icon (mock B). Label: `{{ view() === 'list' ? 'Map' : 'List' }}` → calls `setView(view() === 'list' ? 'map' : 'list')` (existing, test-locked), `aria-controls="map"`, `[attr.aria-expanded]="view() === 'map'"`.
- `.map-container`: `isolation: isolate` **stays** (Leaflet pane z-index containment). List mode: `display:none` via existing `.hidden` (Leaflet sizing handled by existing `refreshMapSize()` on toggle — untouched). Map mode exact CSS:
  ```scss
  .page.map-view {
    > :not(.map-container) > * { display: none; }   // hides rail/shelf/offers/grid/footer & states
    .map-container { margin: 0; border-radius: 0;
      height: 100%; min-height: 100%; }              // fills ion-content between header & tab bar
  }
  ```
  In list mode (no `.map-view`), keep the inline container never-rendered anyway (`v-if`-free, `.hidden`), but give it `height: 38vh; min-height: 260px` (phone media: 32vh/230px as today) so a `recenter()` mid-list can flip it visible safely. Map-mode internal buttons (layers, recenter) keep existing positioned CSS.
- Pill must not cover refresher/scroll — fine, `slot="fixed"` floats.

## 11. States
- **Loading (customer)**: skeletons, not the full-screen loader. Show rail normally + `@if (loading())` block: `.hshelf` with 5 `.tile-card.skel` (`.skel-photo` = same aspect/radii via the shared `.tile-photo` classes + `shimmer` keyframes if already exist — otherwise plain `background: var(--go2m-surface-2)`) and `.all-grid` with 4 skeleton cards (photo box + 2 text bars 12px/8px, radii from tokens). Owner panel keeps `app-loader inline`. Both themes inherit token colours.
- **Empty** (`shown().length === 0`): keep current copy + `Clear filters` text-button (`.link-btn`) — styled with token colours, min-height 44px, both palettes fine via muted token.
- **Error**: `.empty` with the existing strings; refresher stays the retry path (no new button).
- **Owner preview**: `#card` compact with `preview: true` renders like a normal customer card (no badges; preview flagged by the local `Preview` pill on the **large** template only — keep).
- **Owner page** (`isOwner()`): no rail, no shelf, no offers, no grid; keeps owner panel, actions, preview section, map container + pill (owner map still shows their listing's pin), footer.

## 12. Footer & keyboard focus
- `.footer-band`: keep CTA (`decideCompleted` gate) + `{{ shown().length }} places · updated just now`, restyled only: drop the 2px `.footer-rule`, top `1px solid var(--go2m-hairline)`, padding `16px 0 8px`; CTA `13px/800` red `min-height:44px`; count `10px`→`11px` muted tabular.
- Focus ring: extend the existing `:focus-visible { outline: 2px solid var(--ion-color-primary); outline-offset: 2px }` list to: `.crail-item`, `.sec-see`, `.map-fab`, `.tile-open`, `.fav-btn`, `.offer-tile`, `.link-btn`, `.footer-cta`. Keyboard scroll of rail/hshelf: clickable children are tabbable → scroll reachable via focus; add `tabindex="0"` is unnecessary (skip).

## 13. A11y summary (numbers measured)
- Search pill: whole 44px pill is the searchbar target. Filter 44px, hearts 44px, rail ≥56px, `sec-see` 44 px hit, map fab 44px, footer CTA 44px.
- White-on-red pairs: `#da291c`/white = **4.87:1**; `#f2544a`/white = **3.3:1** → pin dark red surfaces to `--go2m-red-solid`. `#da291c` text on white = 4.87:1; `#f2544a` text in dark on `#121212` = 5.6:1; red text on `#121212` with `#da291c` = 3.8:1 — banned.
- Known sub-AA label (mock-approved): active dark rail tile label `#da291c` on `#2a1211` ≈3.6:1 @10px — mitigation: 700 weight; fallback white if rejected in review.
- `aria-live="polite"` on `.sec-count`; `aria-pressed` on rail; `aria-expanded`+`aria-controls` on map fab; hearts labelled Save/Remove; rail items labelled by icon+text content.
- Contrast pairs verified: muted `#717171` on #fff 4.9:1, `#b3b3b3` on #121212 8.9:1, closed `#6e6e74` 5.1:1 / `#8a8a90` 5.1:1, white on `#000` pill 21:1.

## 14. TS contract (`home.page.ts`)
Keep: `sections`, `promoted`, `pick`, `openCount`, `shown`, `hasFilters`, `own*`/owner signals, view/filters/search/fav logic, map methods, `setView`, `toggleCraving`, `formatDistance`, initial helpers.
Delete: **`feed()` computed — deleted, not repurposed** (shelf=`sections()[0]`, grid=`shown()`; both cover the page; offers use `promoted()` directly).
Add (tiny): `readonly cravingIcon = CRAVING_ICON`; import+`addIcons({ ...existing, ...FOOD_ICONS })`; `ViewChild('content')` + `scrollToAll()` (~5 lines); `ViewChild('allPlaces')` ref. No other TS changes, no services/routes, no new deps.

## 15. Test impact (`home.page.spec.ts`) — keep every behaviour assertion, change nothing weaker
- **Breaks**: `splices offers into the numbered feed…` — `page.feed()` gone. Replace title/shape only: assert `promoted().map(p=>p.id)` contains `'a'` with zero `promo`-less entries, then `role.set('restaurant')` → `promoted()` still computed but `pick()` null (feed assertions drop; owner visibility is template-level).
- **Survive untouched**: view default/`setView` (new fab calls the same method), craving+budget, distance/openNow, radius stops, rating/menu search, sections grouping, `pick()` lead test (pick is no longer *rendered* — the lead band is not in either frame — but the computed + test stay), `openCount`.
- **Worth adding**: `sections()[0].places` never contains `promoted`-only filter side effects? (no) — instead: (1) `shown().length` = full list unfiltered → grid shows every place; (2) `toggleCraving` flips `aria-pressed` source data (`activeCravings()`), asserted via `sections()[0].title === 'Recommended for you'` (already covered).

## 16. Removal list (B2 poster artifacts → gone)
`.lead-band`, `.lead-eyebrow/name/meta/promo`; `.chips`, `.chip`; `.feed-section`, `.feed-head`, `.feed-no`, `.feed-label`, `.feed-rule`, `.feed-count`; `.map-bar`, `.map-bar-stats`, `.map-toggle` (replaced by `.map-fab`); `.place-tile.wide` + all `wide` caption-over-photo rules (numbered eyebrows, wide tiles, caption-on-scrim); old `.fav-btn` disc (`#fff` disc + its `:host-context(.ion-palette-dark)` override); `.tile-photo` `background:#111`; `.tile-name` fixed 30px (→ two-line reserve). Mark `.tile-name` clamp/height change and `search-btn` old shadow rule deletions in the same commit. Surviving computeds named in §14.

## 17. Decisions the mock didn't cover (and for QA to check)
1. Gutters standardised to `--go2m-gutter` 16px (mock mixed 12/14/24).
2. Search: A's icon-only header **not** adopted — field stays in both themes (core feature, per owner). A red circle is decorative span (live search needs no submit; avoids a 26px sub-44px tap target).
3. Placeholder `#8a8a8e` → `#717171` (AA); placeholder-init tile spec invented (mock had none).
4. Card name **2-line clamp** (task) where mock had 1-line ellipsis, with fixed reserve so shelf/grid rows stay aligned.
5. Name→meta: promo = red **text** light / red **chip** dark (mock `.aChip`), `New` when rating absent, photo grayscale when closed — replacing the old poster `open-dot`.
6. Dark rail active label sits at ~3.6:1 on `#2a1211` (mock-approved, flagged; white fallback ready).
7. `pick()` computed survives but the lead band renders nowhere (frames have no hero) — kept only so its test and future use stay valid; flag to owner if they want it rendered.
8. Owners keep map + fab (frames are customer-only); shelf/offers/grid exclusions honoured via `isOwner()` guards already required by `sections()`/`pick()`.
9. Map fab offsets (86px phone / 92px ≥768) derived from the real tab bar (58px+16px lift phone, 64px+16px ≥768) — mock's 66px assumed a 56px bar docked at 0.
10. Dark offers = stacked full-width cards (mock A), not the mock's single-card sample — `promoted()` of arbitrary length; light stays two-per-row.

## 18. Mock vs real app frictions
- **Tab bar**: frames' 56px docked bar is ignored; real bar is floating (58/64px + 16px), so fab offsets recomputed (§10) and `.tab-bottom-spacer` must stay with min-height ≥ 74px phone / 96px desktop.
- **Header controls**: real header has extra **messages** button and **filter** control (absent in frames) — both kept; bell keeps a numeric count (mock is a bare dot).
- **375px**: meaty real content — 187px-wide grid photos vs mock's ~165px hold both ratios fine; rail labels like "Rice Meals" overflow their 56/64px tile → `white-space:nowrap` + ellipsis on the span, not the tile.
- **ion-searchbar internals** need the variable overrides listed in §3; a raw `<input>` swap is out of scope.
