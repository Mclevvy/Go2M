import { describe, expect, it } from 'vitest';
import { DEFAULT_SLOT_MINUTES } from '../models/place.model';
import {
  ReservationInput, reservationPayload, reservationPointerPayload, reservationTransitionError,
} from './reservation.service';

describe('reservationPayload', () => {
  const now = 1_000_000;
  const input = (over: Partial<ReservationInput> = {}): ReservationInput => ({
    restaurantId: 'r1', customerUid: 'u1', customerName: 'Ana', contact: '09171234567',
    partySize: 2, slotStart: now + 3_600_000, ...over,
  });

  it('starts a request pending with zero edits, no updatedAt and a 90-minute window', () => {
    const p = reservationPayload(input(), now);
    expect(p['status']).toBe('pending');
    expect(p['editCount']).toBe(0);
    expect(p['updatedAt']).toBeUndefined();
    expect(p['slotEnd']).toBe(input().slotStart + DEFAULT_SLOT_MINUTES * 60_000);
    expect(p['customerUid']).toBe('u1');
  });

  it('clamps the party size into the rules range', () => {
    expect(reservationPayload(input({ partySize: 25 }), now)['partySize']).toBe(20);
    expect(reservationPayload(input({ partySize: 0 }), now)['partySize']).toBe(1);
  });

  it('refuses a slot that already started', () => {
    expect(() => reservationPayload(input({ slotStart: now - 60_000 }), now)).toThrow('PAST_SLOT');
  });

  it('refuses an owner booking their own listing', () => {
    expect(() => reservationPayload(input({ customerUid: 'r1', restaurantId: 'r1' }), now))
      .toThrow('OWN_BOOKING');
  });

  it('trims the note to 500 characters and the contact to 120', () => {
    const p = reservationPayload(input({ note: 'n'.repeat(600), contact: 'c'.repeat(200) }), now);
    expect((p['note'] as string).length).toBe(500);
    expect((p['contact'] as string).length).toBe(120);
  });

  it('carries no restaurantId, which the rules would refuse as an unknown key', () => {
    expect('restaurantId' in reservationPayload(input(), now)).toBe(false);
  });

  it('survives a missing name or note instead of storing undefined', () => {
    const p = reservationPayload(input({ customerName: undefined, note: undefined }), now);
    expect(p['customerName']).toBe('');
    expect(p['note']).toBe('');
  });
});

describe('reservationTransitionError', () => {
  it('lets the customer cancel a pending request', () => {
    expect(reservationTransitionError('pending', 'cancelled', 'customer')).toBe('');
  });

  it('lets the customer cancel an approved request', () => {
    expect(reservationTransitionError('approved', 'cancelled', 'customer')).toBe('');
  });

  it('refuses a customer approving their own request', () => {
    expect(reservationTransitionError('pending', 'approved', 'customer')).toContain('owner');
  });

  it('lets the owner approve or decline a pending request', () => {
    expect(reservationTransitionError('pending', 'approved', 'owner')).toBe('');
    expect(reservationTransitionError('pending', 'declined', 'owner')).toBe('');
  });

  it('lets the owner complete an approved request', () => {
    expect(reservationTransitionError('approved', 'completed', 'owner')).toBe('');
  });

  it('refuses a backwards transition', () => {
    expect(reservationTransitionError('cancelled', 'approved', 'owner')).not.toBe('');
    expect(reservationTransitionError('declined', 'approved', 'owner')).not.toBe('');
    expect(reservationTransitionError('cancelled', 'pending', 'customer')).not.toBe('');
  });

  it('refuses a second approval or a second decline', () => {
    expect(reservationTransitionError('approved', 'approved', 'owner')).not.toBe('');
    expect(reservationTransitionError('declined', 'declined', 'owner')).not.toBe('');
  });

  it('refuses an owner cancelling a declined or completed request', () => {
    expect(reservationTransitionError('declined', 'cancelled', 'owner')).not.toBe('');
    expect(reservationTransitionError('completed', 'cancelled', 'owner')).not.toBe('');
  });

  it('refuses an owner cancelling a pending request the customer has to do', () => {
    // Same target, other actor: the machine is per-actor, so the customer rule wins
    // and the owner is refused rather than silently overriding it.
    expect(reservationTransitionError('pending', 'cancelled', 'owner')).not.toBe('');
  });
});

describe('reservationPointerPayload', () => {
  it('points at the restaurant without copying contact details into the caller list', () => {
    const res = {
      id: 'u1_1000', restaurantId: 'r1', customerUid: 'u1', customerName: 'Ana',
      contact: '09171234567', partySize: 2, slotStart: 1_000, slotEnd: 541_000,
      status: 'pending' as const, note: 'window seat', createdAt: 500, editCount: 0,
    };
    const pointer = reservationPointerPayload(res, "Juan's Burger");
    expect(pointer).toEqual({
      restaurantId: 'r1', restaurantName: "Juan's Burger", partySize: 2,
      slotStart: 1_000, slotEnd: 541_000, status: 'pending', createdAt: 500, updatedAt: 500,
    });
    expect('contact' in pointer).toBe(false);
  });
});