import { describe, expect, it } from 'vitest';
import { docToNotification, timeAgo } from './notification.model';

describe('docToNotification', () => {
  it('maps a Firestore snapshot timestamp and defaults the read flag', () => {
    const n = docToNotification('n1', {
      kind: 'review', title: 'Ann', body: 'left a review', link: '/place/r1', createdAt: { toMillis: () => 1700 },
    });
    expect(n.id).toBe('n1');
    expect(n.kind).toBe('review');
    expect(n.read).toBe(false);
    expect(n.createdAt).toBe(1700);
  });

  it('falls back to a system kind and a plain-number timestamp', () => {
    const n = docToNotification('n2', { createdAt: 42 });
    expect(n.kind).toBe('system');
    expect(n.createdAt).toBe(42);
  });
});

describe('timeAgo', () => {
  const now = Date.now();
  const at = (msAgo: number) => timeAgo(now - msAgo);

  it('describes recent times in relative units', () => {
    expect(at(5_000)).toBe('just now');
    expect(at(5 * 60_000)).toBe('5m ago');
    expect(at(3 * 3_600_000)).toBe('3h ago');
    expect(at(2 * 86_400_000)).toBe('2d ago');
  });

  it('returns an absolute date beyond a week', () => {
    expect(at(30 * 86_400_000)).toMatch(/\d/);
  });

  it('is empty when there is no timestamp', () => {
    expect(timeAgo(0)).toBe('');
  });
});
