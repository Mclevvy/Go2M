import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Injector } from '@angular/core';

// The promotion tests need the service fresh per test (see newService), so only
// the package import below is mocked, in the notification.service.spec.ts style:
// string paths, one shared array, real SDK underneath.
const push = vi.hoisted(() => ({
  writes: [] as { path: string; data: any }[],
  getIdToken: vi.fn(async () => 'id-token-1'),
}));

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, ...p: string[]) => p.join('/'),
    doc: (_db: unknown, ...p: string[]) => p.join('/'),
    addDoc: async (path: string, data: any) => {
      push.writes.push({ path, data });
      return { id: 'promo-1' };
    },
    updateDoc: async (path: string, data: any) => void push.writes.push({ path, data }),
  };
});

// The pure helpers are captured in beforeAll rather than a static import:
// restaurant.service pulls in ../firebase, and importing that while the async
// mock above resolves trips a circular-init TDZ (account.service.spec.ts carries
// the same note). One import serves every sync test.
type Svc = typeof import('./restaurant.service');
let applyPhotoFields!: Svc['applyPhotoFields'];
let diagnosePlaceReviewWrite!: Svc['diagnosePlaceReviewWrite'];
let droppedAspects!: Svc['droppedAspects'];
let isVisibleToCustomers!: Svc['isVisibleToCustomers'];
let profileProbeDetail!: Svc['profileProbeDetail'];
let reviewAuthorName!: Svc['reviewAuthorName'];
let reviewComment!: Svc['reviewComment'];
let reviewWritePlan!: Svc['reviewWritePlan'];
let revisionPath!: Svc['revisionPath'];

beforeAll(async () => {
  ({ applyPhotoFields, diagnosePlaceReviewWrite, droppedAspects, isVisibleToCustomers,
    profileProbeDetail, reviewAuthorName, reviewComment, reviewWritePlan, revisionPath } =
    await import('./restaurant.service'));
});

describe('isVisibleToCustomers', () => {
  it('shows approved listings', () => {
    expect(isVisibleToCustomers('approved')).toBe(true);
  });

  it('still shows legacy listings that predate moderation', () => {
    expect(isVisibleToCustomers(undefined)).toBe(true);
    expect(isVisibleToCustomers(null)).toBe(true);
  });

  it('hides anything an admin has not approved yet', () => {
    expect(isVisibleToCustomers('pending')).toBe(false);
    expect(isVisibleToCustomers('rejected')).toBe(false);
    expect(isVisibleToCustomers('suspended')).toBe(false);
  });

  it('fails closed on an unknown status', () => {
    expect(isVisibleToCustomers('banana')).toBe(false);
  });
});

describe('review payload clamps', () => {
  it('keeps authorName within the 80-char rule even for long emails', () => {
    const long = `${'a'.repeat(90)}@example.com`;
    expect(reviewAuthorName(long).length).toBeLessThanOrEqual(80);
    expect(reviewAuthorName('  Ana  ')).toBe('Ana');
  });

  it('keeps place-review comments within the 2000-char rule', () => {
    expect(reviewComment('x'.repeat(2500)).length).toBe(2000);
    expect(reviewComment('  tasty  ')).toBe('tasty');
    expect(reviewComment(undefined)).toBe('');
  });
});

describe('applyPhotoFields', () => {
  it('mirrors the first URL into the legacy single-photo field', () => {
    const target: Record<string, unknown> = {};
    applyPhotoFields(target, ['a.jpg', 'b.jpg']);
    expect(target['photo']).toBe('a.jpg');
    expect(target['photos']).toEqual(['a.jpg', 'b.jpg']);
  });

  it('adds nothing when there are no photos', () => {
    const target: Record<string, unknown> = {};
    applyPhotoFields(target, '');
    expect(Object.keys(target)).toHaveLength(0);
  });
});

describe('droppedAspects', () => {
  // Regression: these keys ride the ONE updateDoc of an edit as deleteField()
  // sentinels. They used to be a second write, which firestore.rules refuses (editCount
  // must advance by exactly one and updatedAt must equal request.time), so a customer
  // who cleared an aspect kept the stale score while the edit reported itself saved.
  it('deletes an aspect that was scored before and omitted now', () => {
    expect(droppedAspects({ food: 5, rating: 4 }, { rating: 4 })).toEqual(['food']);
  });

  it('deletes nothing when every aspect is still scored', () => {
    expect(droppedAspects({ food: 5, serviceRating: 3 }, { food: 4, serviceRating: 2 }))
      .toEqual([]);
  });

  it('keeps the stored photos, because an edit stages no replacement upload', () => {
    // photo/photos are replaced wholesale by applyPhotoFields when new ones are staged;
    // with none staged the old ones must survive, exactly as the single write behaves.
    expect(droppedAspects({ photo: 'a.jpg', photos: ['a.jpg', 'b.jpg'] }, { rating: 3 }))
      .toEqual([]);
  });

  it('never names a key the update rule does not allow', () => {
    const allowed = ['rating', 'food', 'serviceRating', 'valueRating', 'tags', 'comment',
      'photo', 'photos', 'authorName', 'updatedAt', 'editCount'];
    expect(droppedAspects({ food: 5 }, { rating: 3 }).every(k => allowed.includes(k))).toBe(true);
  });
});

describe('diagnosePlaceReviewWrite', () => {
  const valid = () => ({
    authorId: 'u1',
    authorName: 'Ana',
    rating: 5, food: 4, serviceRating: 4, valueRating: 4,
    tags: [], comment: 'great',
    editCount: 0,
    createdAt: 'sentinel',
  });

  it('passes a well-formed payload so the refusal points at isEnabled or the deployed rules', () => {
    expect(diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9', payload: valid(),
    })).toBeNull();
  });

  it('names fields the deployed rules do not allow', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), surprise: 1 },
    });
    expect(d).toContain('surprise');
  });

  it('catches a non-integer rating the is-int rule would refuse', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), rating: 4.5 },
    });
    expect(d).toContain('rating');
  });

  it('catches a doc id that is not the author uid', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'someone-else', restaurantId: 'r9', payload: valid(),
    });
    expect(d).toContain('someone-else');
  });

  it('rejects the old composite doc id, which no rule authorises any more', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1~adobo', restaurantId: 'r9', payload: valid(),
    });
    expect(d).toContain('does not belong to your user id');
  });

  // The optional-aspect contract, mirrored client-side so a refusal names its cause
  // instead of surfacing as a bare permission-denied.
  it('accepts a payload that omits every optional aspect', () => {
    const { food, serviceRating, valueRating, ...rest } = valid();
    void food; void serviceRating; void valueRating;
    expect(diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9', payload: rest,
    })).toBeNull();
  });

  it('rejects a present aspect of zero, which the rules refuse', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), food: 0 },
    });
    expect(d).toContain('food');
  });

  it('rejects an aspect above five', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), serviceRating: 6 },
    });
    expect(d).toContain('serviceRating');
  });

  it('rejects a fractional aspect', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), valueRating: 2.5 },
    });
    expect(d).toContain('valueRating');
  });

  it('catches a new review that does not start its edit count at zero', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), editCount: 3 },
    });
    expect(d).toContain('editCount');
  });

  it('no longer accepts the removed dish fields', () => {
    const d = diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9',
      payload: { ...valid(), dishId: 'd1', dishName: 'Adobo' },
    });
    expect(d).toContain('dishId');
  });

  // Regression: addReview builds editCount: 0 at the setDoc call, so the payload
  // it handed the diagnoser had no editCount key and the validator reported
  // "editCount must be 0 (sent undefined)" for a write that did carry it. That
  // masked the real refusal and sent the debugging at the wrong rule.
  it('diagnoses the create payload as clean, unlike the pre-injection payload', () => {
    const { editCount, createdAt, ...preInjection } = valid();
    void editCount; void createdAt;

    expect(diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9', payload: preInjection,
    })).toContain('editCount must be 0');

    expect(diagnosePlaceReviewWrite({
      authUid: 'u1', docId: 'u1', restaurantId: 'r9', payload: valid(),
    })).toBeNull();
  });
});

describe('revisionPath', () => {
  it('files the archive under the review it belongs to', () => {
    expect(revisionPath('r1', 'u1', 0)).toBe('restaurants/r1/reviews/u1/revisions/0');
    expect(revisionPath('r1', 'u1', 3)).toBe('restaurants/r1/reviews/u1/revisions/3');
  });
});

describe('reviewWritePlan', () => {
  // The load-bearing test of the whole design. Archive last means a failure in
  // between destroys the only copy of the previous version, while the customer
  // still sees their edit saved and a success message.
  it('archives before it writes the live review, never after', () => {
    const plan = reviewWritePlan('r1', 'u1', 0);
    const archive = plan.find(s => s.kind === 'archive')!;
    const live = plan.find(s => s.kind === 'live')!;
    expect(archive.order).toBeLessThan(live.order);
    expect(plan.map(s => s.kind)).toEqual(['archive', 'live', 'pointer']);
  });

  it('points the archive at the edit count it is leaving behind, so entries cannot collide', () => {
    expect(reviewWritePlan('r1', 'u1', 2).find(s => s.kind === 'archive')!.path)
      .toBe('restaurants/r1/reviews/u1/revisions/2');
  });

  it('archives nothing for a first review, since it has no history', () => {
    const plan = reviewWritePlan('r1', 'u1', null);
    expect(plan.some(s => s.kind === 'archive')).toBe(false);
    expect(plan[0]).toMatchObject({ kind: 'live', path: 'restaurants/r1/reviews/u1' });
  });

  it('keeps the pointer write after the review, so the list never shows an unsaved row', () => {
    const plan = reviewWritePlan('r1', 'u1', 0);
    const live = plan.find(s => s.kind === 'live')!;
    const pointer = plan.find(s => s.kind === 'pointer')!;
    expect(pointer.order).toBeGreaterThan(live.order);
    expect(pointer.path).toBe('users/u1/myReviews/r1');
  });

  it('writes the pointer into the user tree, not alongside the review', () => {
    // A copy of a review under a writable user path would be a second version able
    // to disagree with the real one.
    expect(reviewWritePlan('r1', 'u1', 0).find(s => s.kind === 'pointer')!.path.startsWith('users/')).toBe(true);
  });
});

describe('profileProbeDetail', () => {
  it('does not blame a ruleset that has been verified as current', () => {
    const d = profileProbeDetail('u1', 'ok');
    expect(d).not.toContain('older than firestore.rules');
    expect(d).toContain('review write refused');
  });

  it('names the missing profile document with its path', () => {
    expect(profileProbeDetail('u1', 'missing')).toContain('users/u1');
  });

  it('calls a suspension a suspension', () => {
    expect(profileProbeDetail('u1', 'disabled')).toContain('suspended');
  });

  it('reports an unreadable profile instead of blaming the rules', () => {
    const d = profileProbeDetail('u1', 'permission-denied');
    expect(d).toContain('permission-denied');
    expect(d).not.toContain('older than firestore.rules');
  });
});

describe('addPromotion announce', () => {
  const WORKER_URL = 'https://push.example';
  const fetchMock = vi.fn();
  const flush = () => new Promise<void>(r => setTimeout(r, 0));
  let originalUrl = '';
  let authDouble: { currentUser?: unknown };

  const promo = (patch: Partial<{ title: string; discount: string }> = {}) => ({
    title: '20% OFF Cheeseburger', discount: '20% off', foodItem: 'Cheeseburger',
    terms: 'Dine in only', startAt: 1, endAt: 2, ...patch,
  });

  // `ng test` shares the module registry across spec files in a worker, so a
  // restaurant.service imported earlier keeps the real Firestore and ignores the
  // mock above. Reset and import fresh per test, as notification.service.spec.ts
  // does. Auth is real (the mock is rejected for relative imports), so the token
  // is faked by an own `currentUser` property that afterEach removes again.
  async function newService() {
    vi.resetModules();
    const [{ RestaurantService }, { NotificationService }, { auth }, { environment }] = await Promise.all([
      import('./restaurant.service'),
      import('./notification.service'),
      import('../firebase'),
      import('../../environments/environment'),
    ]);
    // Set on the freshly imported instance: resetModules gave the service its own
    // environment module, so mutating an earlier one would not reach it.
    environment.pushWorkerUrl = WORKER_URL;
    authDouble = auth;
    Object.defineProperty(auth, 'currentUser', {
      configurable: true, value: { getIdToken: push.getIdToken },
    });
    return Injector.create({
      providers: [
        { provide: RestaurantService, useClass: RestaurantService },
        { provide: NotificationService, useValue: { notify: vi.fn() } },
      ],
    }).get(RestaurantService);
  }

  beforeEach(async () => {
    originalUrl = (await import('../../environments/environment')).environment.pushWorkerUrl;
    push.writes.length = 0;
    push.getIdToken.mockReset();
    push.getIdToken.mockResolvedValue('id-token-1');
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete authDouble?.currentUser;
    (await import('../../environments/environment')).environment.pushWorkerUrl = originalUrl;
  });

  it('stores the promotion, then POSTs to the Worker with the bearer token and the discount as the body', async () => {
    const saved = await (await newService()).addPromotion('owner-1', promo());
    await flush();

    expect(saved).toEqual({ id: 'promo-1', ...promo() });
    expect(push.writes).toEqual([
      { path: 'restaurants/owner-1/promotions', data: promo() },
      { path: 'restaurants/owner-1', data: { promo: '20% OFF Cheeseburger' } },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toBe(`${WORKER_URL}/promote`);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer id-token-1');
    expect(JSON.parse(init.body)).toEqual({
      restaurantId: 'owner-1', title: '20% OFF Cheeseburger', body: '20% off',
    });
  });

  it('falls back to a one-line body, capped at 400 chars, instead of sending a blank or rejected one', async () => {
    await (await newService()).addPromotion('owner-1', promo({ discount: '' }));
    await (await newService()).addPromotion('owner-1', promo({ discount: ' x'.repeat(300) }));
    await flush();

    const bodies = fetchMock.mock.calls.map(c => JSON.parse(c[1].body).body as string);
    expect(bodies[0]).toBe('New promotion available');
    expect(bodies[1].length).toBe(400);
  });

  it('never fails the creation when the announce is refused or unreachable', async () => {
    const failures = [
      () => Promise.resolve({ ok: false, status: 500 }),
      () => Promise.reject(new TypeError('network down')),
    ];
    for (const fail of failures) {
      fetchMock.mockReset();
      fetchMock.mockImplementationOnce(fail);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect((await newService()).addPromotion('owner-1', promo())).resolves.toMatchObject({ id: 'promo-1' });
      await flush();

      // Logged once, with the code only: never the token or the promo text.
      expect(warn).toHaveBeenCalledWith('[restaurant] promotion announce failed', expect.any(String));
      expect(warn.mock.calls.flat().join(' ')).not.toContain('id-token-1');
      warn.mockRestore();
    }
  });
});