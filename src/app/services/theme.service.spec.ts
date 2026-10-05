import { describe, expect, it } from 'vitest';
import { resolveDark } from './theme.service';

describe('resolveDark', () => {
  it('an explicit choice always wins over the system', () => {
    expect(resolveDark('dark', false)).toBe(true);
    expect(resolveDark('light', true)).toBe(false);
  });

  it('system follows the OS preference', () => {
    expect(resolveDark('system', true)).toBe(true);
    expect(resolveDark('system', false)).toBe(false);
  });
});
