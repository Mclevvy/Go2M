import { Injectable, inject } from '@angular/core';
import {
  collection, doc, getDoc, getDocs, serverTimestamp, updateDoc, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  clampPartySize, docToMyReservationRef, docToReservation, MyReservationRef, Reservation,
  reservationDocId, reservationSlotEnd, ReservationStatus,
} from '../models/place.model';
import { AuthService } from './auth.service';
import { MessageService } from './message.service';
import { NotificationService } from './notification.service';
import { RestaurantService, reviewAuthorName } from './restaurant.service';

export interface ReservationInput {
  restaurantId: string;
  customerUid: string;
  customerName: string;
  contact: string;
  partySize: number;
  slotStart: number;
  note?: string;
}

export type ReservationActor = 'customer' | 'owner';

/**
 * The body of a new request, as the rules will see it.
 *
 * Pure: createdAt is added by the caller as a serverTimestamp(), never here, so the
 * payload can be asserted without a Firestore mock. Every value is trimmed to the
 * length the rules allow, because a longer one is refused rather than stored.
 */
export function reservationPayload(input: ReservationInput, now: number): Record<string, unknown> {
  // The clock moved between picking the slot and pressing the button, or the device
  // clock is skewed. Refusing here keeps a slot that already started out of storage;
  // the rules require slotStart >= request.time independently.
  if (input.slotStart < now) throw new Error('PAST_SLOT');
  if (input.customerUid === input.restaurantId) throw new Error('OWN_BOOKING');
  return {
    customerUid: input.customerUid,
    customerName: reviewAuthorName(input.customerName),
    contact: String(input.contact ?? '').trim().slice(0, 120),
    partySize: clampPartySize(input.partySize),
    slotStart: input.slotStart,
    slotEnd: reservationSlotEnd(input.slotStart),
    status: 'pending',
    note: String(input.note ?? '').trim().slice(0, 500),
    editCount: 0,
  };
}

/** The legal transitions, per actor, exactly as the rules and the spec state them. */
const LEGAL_TRANSITIONS: Record<ReservationActor, string[]> = {
  owner: ['pending>approved', 'pending>declined', 'approved>completed', 'approved>cancelled'],
  customer: ['pending>cancelled', 'approved>cancelled'],
};

/** Why this transition is refused, or '' when it is legal. */
export function reservationTransitionError(
  from: ReservationStatus, to: ReservationStatus, actor: ReservationActor,
): string {
  if ((to === 'approved' || to === 'declined' || to === 'completed') && actor !== 'owner') {
    return 'Only the owner can do that.';
  }
  // A repeated tap must never overwrite the newer status with the same one it read.
  if (from === to) return `Already ${to}.`;
  return LEGAL_TRANSITIONS[actor].includes(`${from}>${to}`)
    ? ''
    : `A ${from} reservation cannot become ${to}.`;
}

/**
 * The caller's pointer row. A summary only: the contact details and the note stay on
 * the restaurant's document, so the customer's own list never carries them.
 */
export function reservationPointerPayload(
  res: Reservation, restaurantName: string,
): Record<string, unknown> {
  return {
    restaurantId: res.restaurantId,
    restaurantName,
    partySize: res.partySize,
    slotStart: res.slotStart,
    slotEnd: res.slotEnd,
    status: res.status,
    createdAt: res.createdAt,
    updatedAt: res.updatedAt || res.createdAt,
  };
}

/**
 * Reservations are a dual write: the request lives at
 * restaurants/{rid}/reservations/{id}, and users/{uid}/myReservations/{id} is a
 * pointer to it. The restaurant copy is the source of truth.
 */
@Injectable({ providedIn: 'root' })
export class ReservationService {
  private auth = inject(AuthService);
  private notifications = inject(NotificationService);
  private restaurants = inject(RestaurantService);
  private messages = inject(MessageService);

  /**
   * Sends the request and its pointer in one batch, then notifies the owner.
   *
   * The document id is deterministic (customer + slot), so a second tap, or a second
   * device, writes an update the rules refuse. That refusal is read back as the
   * request the customer already has rather than reported as a failure.
   */
  async create(input: ReservationInput): Promise<Reservation> {
    const now = Date.now();
    const payload = reservationPayload(input, now);
    const id = reservationDocId(input.customerUid, input.slotStart);
    const place = await this.restaurants.getById(input.restaurantId).catch(() => null);
    const res = docToReservation(id, { ...payload, createdAt: now }, input.restaurantId);

    const batch = writeBatch(db);
    batch.set(doc(db, 'restaurants', input.restaurantId, 'reservations', id), {
      ...payload, createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', input.customerUid, 'myReservations', id), {
      ...reservationPointerPayload(res, place?.name ?? ''),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
    } catch (e) {
      if ((e as { code?: string })?.code !== 'permission-denied') throw e;
      const existing = await getDoc(doc(db, 'restaurants', input.restaurantId, 'reservations', id))
        .catch(() => null);
      const found = existing?.exists()
        ? docToReservation(id, existing.data(), input.restaurantId)
        : null;
      if (!found || found.slotStart !== input.slotStart) throw e;
      // The same slot was already requested: the rules refused the duplicate, so the
      // request the customer already has is the outcome they wanted.
      return found;
    }

    await this.notify(input.restaurantId, 'New reservation request',
      `${res.customerName} requested a table for ${res.partySize}`, '/tabs/reservations', id);
    // Not awaited: a greeting is best-effort, so a Worker round trip can never
    // delay the booking or read as a failed reservation.
    void this.messages.ackReservation(input.restaurantId, id);
    return res;
  }

  async cancel(restaurantId: string, resId: string): Promise<void> {
    await this.transition(restaurantId, resId, 'cancelled', 'customer');
  }

  async approve(restaurantId: string, resId: string): Promise<void> {
    await this.transition(restaurantId, resId, 'approved', 'owner');
  }

  async decline(restaurantId: string, resId: string): Promise<void> {
    await this.transition(restaurantId, resId, 'declined', 'owner');
  }

  async complete(restaurantId: string, resId: string): Promise<void> {
    await this.transition(restaurantId, resId, 'completed', 'owner');
  }

  /**
   * Reads the current status, refuses an illegal or late transition before writing,
   * then mirrors the new status onto the pointer and notifies. The read is not a
   * transaction: the rules are the real guard, and they refuse an out-of-order
   * transition even when two owners tap at once, so a second write can never
   * overwrite a newer status.
   */
  private async transition(
    restaurantId: string, resId: string, to: ReservationStatus, actor: ReservationActor,
  ) {
    // A restaurant document id IS its owner's uid.
    if (actor === 'owner' && this.auth.user()?.uid !== restaurantId) throw new Error('NOT_OWNER');
    const ref = doc(db, 'restaurants', restaurantId, 'reservations', resId);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('NOT_FOUND');
    const res = docToReservation(resId, snap.data(), restaurantId);
    if (reservationTransitionError(res.status, to, actor)) throw new Error('NOT_ALLOWED');

    const patch: Record<string, unknown> = { status: to, updatedAt: serverTimestamp() };
    // The customer cancel is the audited one: editCount names the withdrawal, and
    // the rules require it to advance by exactly one.
    if (actor === 'customer') patch['editCount'] = res.editCount + 1;
    await updateDoc(ref, patch);

    // Past this point the reservation is stored, so a failed mirror or notification
    // must not be reported as "the transition did not happen".
    const pointer = doc(db, 'users', res.customerUid, 'myReservations', resId);
    await updateDoc(pointer, { status: to, updatedAt: serverTimestamp() })
      .catch(e => console.warn('[reservation] myReservations mirror failed for', resId, (e as { code?: string })?.code ?? 'unknown'));
    await this.notifyStatus(restaurantId, res, to, actor);
  }

  /** The owner's bookings, earliest slot first. Empty on refusal; the panel renders its own state. */
  async getForRestaurant(restaurantId: string): Promise<Reservation[]> {
    try {
      const snap = await getDocs(collection(db, 'restaurants', restaurantId, 'reservations'));
      return snap.docs
        .map(d => docToReservation(d.id, d.data(), restaurantId))
        .sort((a, b) => a.slotStart - b.slotStart);
    } catch (e) {
      console.warn('[reservation] could not list reservations for', restaurantId, (e as { code?: string })?.code ?? 'unknown');
      return [];
    }
  }

  /**
   * The customer's own pointers, earliest slot first. Fail-open like
   * getForRestaurant: a refused read must not block a new request, and the
   * create rules still guard the write.
   */
  async listMine(uid: string): Promise<MyReservationRef[]> {
    try {
      const snap = await getDocs(collection(db, 'users', uid, 'myReservations'));
      return snap.docs
        .map(d => docToMyReservationRef(d.id, d.data()))
        .sort((a, b) => a.slotStart - b.slotStart);
    } catch (e) {
      console.warn('[reservation] could not list my reservations for', uid, (e as { code?: string })?.code ?? 'unknown');
      return [];
    }
  }

  /**
   * Every transition notifies one side, and a cancellation goes to the side that did
   * not do it: the owner hears that the customer withdrew, the customer hears that
   * the owner released the table. Sending both to the owner made the owner's own
   * cancellation a notification to itself.
   * A failed notification never fails the action.
   */
  private async notifyStatus(restaurantId: string, res: Reservation, to: ReservationStatus, actor: ReservationActor) {
    const link = '/tabs/reservations';
    const slot = new Date(res.slotStart).toLocaleString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
    });
    const place = await this.restaurants.getById(restaurantId).catch(() => null);
    const name = place?.name ?? 'The restaurant';
    if (to === 'cancelled') {
      await this.notify(actor === 'owner' ? res.customerUid : restaurantId, 'Reservation cancelled',
        `${res.customerName} cancelled the ${slot} booking.`, link, res.id);
      return;
    }
    const [title, body] = to === 'approved'
      ? ['Reservation approved', `${name}: your table for ${res.partySize} on ${slot} is confirmed.`]
      : to === 'declined'
        ? ['Reservation declined', `${name} could not take that table on ${slot}.`]
        : ['Thanks for visiting', `${name} marked the ${slot} table as visited.`];
    await this.notify(res.customerUid, title, body, link, res.id);
  }

  private async notify(recipientId: string, title: string, body: string, link = '', reservationId = '') {
    try {
      await this.notifications.notify(recipientId, 'reservation', title, body, link, reservationId);
    } catch (e) {
      console.warn('[reservation] notification failed for', recipientId, (e as { code?: string })?.code ?? 'unknown');
    }
  }
}