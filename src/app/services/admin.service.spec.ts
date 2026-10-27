import { beforeAll, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';

// Only the call shapes deleteReview touches are replaced; the guard must fire
// before any of them, so neither a revision nor the review doc is ever deleted.
const fs = vi.hoisted(() => ({ deleted: [] as string[] }));

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, ...p: string[]) => p.join('/'),
    doc: (_db: unknown, ...p: string[]) => p.join('/'),
    query: (ref: unknown) => ref,
    where: () => ({}),
    orderBy: () => ({}),
    limit: () => ({}),
    collectionGroup: () => ({}),
    getDocs: async () => ({ docs: [] }),
    getDoc: async () => ({ data: () => ({}) }),
    setDoc: async () => undefined,
    updateDoc: async () => undefined,
    deleteDoc: async (ref: string) => void fs.deleted.push(ref),
    serverTimestamp: () => ({}),
    writeBatch: () => ({ set: () => undefined, commit: async () => undefined }),
  };
});

// Dynamic imports keep the service graph out of the static imports, or the
// async mock above trips a circular-init TDZ while the module graph loads.
let AdminService!: typeof import('./admin.service').AdminService;
let NotificationService!: typeof import('./notification.service').NotificationService;

beforeAll(async () => {
  ({ AdminService } = await import('./admin.service'));
  ({ NotificationService } = await import('./notification.service'));
});

function service() {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [{ provide: NotificationService, useValue: {} }] });
  return TestBed.runInInjectionContext(() => new AdminService());
}

describe('AdminService.deleteReview', () => {
  it('refuses a report-supplied reviewId that would retarget the delete at a revision', async () => {
    fs.deleted.length = 0;
    const svc = service();
    await expect(svc.deleteReview('restaurants/r1/reviews/author1/revisions/0')).rejects.toThrow(/refusing/);
    expect(fs.deleted).toEqual([]);
  });

  it('deletes a real review path', async () => {
    fs.deleted.length = 0;
    const svc = service();
    await svc.deleteReview('restaurants/r1/reviews/author1');
    expect(fs.deleted).toEqual(['restaurants/r1/reviews/author1']);
  });
});
