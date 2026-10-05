import { describe, expect, it } from 'vitest';
import { checkPassword, samePassword } from './password.util';

describe('checkPassword', () => {
  it('accepts a password that meets every rule', () => {
    expect(checkPassword('Gr8Pasta!').ok).toBe(true);
  });

  it('lists every missing rule instead of only the first', () => {
    const result = checkPassword('abc');
    expect(result.ok).toBe(false);
    expect(result.problems).toContain('At least 8 characters');
    expect(result.problems).toContain('One uppercase letter');
    expect(result.problems).toContain('One number');
    expect(result.problems).not.toContain('One lowercase letter');
  });

  it('rejects a single repeated character', () => {
    expect(checkPassword('aaaaaaaa').ok).toBe(false);
    expect(checkPassword('aaaaaaaa').problems).toContain('Not just one repeated character');
  });

  it('rejects an empty password', () => {
    expect(checkPassword('').ok).toBe(false);
  });
});

describe('samePassword', () => {
  it('requires a non-empty exact match', () => {
    expect(samePassword('Aa1!aaaa', 'Aa1!aaaa')).toBe(true);
    expect(samePassword('Aa1!aaaa', 'Aa1!aaab')).toBe(false);
    expect(samePassword('', '')).toBe(false);
  });
});
