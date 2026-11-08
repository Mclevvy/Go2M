import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, ElementRef, inject, NgZone, signal, ViewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  IonHeader, IonToolbar, IonTitle, IonContent, IonSearchbar, IonLabel, IonSegment,
  IonSegmentButton, IonButton, IonButtons, IonIcon, IonSelect, IonModal, IonRange,
  IonSelectOption, IonToggle, IonRefresher, IonRefresherContent, IonSpinner, type RefresherEventDetail,
} from '@ionic/angular';
import { addIcons } from 'ionicons';
import {
  cafeOutline, chatbubbleEllipsesOutline, fastFoodOutline, fishOutline, heart, heartOutline,
  iceCreamOutline, layersOutline, leafOutline, locate, notificationsOutline,
  optionsOutline, pizzaOutline, restaurantOutline, searchOutline, star, starOutline,
  ticketOutline, timeOutline,
} from 'ionicons/icons';
import * as L from 'leaflet';

import { Coords, CRAVING_ICON, CRAVINGS, MenuItem, Place } from '../models/place.model';
import { FOOD_ICONS } from '../icons/food.icons';
import { LoaderComponent } from '../components/loader/loader.component';
import { LocationService, DEFAULT_CENTER } from '../services/location.service';
import { RestaurantService } from '../services/restaurant.service';
import { AnalyticsService, OwnerStats } from '../services/analytics.service';
import { AuthService } from '../services/auth.service';
import { UserDataService } from '../services/user-data.service';
import { NotificationService } from '../services/notification.service';
import { formatDistance } from '../services/geo.util';

type SortKey = 'distance' | 'rating' | 'newest' | 'price';
type ViewKey = 'map' | 'list';

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  styleUrls: ['home.page.scss'],
  imports: [
    NgTemplateOutlet,
    IonHeader, IonToolbar, IonTitle, IonContent, IonSearchbar, IonLabel, IonSegment,
    IonSegmentButton, IonButton, IonButtons, IonIcon, IonSelect, IonModal, IonRange,
    IonSelectOption, IonToggle, IonRefresher, IonRefresherContent, IonSpinner, LoaderComponent,
  ],
})
export class HomePage {
  @ViewChild('mapEl', { static: false }) mapEl?: ElementRef<HTMLDivElement>;
  @ViewChild('allPlaces') allPlacesRef?: ElementRef<HTMLElement>;

  private map?: L.Map;
  private youMarker?: L.CircleMarker;
  private markers = L.layerGroup();
  private streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });
  private satelliteLayer = L.tileLayer(
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics',
    },
  );

  readonly center = signal<Coords | null>(null);
  readonly allPlaces = signal<Place[]>([]);
  readonly shown = signal<Place[]>([]);

  readonly cravings = CRAVINGS;
  readonly cravingIcon = CRAVING_ICON;
  readonly activeCravings = signal<ReadonlySet<string>>(new Set());
  readonly maxPrice = signal(0); // 0 = any
  readonly maxDistance = signal(0); // metres, 0 = any
  /** Marketplace radius stops (metres); index 0 = Any. */
  readonly distStops = [0, 1000, 3000, 5000, 10000, 20000, 30000];
  readonly distIndex = computed(() => {
    const i = this.distStops.indexOf(this.maxDistance());
    return i < 0 ? 0 : i;
  });
  readonly distLabel = computed(() =>
    this.maxDistance() === 0 ? 'Any distance' : `Within ${this.maxDistance() / 1000} km`);
  readonly openOnly = signal(false);
  readonly sort = signal<SortKey>('distance');
  readonly view = signal<ViewKey>('list');
  /** Base map style. Satellite uses free Esri World Imagery (no key needed). */
  readonly mapStyle = signal<'streets' | 'satellite'>('satellite');
  readonly filtersOpen = signal(false);
  readonly term = signal('');
  readonly loading = signal(true);
  /** True while a locate tap is still waiting on a fresh OS fix. */
  readonly locating = signal(false);
  readonly error = signal('');
  readonly foodMatches = signal<ReadonlySet<string>>(new Set());
  readonly menus = signal<Record<string, MenuItem[]>>({});

  readonly formatDistance = formatDistance;
  readonly auth = inject(AuthService);
  readonly userData = inject(UserDataService);
  readonly notifications = inject(NotificationService);

  private welcomed = false;
  /** Bumped on each refresh so a stale getNearby() response is dropped. */
  private refreshSeq = 0;

  private loc = inject(LocationService);
  private restaurants = inject(RestaurantService);
  private analytics = inject(AnalyticsService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private zone = inject(NgZone);

  /** Owner-created promotions among the current results. */
  readonly promoted = computed(() => this.shown().filter(p => !!p.promo));

  /** Discover shows an owner home when signed in as a restaurant. */
  readonly isOwner = computed(() => this.auth.role() === 'restaurant');
  /** The owner's own listing (docToPlace already resolves hours + manual close). */
  readonly ownerPlace = signal<Place | null>(null);
  readonly ownerStats = signal<OwnerStats | null>(null);
  readonly ownerLoading = signal(false);
  readonly ownerError = signal('');
  /** Today is the last entry of the gap-filled views7 window. */
  readonly ownerViewsToday = computed(() => {
    const v = this.ownerStats()?.views7 ?? [];
    return v.length ? v[v.length - 1].count : 0;
  });
  /** First incomplete profile check + the dashboard section that fixes it. */
  readonly ownerTodo = computed<{ label: string; section: string } | null>(() => {
    const c = this.ownerStats()?.completeness;
    const item = c?.items.find(i => !i.done);
    if (!c || c.done >= c.total || !item) return null;
    return { label: item.label, section: this.sectionForLabel(item.label) };
  });

  /** Home sections only make sense when nothing is filtered. */
  readonly sections = computed<{ title: string; icon: string; places: Place[] }[]>(() => {
    const list = this.shown();
    if (list.length < 2) return [];
    if (this.term() || this.maxDistance() > 0 || this.openOnly()) return [];

    // Picking cravings is the only personal signal available without saved
    // preferences, so the filtered picks themselves are the recommendation.
    if (this.activeCravings().size > 0) {
      return [{ title: 'Recommended for you', icon: 'sparkles-outline', places: list }];
    }

    const groups: { title: string; icon: string; places: Place[] }[] = [];
    const seen = new Set<string>();
    const add = (title: string, icon: string, picks: Place[]) => {
      const fresh = picks.filter(p => !seen.has(p.id));
      fresh.forEach(p => seen.add(p.id));
      if (fresh.length) groups.push({ title, icon, places: fresh });
    };

    add('Open now', 'time-outline', list.filter(p => p.openNow).slice(0, 5));
    add('Popular near you', 'star-outline', list.filter(p => (p.rating ?? 0) > 0).slice(0, 3));
    add('New restaurants', 'flame-outline',
      [...list].filter(p => !!p.createdAt).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0, 3));
    add('All nearby', 'restaurant-outline', list);
    return groups;
  });

  readonly openCount = computed(() => this.shown().filter(p => p.openNow).length);

  constructor() {
    addIcons({
      cafeOutline, chatbubbleEllipsesOutline, fastFoodOutline, fishOutline, heart, heartOutline,
      iceCreamOutline, layersOutline, leafOutline, locate, notificationsOutline,
      optionsOutline, pizzaOutline, restaurantOutline, searchOutline, star, starOutline,
      ticketOutline, timeOutline,
      ...FOOD_ICONS,
    });
  }

  async ionViewDidEnter() {
    await this.userData.load();
    void this.notifications.load();

    // First run for this account: send them through the welcome flow once.
    // When the profile failed to load the flag is unknown, so stay put instead
    // of trapping the user in a flow whose save cannot succeed either.
    // Owners never enter the customer onboarding flow.
    if (this.auth.user() && this.auth.role() !== 'restaurant' && !this.userData.error() && !this.userData.preferences().onboarded && !this.welcomed) {
      this.welcomed = true;
      await this.router.navigateByUrl('/welcome', { replaceUrl: true });
      return;
    }

    // Discover always opens in a neutral state: white chips, no filters.
    // Saved preferences stay on the profile (Preferences / Decide) and are
    // applied only when the user picks them here. Explicit search (?q=)
    // links still work via readQueryTerm below.
    this.readQueryTerm();

    // Owners get their business panel + preview alongside the map.
    if (this.isOwner()) void this.loadOwner();

    // Ionic caches the page DOM: if the map div was recreated, the old
    // Leaflet instance is bound to a detached node and must be rebuilt.
    const el = this.mapEl?.nativeElement;
    if (this.map && el && this.map.getContainer() !== el) {
      this.map.remove();
      this.map = undefined;
    }

    if (!this.map) {
      await this.start();
    } else {
      this.map.invalidateSize();
      setTimeout(() => this.map?.invalidateSize(), 200);
      await this.refresh();
    }
  }

  private readQueryTerm() {
    const q = (this.route.snapshot.queryParamMap.get('q') ?? '').trim().toLowerCase();
    if (q.length < 2) return;
    this.term.set(q);
    this.applyFilters();
    void this.searchFood(q);
  }

  onSearchCommit() {
    void this.userData.addSearch(this.term());
  }

  private async start() {
    try {
      const el = this.mapEl?.nativeElement;
      if (!el) {
        this.error.set('Map view is not ready yet.');
        this.loading.set(false);
        await this.refresh();
        return;
      }

      // Paint before asking the OS for a fix: the permission dialog can take
      // seconds to answer, and no dialog appears at all while Location is
      // switched off — waiting on it left the map blank.
      const center = this.center() ?? DEFAULT_CENTER;
      this.center.set(center);

      // Ionic keeps the page cached: never create a second Leaflet instance
      // on the same div (it throws "Map container is already initialized").
      if (!this.map) {
        this.map = L.map(el, { zoomControl: true }).setView([center.lat, center.lng], 15);
        // The "Leaflet" prefix is optional; the © OpenStreetMap credit below it
        // is required by the OSM tile license, so it stays (styled subtly).
        this.map.attributionControl.setPrefix(false);
        this.satelliteLayer.addTo(this.map);

        this.markers.addTo(this.map);
        this.youMarker = L.circleMarker([center.lat, center.lng], {
          radius: 8, color: '#fff', weight: 3, fillColor: '#3880ff', fillOpacity: 1,
        }).addTo(this.map);
        this.markFix(center);
      } else {
        this.map.setView([center.lat, center.lng], 15);
        this.markFix(center);
      }

      void this.locateMe();
      await this.refresh();
    } catch {
      this.error.set('Could not start the map. Showing the list instead.');
      this.view.set('list');
    } finally {
      this.loading.set(false);
      // Leaflet measures its container on init; Ionic's enter animation
      // leaves it at 0px unless we invalidate twice.
      setTimeout(() => this.map?.invalidateSize(), 100);
      setTimeout(() => this.map?.invalidateSize(), 400);
    }
  }

  /** Moves the provisional centre onto the real fix once the OS answers. */
  private async locateMe() {
    const center = await this.loc.getPosition();
    this.center.set(center);
    this.map?.setView([center.lat, center.lng], 15);
    this.markFix(center);
    await this.refresh();
    if (center.fallback && !this.error()) {
      this.error.set('Showing Calapan. No location fix yet — check Location access, then tap locate.');
    }
  }

  /** The dot is only called "You are here" once a real fix backs it. */
  private markFix(center: Coords) {
    if (!this.youMarker) return;
    this.youMarker.setLatLng([center.lat, center.lng]);
    if (center.fallback) {
      // No fix: keep the dot out of sight rather than parking a fake "you"
      // dot on the fallback centre.
      this.youMarker.unbindTooltip();
      this.youMarker.setStyle({ opacity: 0, fillOpacity: 0 });
    } else {
      this.youMarker.setStyle({ opacity: 1, fillOpacity: 1 });
      this.youMarker.bindTooltip('You are here');
    }
  }

  /** Pull to refresh. The spinner is always dismissed, even if the load fails. */
  async doRefresh(event: CustomEvent<RefresherEventDetail>) {
    try {
      await this.refresh();
    } finally {
      await (event.target as unknown as IonRefresher | null)?.complete();
    }
  }

  private async refresh() {
    const center = this.center();
    if (center) {
      // Two refreshes can be in flight (the provisional centre, then the real
      // fix), so a slow response from the earlier one must not win.
      const seq = ++this.refreshSeq;
      try {
        const places = await this.restaurants.getNearby(center, 30000);
        if (seq !== this.refreshSeq) return;
        this.allPlaces.set(places);
        this.error.set('');
      } catch {
        if (seq !== this.refreshSeq) return;
        this.error.set('Could not load restaurants. Check your connection.');
      }
      this.applyFilters();
    }
    if (this.isOwner()) void this.loadOwner();
  }

  onSearch(ev: any) {
    const value = (ev.target.value || '').toLowerCase().trim();
    this.term.set(value);
    this.applyFilters();
    void this.searchFood(value);
  }

  private async searchFood(term: string) {
    if (term.length < 2) {
      this.foodMatches.set(new Set());
      return;
    }
    const ids = this.allPlaces().slice(0, 40).map(p => p.id);
    if (!ids.length) return;
    try {
      const menus = await this.restaurants.getMenus(ids);
      if (term !== this.term()) return;
      this.menus.set(menus);
      const hits = new Set<string>();
      for (const [id, items] of Object.entries(menus)) {
        if (items.some(i =>
          i.name.toLowerCase().includes(term) ||
          i.description.toLowerCase().includes(term) ||
          i.category.toLowerCase().includes(term))) {
          hits.add(id);
        }
      }
      this.foodMatches.set(hits);
      this.applyFilters();
    } catch {
      if (term !== this.term()) return;
      this.foodMatches.set(new Set());
    }
  }

  toggleCraving(c: string) {
    const next = new Set(this.activeCravings());
    next.has(c) ? next.delete(c) : next.add(c);
    this.activeCravings.set(next);
    this.applyFilters();
  }

  onBudget(ev: any) {
    this.maxPrice.set(Number(ev.detail.value));
    this.applyFilters();
  }

  onRadiusInput(ev: any) {
    const raw = ev?.detail?.value;
    const n = Array.isArray(raw) ? raw[0] : Number(raw);
    const idx = Math.min(this.distStops.length - 1, Math.max(0, Math.round(n || 0)));
    this.maxDistance.set(this.distStops[idx]);
    this.applyFilters();
  }

  onOpenOnly(ev: any) {
    this.openOnly.set(!!ev.detail.checked);
    this.applyFilters();
  }

  setSort(ev: any) {
    this.sort.set(ev.detail.value as SortKey);
    this.applyFilters();
  }

  setView(ev: any) {
    const next = (ev?.detail?.value ?? ev) as ViewKey;
    if (next !== 'map' && next !== 'list') return;
    if (next === this.view()) return;
    this.view.set(next);
    this.refreshMapSize();
  }

  openFilters() {
    this.filtersOpen.set(true);
  }

  /** Shelf "See all": no anchor in the DOM (owner/filtered states) does nothing. */
  scrollToAll() {
    this.allPlacesRef?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  closeFilters() {
    this.filtersOpen.set(false);
  }

  private refreshMapSize() {
    // The map div is display:none in list mode, so Leaflet reports 0px
    // until it becomes visible again. Invalidate twice to be safe.
    setTimeout(() => this.map?.invalidateSize(), 60);
    setTimeout(() => this.map?.invalidateSize(), 300);
  }

  clearFilters() {
    this.term.set('');
    this.activeCravings.set(new Set());
    this.maxPrice.set(0);
    this.maxDistance.set(0);
    this.openOnly.set(false);
    this.foodMatches.set(new Set());
    this.applyFilters();
  }

  hasFilters() {
    return !!this.term() || this.activeCravings().size > 0 || this.maxPrice() > 0
      || this.maxDistance() > 0 || this.openOnly();
  }

  async recenter() {
    if (!this.map) return;
    if (this.view() !== 'map') this.view.set('map');
    this.refreshMapSize();
    // Snap to the last known centre first: a fix can take 30s on a device
    // with no GPS, and a button that sits still that long reads as dead.
    const known = this.center();
    if (known) this.map.setView([known.lat, known.lng], 15);
    if (this.locating()) return;
    // Ask the OS again on purpose: this is the user action that may produce
    // the permission dialog when it was dismissed or never shown.
    this.locating.set(true);
    try {
      await this.locateMe();
    } finally {
      this.locating.set(false);
    }
  }

  toggleMapStyle() {
    if (!this.map) return;
    if (this.mapStyle() === 'streets') {
      this.map.removeLayer(this.streetLayer);
      this.satelliteLayer.addTo(this.map);
      this.mapStyle.set('satellite');
    } else {
      this.map.removeLayer(this.satelliteLayer);
      this.streetLayer.addTo(this.map);
      this.mapStyle.set('streets');
    }
  }

  open(p: Place) {
    this.zone.run(() => this.router.navigate(['/place', p.id]));
  }

  /** Airbnb-style wishlist heart on the card photo. */
  isFav(p: Place) {
    return this.userData.isFavorite(p.id);
  }

  toggleFav(ev: Event, p: Place) {
    ev.stopPropagation();
    void this.userData.toggleFavorite(p);
  }

  go(path: string) {
    this.router.navigateByUrl(path);
  }

  /** Owner listing + stats for the "Your business today" panel. No writes. */
  private async loadOwner() {
    const uid = this.auth.user()?.uid;
    if (!uid) {
      this.ownerError.set('Sign in to see your business.');
      return;
    }
    if (this.ownerLoading()) return;
    this.ownerLoading.set(true);
    this.ownerError.set('');
    try {
      const place = await this.restaurants.getById(uid);
      if (this.auth.user()?.uid !== uid) return; // signed out/switched mid-load
      this.ownerPlace.set(place);
      if (place) {
        const menu = await this.restaurants.getMenu(uid).catch(() => [] as MenuItem[]);
        const stats = await this.analytics.stats(uid, menu, place).catch(() => null);
        if (this.auth.user()?.uid !== uid) return;
        this.ownerStats.set(stats);
      } else {
        this.ownerStats.set(null);
      }
    } catch {
      if (this.auth.user()?.uid === uid) {
        this.ownerError.set('Could not load your business. Check your connection.');
      }
    } finally {
      this.ownerLoading.set(false);
    }
  }

  /** Completeness label → dashboard deep-link section ('' = admin-owned, no anchor). */
  sectionForLabel(label: string): string {
    if (label === 'At least 3 menu items') return 'section-menu';
    if (label === 'Opening hours set') return 'section-hours';
    if (label === 'A promotion running') return 'section-promotions';
    if (label === 'Verified by Go2M') return '';
    return 'section-details';
  }

  todoLink(): string {
    const t = this.ownerTodo();
    return t && t.section ? `/tabs/manage?section=${t.section}` : '/tabs/manage';
  }

  private applyFilters() {
    const t = this.term();
    const maxPrice = this.maxPrice();
    const active = this.activeCravings();
    const maxD = this.maxDistance();
    const openOnly = this.openOnly();
    const food = this.foodMatches();

    const list = this.allPlaces()
      .filter(p => maxPrice === 0 || p.priceLevel <= maxPrice)
      .filter(p => active.size === 0 || p.tags.some(x => active.has(x)))
      .filter(p => maxD === 0 || p.distanceM <= maxD)
      .filter(p => !openOnly || p.openNow)
      .filter(p => !t || p.name.toLowerCase().includes(t)
        || p.tags.some(x => x.toLowerCase().includes(t))
        || food.has(p.id));

    const by = this.sort();
    list.sort((a, b) => {
      if (by === 'rating') return (b.rating ?? 0) - (a.rating ?? 0)
        || (b.ratingCount ?? 0) - (a.ratingCount ?? 0) || a.distanceM - b.distanceM;
      if (by === 'newest') return (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.distanceM - b.distanceM;
      if (by === 'price') return a.priceLevel - b.priceLevel || a.distanceM - b.distanceM;
      return a.distanceM - b.distanceM;
    });

    this.shown.set(list);
    this.drawMarkers();
  }

  private drawMarkers() {
    if (!this.map) return;
    this.markers.clearLayers();
    for (const p of this.shown()) {
      const logo = (p.logo || '').replace(/["<>]/g, '');
      const html = logo
        ? `<div class="go2m-pin"><span class="go2m-pin-fallback">${this.initialHtml(p.name)}</span>` +
          `<img src="${logo}" alt="" loading="lazy" onerror="this.remove()" /></div>`
        : `<div class="go2m-pin no-photo"><span>${this.initialHtml(p.name)}</span></div>`;
      const icon = L.divIcon({
        className: '',
        html,
        iconSize: [30, 30],
        iconAnchor: [15, 15],
      });
      // A string tooltip is inserted as innerHTML, so owner-controlled names would
      // run as markup. Passing a text node makes the browser treat it as text.
      const tip = document.createElement('span');
      tip.textContent = p.name;
      L.marker([p.lat, p.lng], { icon })
        .bindTooltip(tip)
        .on('click', () => this.open(p))
        .addTo(this.markers);
    }
  }

  /** Raw initial for {{ }} templates (Angular escapes it). */
  initialOf(name: string) {
    return (name.trim().charAt(0) || 'G').toUpperCase();
  }

  /** Escaped initial for raw Leaflet marker HTML strings. */
  initialHtml(name: string) {
    return this.initialOf(name)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}
