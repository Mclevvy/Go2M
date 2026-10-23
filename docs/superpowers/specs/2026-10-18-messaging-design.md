# In-App Messaging — customer ↔ restaurant owner chat

Status: draft, 2026-10-18. Decisions locked: one thread per customer+restaurant pair, customers initiate, text-only, real-time via Firestore listeners.

## 1. Outcome & scope

Every signed-in customer can open a conversation with a restaurant owner from the restaurant's page. The owner can reply from the same thread. Both sides see messages in real time (Firestore `onSnapshot`). Text only — no photos, no attachments, no voice.

Out of scope (explicitly):
- Restaurant-initiated messages (customers start all conversations)
- Photo/attachment uploads
- Push notifications for new messages (bell-only in-app notification is acceptable later)
- Conversation search, blocking, reporting, read receipts beyond message `read` flag
- Group chats, multiple threads per pair

## 2. Data model

### `conversations/{conversationId}`

`conversationId` = `${customerId}_${restaurantId}` — deterministic, one doc per pair.

```
{
  customerId: string,        // the customer's uid
  restaurantId: string,      // the restaurant's uid (== owner's uid)
  participants: [string, string],  // [customerId, restaurantId]
  lastMessage: string,       // text of the most recent message
  lastMessageAt: timestamp,
  updatedAt: timestamp,
  customerName?: string,     // the customer's own name, <= 80 chars
  customerPhoto?: string,    // '' or an allowlisted https image URL
}
```

`customerName`/`customerPhoto` are **denormalised by the customer** because `users/{uid}` is
readable only by its owner (`firestore.rules` line ~129), so the restaurant side has no other way
to resolve who is writing to it — the same reason reservations store `customerName`. They are
optional: a build that predates them still creates a six-key thread, and `MessageService
.ensureMyIdentity()` backfills them (customer side only) the next time that thread is opened — or
for every legacy thread at once when the customer opens the messages list (`messages.page.ts`
sweeps the loaded rows for an absent `customerName` key). Until that write lands, an owner's chat
header falls back to `NotificationService.lastMessageSenderName(link)`, i.e. the name out of the
"New message from …" title already sitting in the owner's own inbox, and shows `"Customer"` only
when even that is absent. The name never comes from `displayName()`; its last-resort email
fallback would copy PII out of `users/{uid}` into a doc the restaurant can read. `customerPhoto` must be `''` or a URL from our
Supabase bucket / a Google account avatar, so a hostile thread cannot park a tracking pixel that
pings the owner's device when the list renders.

### `conversations/{conversationId}/messages/{messageId}`

`messageId` = Firestore auto-id.

```
{
  text: string,              // 1..1000 chars
  senderUid: string,         // who sent it
  senderRole: 'customer' | 'restaurant',
  createdAt: timestamp,
  read: boolean,             // false until recipient opens the chat
}
```

### Identity backfill (server, `POST /identity` on the push Worker)

The two identity fields are written by whoever can still see the truth:

1. the customer's own device (`getOrCreateConversation` / `ensureMyIdentity`) — the normal path, and the
   only one that can refresh them when the customer edits their profile;
2. the push Worker, on the restaurant's behalf, for threads that device never stamped. `POST /identity`
   `{ ids: string[1..20] }` (Bearer Firebase ID token) reads `conversations/{id}`, requires
   `restaurantId === caller` (read from the doc, never the request), takes the name from
   `users/{customerId}.fullName` and the photo from the Identity Toolkit `accounts:lookup` response
   (`user.photoUrl`, accepted only on the same host allowlist `firestore.rules` uses, <=800), PATCHes
   only the fields that changed with an `updateMask` + `updateTime` precondition, and answers
   `{ "<id>": { name, photo } }`. Skipped/unauthorised ids are simply absent from the response.
   The service account bypasses `firestore.rules` (`roles/firebase.sdkAdminServiceAgent` +
   `firebaseauth.admin`), so the route re-implements the rules' own guarantees: the caller's profile is
   read first and a `disabled: true` account gets 403 (the rules' `isEnabled()`), rate caps apply
   per caller and per thread, CORS echoes only origins from `ALLOWED_ORIGINS`, and a failed source read
   leaves the field alone (unknown is not the same as empty) so a transient outage can never stamp a
   blank name or photo over a good one.
   The rules remain the CLIENT boundary; this route is the sanctioned admin path.

### Reservation greeting (server, `POST /reservation-ack`)

Right after a customer sends a reservation request, the restaurant's thread with that customer gets
one message from the restaurant ("Thank you for your reservation! We're happy you chose us — we'll
confirm your table for 2 shortly."). The rules pin a message's `senderUid` to the signed-in client,
so a restaurant-authored greeting can only be written server-side: same Worker, same service
account, same gates (`isEnabled()` re-implemented, rate cap, origin-echoing CORS). It requires
`customerUid === caller` read from the reservation document, skips a booking already `declined` or
`cancelled`, writes the message under the reservation's own id (so a retry is idempotent and never
flips `read` back), and creates the thread with the client's shape when the customer has never
chatted. Message first, summary second: a failed summary leaves a stale inbox preview, the reverse
would leave a preview quoting a message that does not exist. Accepted limits: the greeting goes out
while the booking is still `pending` (the wording says so), and it is never retracted when the owner
later declines (messages are delete-forbidden by the rules). `ReservationService.create()` fires it
fire-and-forget after the batch commits — best-effort, so a Worker outage can never read as a failed
booking, and never on the duplicate-slot path.

### Notification integration (future, not this spec)

When a new message arrives while the recipient has the chat closed, write to `users/{recipientId}/notifications` with `kind: 'message'` and `link: '/tabs/messages/{conversationId}'`. That title is also the last-resort source for the customer's name (see `messageSenderNames()`). Push delivery handled by the same Worker.

## 3. Firestore rules

Inside `match /databases/{database}/documents`:

```
    // ----------------------------------------------------------- messaging

    // One thread per customer+restaurant pair. Id is `${customerId}_${restaurantId}`.
    // Create is judged on request.resource: on a create there is no stored doc yet,
    // so resource.data is nil. Update allowlists the changed keys via diff(), because
    // request.resource.data on an update is the whole merged doc, not the patch.
    // Only the customer creates, and only against a real restaurant, so nobody can
    // plant a thread into a stranger's inbox.
    // customerName/customerPhoto are denormalised by the customer because users/{uid}
    // is readable only by its owner, so the restaurant side cannot resolve them there.
    match /conversations/{conversationId} {
      function isParticipant() {
        return signedIn() && request.auth.uid in resource.data.participants;
      }
      // The identity fields are written by the customer and read by the restaurant,
      // so the photo must be one our own uploads produced: a bucket object or the
      // Google account avatar. A bare https:// let a hostile thread park a tracking
      // pixel that pings the owner's device every time the thread list renders.
      function allowedPhoto(url) {
        return url == ''
          || url.matches('^https://uehhmoxxzdnyorgibwva\\.supabase\\.co/storage/v1/object/public/go2m-photos/.*')
          || url.matches('^https://lh[0-9]\\.googleusercontent\\.com/.*');
      }
      allow read: if isParticipant() && isEnabled();
      allow create: if isEnabled()
        && request.resource.data.keys().hasOnly(['customerId', 'restaurantId', 'participants', 'lastMessage', 'lastMessageAt', 'updatedAt', 'customerName', 'customerPhoto'])
        && request.auth.uid == request.resource.data.customerId
        && request.resource.data.customerId is string
        && request.resource.data.restaurantId is string
        && conversationId == request.resource.data.customerId + '_' + request.resource.data.restaurantId
        && request.resource.data.participants == [request.resource.data.customerId, request.resource.data.restaurantId]
        && exists(/databases/$(database)/documents/restaurants/$(request.resource.data.restaurantId))
        // Both identity fields are optional so a build that predates them still opens
        // a thread; each check holds whenever the key is present.
        && (!('customerName' in request.resource.data) || (request.resource.data.customerName is string
              && request.resource.data.customerName.size() <= 80))
        && (!('customerPhoto' in request.resource.data) || (request.resource.data.customerPhoto is string
              && request.resource.data.customerPhoto.size() <= 800
              && allowedPhoto(request.resource.data.customerPhoto)))
        && request.resource.data.lastMessage == null
        && request.resource.data.lastMessageAt == null;
      allow update: if isParticipant() && isEnabled()
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['lastMessage', 'lastMessageAt', 'updatedAt']);
      // The customer alone may refresh their own denormalised identity; the owner
      // stays barred from these two keys. This is how older threads get backfilled.
      // Being the customer already implies membership (create pins
      // participants == [customerId, restaurantId] and no rule can move either),
      // so this rule does not repeat the participant test.
      allow update: if isEnabled()
        && request.auth.uid == resource.data.customerId
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['customerName', 'customerPhoto', 'updatedAt'])
        && request.resource.data.updatedAt == request.time
        && (!('customerName' in request.resource.data) || (request.resource.data.customerName is string
              && request.resource.data.customerName.size() <= 80))
        && (!('customerPhoto' in request.resource.data) || (request.resource.data.customerPhoto is string
              && request.resource.data.customerPhoto.size() <= 800
              && allowedPhoto(request.resource.data.customerPhoto)));
      allow delete: if false;
    }

    match /conversations/{conversationId}/messages/{messageId} {
      function isParticipant() {
        return signedIn()
          && request.auth.uid in get(/databases/$(database)/documents/conversations/$(conversationId)).data.participants;
      }
      allow read: if isParticipant() && isEnabled();
      allow create: if isParticipant() && isEnabled()
        && request.resource.data.keys().hasOnly(['text', 'senderUid', 'senderRole', 'createdAt', 'read'])
        && request.resource.data.text is string
        && request.resource.data.text.size() >= 1
        && request.resource.data.text.size() <= 1000
        && request.resource.data.senderUid == request.auth.uid
        && request.resource.data.senderRole in ['customer', 'restaurant']
        && request.resource.data.createdAt == request.time
        && request.resource.data['read'] == false;
      allow update: if isParticipant() && isEnabled()
        && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['read'])
        && request.resource.data['read'] == true
        && resource.data.senderUid != request.auth.uid;
      allow delete: if false;
    }
```

Two details matter when reading these rules. Conversation `create` is deliberately judged on `request.resource.data` rather than the `isParticipant()` helper: on a create there is no stored doc yet, so `resource.data` is nil and the helper would deny every create — instead the rule pins the shape directly (`conversationId == customerId + '_' + restaurantId`, `participants == [customerId, restaurantId]`, creator in `participants`). Both `update` rules allowlist changed keys with `request.resource.data.diff(resource.data).affectedKeys().hasOnly([...])`, because on an update `request.resource.data` is the whole merged document, not the patch, so `keys().hasOnly()` would deny every update. A later hardening pass added four more gates: the creator must be the customer (`request.auth.uid == request.resource.data.customerId`) and the restaurant must exist (`exists(restaurants/{restaurantId})`), so nobody can plant a spoofed thread into a stranger's inbox; all four rules require `isEnabled()` so suspended accounts cannot message; message `createdAt` is pinned to `request.time` so clients cannot backdate; and read-receipt flips are restricted to the other party's messages (`resource.data.senderUid != request.auth.uid`).

Notes:
- `participants` membership is the single gate for both conversations and messages.
- Message `senderUid` must equal `request.auth.uid` — clients cannot impersonate.
- `read` can only be flipped false→true by a participant (marking read).
- Delete is disabled on both collections (soft-delete via UI only, not in scope).

## 4. App wiring

### Services

**`src/app/services/message.service.ts`** (new, `@Injectable({providedIn: 'root'})`)

```
readonly conversations = signal<Conversation[]>([]);   // owner's threads
readonly messages = signal<Message[]>([]);             // open thread's messages
readonly loading = signal(false);
readonly err = signal('');

async getOrCreateConversation(restaurantId: string): Promise<string>
  // Looks up existing conversation doc for [uid, restaurantId].
  // If missing, creates it with participants [uid, restaurantId] plus the
  // customer's own customerName/customerPhoto (never the email fallback).
  // Returns conversationId.

async ensureMyIdentity(conversationId: string): Promise<void>
  // Customer side only (the id must start with the caller's uid): backfills
  // customerName/customerPhoto on a thread that predates them, or after the
  // customer edits their profile. Cosmetic, so failures are only warned.

async getConversation(conversationId: string): Promise<Conversation | null>
  // One read, used by the chat header for the owner side to resolve the
  // counterpart's name/photo. null when missing or refused.

async resolveCustomerIdentities(ids: string[]): Promise<Record<string, { name: string; photo: string }>>
  // Owner side only: one POST to the Worker's /identity, capped at 20 ids, and
  // {} on ANY failure (the inbox name fallback still applies). Entries the
  // response did not ask for, or longer than the rules allow, are dropped.

// src/app/services/notification.service.ts (extended, no new fields):
async messageSenderNames(): Promise<Record<string, string>>
  // link -> sender name for kind:'message' entries in the caller's OWN inbox
  // (orderBy createdAt desc + limit, kind filtered in JS: mixing where() with
  // orderBy() would need a composite index). '' / missing link == not known.
  // Cosmetic fallback for pre-denormalisation threads only; the newest entry
  // per link wins, and a box bigger than the limit loses its oldest names.

// src/app/services/message.model.ts (extended):
conversationLink(conversationId): string
  // '/tabs/messages/<id>' — the one place that literal lives, so notifyOther's
  // stored links and the inbox lookups can never drift apart.

async sendMessage(conversationId: string, text: string): Promise<void>
  // Writes one message doc under conversations/{conversationId}/messages.

async loadMessages(conversationId: string): Promise<void>
  // onSnapshot: orders by createdAt asc, pushes to messages().

async loadConversations(uid: string): Promise<void>
  // Queries conversations where participants array-contains uid.
  // Orders by lastMessageAt desc.

async markRead(conversationId: string): Promise<void>
  // Sets read=true on unread messages where senderUid != uid.
```

**`src/app/services/message.model.ts`** (new)

```
export interface Conversation {
  id: string;
  customerId: string;
  restaurantId: string;
  participants: string[];
  lastMessage: string;
  lastMessageAt: timestamp;
  updatedAt: timestamp;
}
export interface Message {
  id: string;
  text: string;
  senderUid: string;
  senderRole: 'customer' | 'restaurant';
  createdAt: timestamp;
  read: boolean;
}
```

### Pages

**`src/app/pages/messages/messages.page.*`** (new, standalone)

Conversations list:
- Header "Messages"
- Empty state: "No conversations yet. Open a restaurant page and tap Message."
- List: each row shows an avatar, other party name, last message preview, timestamp
- Owner rows: `customerName` when the thread has it, else the name out of the owner's own
  notification box (`messageSenderNames()`, one bulk read per list load), else "Customer" — a
  pre-denormalisation thread is named in the inbox even when the customer's device never wrote it
- Avatar: the other party's photo — the listing `logo` for a customer, the thread's denormalised
  `customerPhoto` for an owner — with the name's initial when there is no photo. `users/{uid}` is
  owner-only readable, so the customer's identity has to ride on the thread doc (see the data model).
- Tap → navigate to `/tabs/messages/:conversationId`
- Customer: shows restaurants they've messaged
- Owner: shows customers who messaged them

**`src/app/pages/messages/chat/chat.page.*`** (new, standalone)

Chat view:
- Header: the back button and the other party's avatar share `ion-buttons slot="start"` (a plain
  div anywhere else in the toolbar lands in the block-level default slot and the tile drops onto
  its own line above the title), then the name — the listing name/logo for a customer, the
  thread's `customerName`/`customerPhoto` for an owner, `"Messages"` until that read lands
- Real-time message list (own messages right-aligned, other side left-aligned)
- Messenger-style avatars: the other party's 28px picture sits beside each of THEIR bubbles
  (bottom-aligned via `align-items: flex-end` on the row, which ion-item's inner wrappers inherit),
  own bubbles stay avatar-less
- Message bubble with text + timestamp
- Input field + Send button at bottom
- Auto-scroll to bottom on new message
- Mark messages read when page enters
- Desktop/laptop: the thread and the composer are the same 720px centred column, bubbles cap at
  520px from 1024px up; the composer is an `ion-footer` that pads `--tab-bottom-space` so the
  floating tab bar never covers it

### Entry point

On restaurant page (place.page.ts): add "Message owner" button → `getOrCreateConversation(restaurantId)` → navigate to `/tabs/messages/:conversationId`.

### Routing

`app.routes.ts`:
```
{
  path: 'messages',
  canActivate: [authGuard],
  loadComponent: () => import('./pages/messages/messages.page').then(m => m.MessagesPage),
  children: [
    {
      path: ':conversationId',
      loadComponent: () => import('./pages/messages/chat/chat.page').then(m => m.ChatPage),
    },
  ],
},
```

### Tabs

Messages is **not** in the bottom tab bar (explicit product requirement). The tab bar keeps
Home / Saved|Manage / Reservations / Account. `/tabs/messages` is reached from:

- the Messages button in the Discover header, beside the notification bell (`home.page.html`),
- the "Message owner" button on a restaurant page (`place.page.ts`).

### Icon

`chatbubbleEllipsesOutline` is registered by `home.page.ts` (header button) and
`messages.page.ts` registers `personOutline` for the owner-side avatar. `notifications.page.ts`
registers every name in `KIND_ICONS` (`notification.model.ts`) — the page renders that map
directly, so a kind added to the map and not to `addIcons` fails to load at runtime.

## 4. Error handling

- Empty/whitespace-only text rejected client-side before write
- Firestore write failure: show "Could not send message" inline, retry on next send
- Conversation creation failure: show error, stay on restaurant page
- Real-time listener failure: stop updates, show "Connection lost" — user can re-enter chat

## 5. Testing

Unit: `message.service.spec.ts`
- getOrCreateConversation creates doc with both participants
- sendMessage writes message with correct senderUid/role
- loadMessages orders by createdAt asc
- markRead flips read=true for recipient's unread messages

Integration: real device/emulator with two accounts (customer + restaurant owner)
- Customer opens chat from restaurant page → conversation created
- Owner opens Messages tab → sees the thread
- Owner sends reply → customer sees it in real time

## 6. Security

Rules ensure:
- Only participants can read a conversation or its messages
- Only participants can create messages in a conversation
- senderUid is always the authenticated client
- read flag can only be set true by a participant

Two escapes from "rules are the whole boundary", both deliberate and narrow:
- `users/{uid}` stays owner-only readable, so the restaurant side cannot resolve a customer's name or
  photo from it; `POST /identity` on the Worker does it with its service account, only for a caller who
  is the `restaurantId` of the thread being read, and copies nothing but those two fields.
- A message whose `senderUid` is the restaurant can only be written by that account's device or, for
  the reservation greeting, by `POST /reservation-ack` on the same Worker: the caller's own reservation
  document is the proof (`customerUid === caller`), and the wording is a server-side constant that
  interpolates nothing but a bounded `partySize`.
- Suspension (`disabled: true`) is enforced by `isEnabled()` in the rules for clients and re-checked by
  that route, because an admin cannot revoke an already-issued ID token.

## 7. What's NOT in this spec

- Push notifications for new messages (Worker already exists; opt-in later)
- Photo attachments
- Message search / filter
- Conversation archiving or deletion
- Read receipts with timestamps (boolean `read` only)
- Typing indicators

---

Please review this spec and let me know if you want changes before I proceed to the implementation plan.