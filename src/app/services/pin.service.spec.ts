import { describe, expect, it } from 'vitest';
import {
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  createPinRecord,
  pinStorageKey,
  readPinRecord,
  validatePin,
  verifyPinRecord,
} from './pin.service';

function memoryStore(): Storage {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => (values.has(key) ? values.get(key)! : null),
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() { return values.size; },
  } as Storage;
}

describe('validatePin', () => {
  it('requires four to six digits', () => {
    expect(validatePin('1234')).toBeNull();
    expect(validatePin('123456')).toBeNull();
    expect(validatePin('123')).toContain('4 to 6');
    expect(validatePin('1234567')).toContain('4 to 6');
    expect(validatePin('12a4')).toContain('digits');
  });
});

describe('PIN hashing', () => {
  it('verifies the correct PIN and rejects another PIN', async () => {
    const record = await createPinRecord('2468');
    expect(await verifyPinRecord(record, '2468')).toBe(true);
    expect(await verifyPinRecord(record, '8642')).toBe(false);
  }, 20000);

  it('rejects tampered hashes', async () => {
    const record = await createPinRecord('2468');
    expect(await verifyPinRecord({ ...record, hash: '00' }, '2468')).toBe(false);
  }, 20000);
});

describe('PIN storage', () => {
  it('round-trips a record under the account UID', async () => {
    const store = memoryStore();
    const record = await createPinRecord('1357');
    store.setItem(pinStorageKey('user-1'), JSON.stringify(record));
    expect(readPinRecord(store, 'user-1')).toEqual(record);
  }, 20000);

  it('fails closed on malformed records', () => {
    const store = memoryStore();
    store.setItem(pinStorageKey('user-1'), '{"version":1}');
    expect(readPinRecord(store, 'user-1')).toBeNull();
    expect(PIN_MAX_ATTEMPTS).toBeGreaterThan(0);
    expect(PIN_LOCKOUT_MS).toBeGreaterThan(0);
  });
});
