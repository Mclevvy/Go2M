// Seeds 50 restaurant owners + listings + menus from local photo folders (Admin SDKs).
//   node scripts/seed-restaurants.mjs --dry-run [--seed 42]   no writes, prints mapping table
//   node scripts/seed-restaurants.mjs [--seed 42]             live run (needs D:\seed-keys\)
//   node scripts/seed-restaurants.mjs --verify                 checks counts, radius, photo URLs
// Keys (live/verify only): D:\seed-keys\ with a Firebase service-account *.json
// and the Supabase service_role key in *.txt or .env (SUPABASE_SERVICE_ROLE_KEY=...).
import { randomInt } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const ARGS = process.argv.slice(2);
const DRY = ARGS.includes('--dry-run');
const VERIFY = ARGS.includes('--verify');
const ADD_DISHES = ARGS.includes('--add-dishes');
const RETAG = ARGS.includes('--retag');
const DISH_TARGET = 31; // 1 signature dish + 30 random
const COUNT = Number((ARGS[ARGS.indexOf('--count') + 1] ?? '50')) || 50;
const SEED = Number((ARGS[ARGS.indexOf('--seed') + 1] ?? '42')) || 42;
const CENTER = { lat: 13.157483, lng: 121.186686 };
const RADIUS_M = 10_000;
const KEYS_DIR = 'D:/seed-keys';
const UFS_DIR = 'D:/ufs-recipes-photos';
const LOGO_DIR = 'D:/culinary-logos';
const COVER_DIR = 'D:/restaurant-covers';
const SUPABASE_URL = 'https://uehhmoxxzdnyorgibwva.supabase.co';
const SUPABASE_BUCKET = 'go2m-photos';
const CRED_PATH = new URL('./seed-restaurants.credentials.json', import.meta.url);
const NAMES = JSON.parse(readFileSync(new URL('./logo-names.json', import.meta.url), 'utf8'));
const CRAVINGS = ['Filipino', 'Chicken', 'Burgers', 'Pizza', 'Noodles', 'Rice Meals', 'Steak', 'Seafood', 'Coffee', 'Drinks', 'Dessert', 'Grill', 'Healthy'];

// mulberry32 — deterministic so reruns map the same dish/logo/cover/coords.
function rng32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Standard base32 geohash, precision 10 — same output as geofire-common, so
// getNearby() bounds queries match these listings.
const B32 = '0123456789bcdefghjkmnpqrstuvwxyz';
function geohash(lat, lng, precision = 10) {
  let out = '', minLa = -90, maxLa = 90, minLn = -180, maxLn = 180, even = true, bits = 0, ch = 0;
  while (out.length < precision) {
    if (even) {
      const mid = (minLn + maxLn) / 2;
      if (lng >= mid) { ch = (ch << 1) | 1; minLn = mid; } else { ch <<= 1; maxLn = mid; }
    } else {
      const mid = (minLa + maxLa) / 2;
      if (lat >= mid) { ch = (ch << 1) | 1; minLa = mid; } else { ch <<= 1; maxLa = mid; }
    }
    even = !even;
    if (++bits === 5) { out += B32[ch]; bits = 0; ch = 0; }
  }
  return out;
}

function pointWithin(center, radiusM, rng) {
  const r = radiusM * Math.sqrt(rng());
  const t = rng() * 2 * Math.PI;
  const lat = center.lat + (r * Math.sin(t)) / 111320;
  const lng = center.lng + (r * Math.cos(t)) / (111320 * Math.cos(center.lat * Math.PI / 180));
  return { lat, lng, distM: Math.round(r) };
}

function haversineM(a, b) {
  const R = 6371000, dLa = (b.lat - a.lat) * Math.PI / 180, dLo = (b.lng - a.lng) * Math.PI / 180;
  const s = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function categoryFor(title) {
  const t = title.toLowerCase();
  if (/burger|slider/.test(t)) return 'Burgers';
  if (/chicken|inasal|wings|galantina|lechon manok/.test(t)) return 'Chicken';
  if (/coffee|slush|milktea|milk tea|juice|lemonade|shake|latte/.test(t)) return 'Drinks';
  if (/cake|ice cream|tiramisu|pandesal|cookie|brownie|pastry|butchi|dessert/.test(t)) return 'Desserts';
  return 'Meals';
}

// Deterministic mapping shared by dry-run and live — the table you approve is
// exactly what gets written.
function buildMapping() {
  const rng = rng32(SEED);
  const manifest = JSON.parse(readFileSync(`${UFS_DIR}/manifest.json`, 'utf8'));
  const dishes = [...manifest].sort(() => rng() - 0.5).slice(0, COUNT);
  const covers = readdirSync(COVER_DIR).filter((f) => f.endsWith('.jpg')).sort().slice(0, COUNT);
  return dishes.map((dish, i) => {
    const n = String(i + 1).padStart(2, '0');
    const logoFile = `${n}-culinary-logo-${i + 1}.jpg`;
    const dishTitle = dish.title;
    // ponytail: dish-derived fallback only for emblem logos with no readable text.
    const name = (NAMES[logoFile] || `${dishTitle} House`).slice(0, 120);
    const { lat, lng, distM } = pointWithin(CENTER, RADIUS_M, rng);
    const email = `resto-${n}-${Math.floor(rng() * 36 ** 6).toString(36).padStart(6, '0')}@go2m.seed`;
    const tags = [...CRAVINGS].sort(() => rng() - 0.5).slice(0, 2);
    return {
      index: i + 1, name, dishTitle, dishFile: dish.file, logoFile, coverFile: covers[i],
      lat, lng, distM, email,
      price: 80 + Math.floor(rng() * 74) * 5,
      priceLevel: 1 + Math.floor(rng() * 3),
      tags, category: categoryFor(dishTitle),
      address: `${100 + i * 7} Rizal Ave, Oriental Mindoro`,
      contact: `09${String(100000000 + Math.floor(rng() * 899999999))}`,
    };
  });
}

// Deterministic dish sampling shared by dishes dry-run and live: per-restaurant
// rng so the preview table matches exactly what gets written.
function sampleDishes(manifest, excludeTitles, count, seed) {
  const r = rng32(seed);
  return [...manifest].filter((d) => !excludeTitles.has(d.title)).sort(() => r() - 0.5).slice(0, count);
}

if (DRY && ADD_DISHES) {
  const manifest = JSON.parse(readFileSync(`${UFS_DIR}/manifest.json`, 'utf8'));
  let total = 0;
  const rows = buildMapping();
  for (const m of rows) {
    const picks = sampleDishes(manifest, new Set([m.dishTitle]), DISH_TARGET - 1, SEED * 1000 + m.index);
    total += picks.length;
    if (m.index <= 3) console.log(`row ${m.index} ${m.name}: +${picks.length} e.g. ${picks.slice(0, 3).map((d) => d.title).join(' / ')}`);
  }
  console.log(`\n+${total} dishes across ${rows.length} restaurants (target ${DISH_TARGET}/menu)`);
  process.exit(0);
}

function findKeys() {
  const files = existsSync(KEYS_DIR) ? readdirSync(KEYS_DIR) : [];
  const svc = files.map((f) => `${KEYS_DIR}/${f}`).find((p) => {
    try {
      const j = JSON.parse(readFileSync(p, 'utf8'));
      return j.client_email && j.private_key;
    } catch { return false; }
  });
  let serviceRole = null;
  for (const f of files) {
    const text = readFileSync(`${KEYS_DIR}/${f}`, 'utf8');
    const m = text.match(/SUPABASE_SERVICE_ROLE_KEY\s*=\s*(\S+)/) || text.match(/^(sb_secret_\S+|eyJ\S+)$/m);
    if (m) { serviceRole = (m[1] ?? m[0]).trim(); break; }
  }
  if (!svc) throw new Error(`no Firebase service-account JSON in ${KEYS_DIR}`);
  if (!serviceRole) throw new Error(`no Supabase service_role key in ${KEYS_DIR} (*.txt or .env with SUPABASE_SERVICE_ROLE_KEY=...)`);
  return { svc, serviceRole };
}

async function sbUpload(serviceRole, bytes, destPath) {
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${SUPABASE_BUCKET}/${destPath}`, {
    method: 'POST',
    // x-upsert: the seeded object paths are fixed, so a rerun must replace the
    // existing object instead of failing with Supabase's 409 Duplicate.
    headers: { apikey: serviceRole, authorization: `Bearer ${serviceRole}`, 'content-type': 'image/jpeg', 'x-upsert': 'true' },
    body: bytes,
  });
  if (!res.ok) throw new Error(`supabase upload ${destPath}: ${res.status} ${(await res.text()).slice(0, 160)}`);
  return `${SUPABASE_URL}/storage/v1/object/public/${SUPABASE_BUCKET}/${destPath}`;
}

const mapping = buildMapping();

if (DRY && !ADD_DISHES && !RETAG) {
  console.log('row | email | restaurant name (* = dish fallback) | dish | dist | price');
  for (const m of mapping) {
    const fallback = NAMES[m.logoFile] ? '' : ' *';
    console.log(`${m.index} | ${m.email} | ${m.name}${fallback} | ${m.dishTitle} | ${m.distM}m | P${m.price}`);
  }
  console.log(`\n${mapping.length} rows, all <= ${RADIUS_M}m: ${mapping.every((m) => m.distM <= RADIUS_M)}`);
  process.exit(0);
}

// Live + verify share admin init (createRequire: firebase-admin is CJS and the
// dynamic ESM import does not expose admin.credential in v14).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const admin = require('firebase-admin');
const { svc, serviceRole } = findKeys();
const app = admin.initializeApp({ credential: admin.cert(JSON.parse(readFileSync(svc, 'utf8'))) });
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const auth = getAuth(app);
const db = getFirestore(app);

if (ADD_DISHES) {
  const creds = JSON.parse(readFileSync(CRED_PATH, 'utf8'));
  const manifest = JSON.parse(readFileSync(`${UFS_DIR}/manifest.json`, 'utf8'));
  const rPrice = rng32(SEED + 7);
  let addedTotal = 0;
  const failures = [];
  for (const c of creds.owners) {
    try {
      const menuRef = db.collection(`restaurants/${c.uid}/menu`);
      const existing = await menuRef.get();
      const need = DISH_TARGET - existing.size;
      if (need <= 0) {
        console.log(`row ${c.index}: already ${existing.size}, skipped`);
        continue;
      }
      const haveNames = new Set(existing.docs.map((d) => d.data().name));
      const picks = sampleDishes(manifest, haveNames, need, SEED * 1000 + c.index);
      let n = 0;
      for (const d of picks) {
        const photo = await sbUpload(serviceRole, readFileSync(`${UFS_DIR}/${d.file}`), `restaurants/${c.uid}/menu/seed-dish-${existing.size + n + 1}.jpg`);
        await menuRef.add({
          name: d.title,
          description: `${d.title} at ${c.name}.`,
          price: 80 + Math.floor(rPrice() * 74) * 5,
          category: categoryFor(d.title),
          available: true,
          photo,
        });
        n++;
      }
      addedTotal += n;
      console.log(`row ${c.index}: +${n} dishes (${c.name})`);
    } catch (e) {
      failures.push({ row: c.index, error: String(e).slice(0, 200) });
      console.log(`row ${c.index}: FAILED ${String(e).slice(0, 160)}`);
    }
  }
  console.log(`\ndone: +${addedTotal} dishes`);
  if (failures.length) { console.log(JSON.stringify(failures, null, 2)); process.exit(1); }
  process.exit(0);
}

// Scores each menu against the new craving categories and merges the top 2
// hits into the listing tags (cap 6), so the new tiles actually filter.
const RETAG_RULES = [
  ['Sisig', /sisig/i],
  ['BBQ', /bbq|barbecue|barbeque|grill|inasal|skewer|satay|yakitori/i],
  ['Lechon', /lechon|crispy pata|bagnet|kawali|crispy pork|liempo/i],
  ['Silog', /silog|tapa\b|tocino|longganisa|daing|tuyo/i],
  ['Merienda', /cake|ice cream|pandesal|pastry|cookie|turon|halo|kwek|fishball|fries|empanada|siomai|siopao|biko|suman|kakanin|chicharon|chips|quesadilla|nachos/i],
  ['Korean', /korean|samgyup|bibimbap|bulgogi|kimchi|jjigae|galbi|japchae|gochujang/i],
];

if (RETAG) {
  const creds = JSON.parse(readFileSync(CRED_PATH, 'utf8'));
  const manifest = JSON.parse(readFileSync(`${UFS_DIR}/manifest.json`, 'utf8'));
  // Anchor categories with thin pool coverage: back them with a real dish so the
  // tiles never filter empty. Dry-run showed the other four hit everywhere.
  const ANCHORS = [
    ['Korean', /korean|samgyup|bibimbap|bulgogi|kimchi|jjigae|galbi|japchae|gochujang/i],
    ['Silog', /silog|tapa\b|tocino|longganisa|daing|tuyo/i],
  ];
  const pick = (salt, arr) => arr[Math.floor(rng32(salt)() * arr.length)];
  const coverage = Object.fromEntries(RETAG_RULES.map(([c]) => [c, 0]));
  let anchored = 0;
  for (const c of creds.owners) {
    const menuRef = db.collection(`restaurants/${c.uid}/menu`);
    const menu = await menuRef.get();
    const titles = menu.docs.map((d) => d.data().name);
    let n = menu.size;
    if (!DRY) {
      for (let ai = 0; ai < ANCHORS.length; ai++) {
        const [, re] = ANCHORS[ai];
        if (titles.some((t) => re.test(t))) continue;
        const pool = manifest.filter((d) => re.test(d.title) && !titles.includes(d.title));
        if (!pool.length) continue;
        const d = pick(SEED * 2000 + c.index * 10 + ai, pool);
        const photo = await sbUpload(serviceRole, readFileSync(`${UFS_DIR}/${d.file}`), `restaurants/${c.uid}/menu/seed-dish-${++n}.jpg`);
        await menuRef.add({
          name: d.title, description: `${d.title} at ${c.name}.`,
          price: 80 + Math.floor(rng32(SEED + 7 + n)() * 74) * 5,
          category: categoryFor(d.title), available: true, photo,
        });
        titles.push(d.title);
        anchored++;
      }
    }
    const scores = RETAG_RULES.map(([cat, re]) => [cat, titles.filter((t) => re.test(t)).length]);
    // Anchor categories win ties and low scores: their whole point is backing a
    // tile, and a Korean:1 dish still means the restaurant serves Korean.
    const ANCHOR_CATS = new Set(ANCHORS.map(([cat]) => cat));
    const rank = ([cat, s]) => (ANCHOR_CATS.has(cat) ? 1000 : 0) + s;
    const top = scores.filter(([, s]) => s > 0).sort((a, b) => rank(b) - rank(a)).slice(0, 2).map(([cat]) => cat);
    top.forEach((t) => coverage[t]++);
    if (DRY) {
      console.log(`row ${c.index}: +[${top.join(', ') || 'none'}] (${scores.filter(([, s]) => s > 0).map(([cat, s]) => `${cat}:${s}`).join(', ') || 'no hits'})`);
      continue;
    }
    const existing = (await db.doc(`restaurants/${c.uid}`).get()).data()?.tags ?? [];
    const merged = [...new Set([...top, ...existing])].slice(0, 6);
    await db.doc(`restaurants/${c.uid}`).update({ tags: merged });
    console.log(`row ${c.index}: tags [${merged.join(', ')}]`);
  }
  console.log(`\nanchored ${anchored} dishes, coverage:`, JSON.stringify(coverage));
  process.exit(0);
}

if (VERIFY) {
  const creds = JSON.parse(readFileSync(CRED_PATH, 'utf8'));
  const tagCount = {};
  let ok = 0;
  for (const c of creds.owners) {
    const problems = [];
    try { await auth.getUser(c.uid); } catch { problems.push('auth-missing'); }
    const doc = await db.doc(`restaurants/${c.uid}`).get();
    if (!doc.exists) problems.push('listing-missing');
    else {
      const d = doc.data();
      (d.tags ?? []).forEach((t) => { tagCount[t] = (tagCount[t] ?? 0) + 1; });
      if (d.status !== 'approved') problems.push(`status=${d.status}`);
      if (haversineM(CENTER, { lat: d.lat, lng: d.lng }) > RADIUS_M + 1) problems.push('out-of-radius');
    }
    const menu = await db.collection(`restaurants/${c.uid}/menu`).get();
    if (menu.empty) problems.push('menu-empty');
    for (const url of [c.logo, c.coverPhoto, c.dishPhoto]) {
      try {
        const h = await fetch(url, { method: 'HEAD' });
        if (!h.ok) problems.push(`url-${h.status}`);
      } catch { problems.push('url-unreachable'); }
    }
    if (!problems.length) ok++;
    else console.log(`row ${c.index} ${c.email}: ${problems.join(', ')}`);
  }
  console.log(`\nverify: ${ok}/${creds.owners.length} rows clean`);
  console.log('tag coverage:', JSON.stringify(tagCount));
  process.exit(ok === creds.owners.length ? 0 : 1);
}

// ---- live run (additive: reuse existing auth user/listing, never wipe) ----
// A rerun reuses most accounts, whose passwords this run cannot know, so the
// previous credentials file is the only record of them: load it, keep each
// reused account's password, and carry over rows this run does not touch.
const previous = {};
let previousShared = null;
try {
  const prior = JSON.parse(readFileSync(CRED_PATH, 'utf8'));
  previousShared = typeof prior.passwordShared === 'string' ? prior.passwordShared : null;
  for (const o of prior.owners ?? []) {
    if (o?.email) previous[o.email] = o;
  }
} catch (e) {
  // Only a missing file means a first run. A corrupt or unreadable credentials
  // file must stop the run before the rewrite, or the only password record dies.
  if (e?.code !== 'ENOENT') throw e;
}
const pwAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const sharedPw = [...Array(16)].map(() => pwAlphabet[randomInt(pwAlphabet.length)]).join('');
const owners = [];
const failures = [];
for (const m of mapping) {
  try {
    let uid;
    let password;
    try {
      uid = (await auth.getUserByEmail(m.email)).uid;
      // Older files recorded only one top-level passwordShared; it is the best
      // record available for an account reused from such a run.
      password = previous[m.email]?.password ?? previousShared;
      console.log(`row ${m.index}: reuse ${m.email}`);
    } catch {
      uid = (await auth.createUser({ email: m.email, password: sharedPw, displayName: m.name })).uid;
      password = sharedPw;
    }
    await db.doc(`users/${uid}`).set(
      { role: 'restaurant', fullName: m.name, email: m.email, createdAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    const logo = await sbUpload(serviceRole, readFileSync(`${LOGO_DIR}/${m.logoFile}`), `restaurants/${uid}/profile/logo-seed.jpg`);
    const coverPhoto = await sbUpload(serviceRole, readFileSync(`${COVER_DIR}/${m.coverFile}`), `restaurants/${uid}/profile/cover-seed.jpg`);
    const dishPhoto = await sbUpload(serviceRole, readFileSync(`${UFS_DIR}/${m.dishFile}`), `restaurants/${uid}/menu/seed-dish.jpg`);
    const listing = db.doc(`restaurants/${uid}`);
    if (!(await listing.get()).exists) {
      await listing.set({
        name: m.name, address: m.address, contact: m.contact,
        description: `${m.dishTitle}. House special at ${m.name} — served fresh in Oriental Mindoro.`,
        tags: m.tags, priceLevel: m.priceLevel, openNow: true,
        lat: m.lat, lng: m.lng, geohash: geohash(m.lat, m.lng),
        category: m.category, logo, coverPhoto,
        status: 'approved', verified: true,
        createdAt: FieldValue.serverTimestamp(),
      });
      await listing.collection('menu').add({
        name: m.dishTitle,
        description: `Signature ${m.dishTitle.toLowerCase()} from our kitchen.`,
        price: m.price, category: m.category, available: true, photo: dishPhoto,
      });
    } else console.log(`row ${m.index}: listing exists, skipped`);
    owners.push({ ...m, uid, restaurantId: uid, password, logo, coverPhoto, dishPhoto });
    console.log(`row ${m.index}: ok ${m.name} (${m.distM}m)`);
  } catch (e) {
    failures.push({ row: m.index, email: m.email, error: String(e).slice(0, 200) });
    console.log(`row ${m.index}: FAILED ${String(e).slice(0, 160)}`);
  }
}
const saved = owners.map((o) => ({
  ...previous[o.email], ...o, password: o.password ?? previous[o.email]?.password ?? null,
}));
for (const [email, o] of Object.entries(previous)) {
  if (!saved.some((s) => s.email === email)) saved.push(o);
}
// The legacy shared password is kept only while some owner still has no
// per-owner password; once every row carries one, the field is dropped.
const legacyShared = previousShared && saved.some((o) => !o.password) ? previousShared : null;
writeFileSync(CRED_PATH, JSON.stringify({
  generatedAt: new Date().toISOString(), center: CENTER, seed: SEED,
  ...(legacyShared ? { passwordShared: legacyShared } : {}), owners: saved,
}, null, 2));
console.log(`\ndone: ${owners.length} ok, ${failures.length} failed. credentials: ${CRED_PATH}`);
if (failures.length) { console.log(JSON.stringify(failures, null, 2)); process.exit(1); }
