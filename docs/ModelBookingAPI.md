# Model Booking API

For the developer of the legacy Robobooker system, whose tooling keeps running model booking (model logins, session requests, model communications) and talks to the new Basic Inquiry scheduling app through this API.

**Status:** live on staging (2026-11-10). Production is not live yet.

## How the two systems divide the work

- **The new app owns the sessions.** Read the upcoming sessions from `GET /sessions` and mirror them into your system, so models can request them there.
- **The new app's model roster is the official one.** Hire, update and retire models through `/models`, and keep your own copy for model logins. The longer-term goal is for the new app to cover this itself, using the same data, so nothing here is specific to your tooling.
- **Assignments are recorded in the new app** with `PUT`/`DELETE` on `/sessions/:id/models/:modelId`. The Model Booker can also still assign by hand in the new app, so treat the session feed as the source of truth for who is assigned.

### What's different from Robobooker

- **A session can have any number of models**: zero, one, or several (multi-model poses). Robobooker's single `sessions.modelId` becomes a `models` array, and you add and remove models one at a time.
- **No sentinel models.** "Model not yet booked" is an empty `models` array. A canceled session has `status: "Canceled"` instead of the `CANCELLED SESSION` model.
- **Ids.** Every model and session has a UUID `id` in the new app, and that's what goes in URLs. Your own ids are carried as `legacyId`:
  - model `legacyId` = your `merdels.id`
  - session `legacyId` = your `sessions.id`

  Sessions created in the new app start with `legacyId: null`. Once you've made your own copy of one, write your id onto it with [`PATCH /sessions/:id`](#patch-sessionsid-link-to-your-session).
- **Public names.** A model's `publicName` is your `merdels.publicName`: the name members see on the schedule, in session details and at check-in. A model without one is shown by the first word of `name`.

## Staging

| | |
| :--- | :--- |
| Base URL | `https://staging.d27yg9hidehduf.amplifyapp.com/api/model-booking` |
| Data | Loaded from your 2026-11-08 export. It's a copy of real production data, so please treat it accordingly. |
| API key | Sent to you separately, or create your own (see [Access](#access)). |
| Email | Staging doesn't send email; messages are only logged. |

**Staging gets reloaded** from newer exports from time to time. A reload regenerates every UUID, so after one, re-pull `/models` and `/sessions` and re-match your records by `legacyId`, which stays stable. Your API key survives reloads. Models or assignments you create on staging do not; the reload replaces them with whatever the export contains. Production is migrated once, at cutover, and its UUIDs never change after that.

## Access

### Getting a key

Keys are created by an admin of the new app at `/admin/api-keys`, and the full key is shown only once. If your own account in the new app is an Admin (Robobooker admins were migrated as admins), you can create your own:

1. Log in at `https://staging.d27yg9hidehduf.amplifyapp.com/auth/login` with your Robobooker email address (or your new-app username) and your Robobooker password.
2. Admin accounts require MFA, so the first login walks you through setting up an authenticator app.
3. Go to `/admin/api-keys` and create a key with **only** `model_booking` checked. Admins can create keys with other scopes too, but your tooling needs only this one.

**After a staging reload** your password stays the same, since it comes from the Robobooker export, but you'll need to set up MFA again. API keys survive reloads.

### What a key can and can't do

| Can | Can't |
| :--- | :--- |
| Read any session, past or upcoming, canceled ones included | See or change members, bookings, tickets or payments |
| Read the model roster, including contact details | Create, reschedule or cancel sessions |
| Hire, update and retire models | Change a session's type, capacity or `modelRequired` |
| Assign and unassign models, retired ones included | |
| Link a session to your copy of it (`legacyId`) | |

That's roughly the new app's Model Booker role plus roster management. Access comes only from the key's `model_booking` scope. Each key records the admin who created it, but the API doesn't re-check that person's roles or account status on each request: removing their Admin role or suspending their account leaves keys they already made working. To cut off access, an admin revokes the key at `/admin/api-keys`.

### Seeing your changes in the app

Log in with an account that has the Model Booker role or is an Admin and open `/ops/model-booking`. It lists the next 60 days of sessions with their assigned models, and a "Needs a model" filter. Admins can also use `/admin/sessions`.

### MCP

There's no MCP server for this API. It's plain HTTP + JSON, so anything with an HTTP client can use it.

## Authentication

Send the key as a Bearer token on every request:

```bash
BASE=https://staging.d27yg9hidehduf.amplifyapp.com/api/model-booking
KEY=<your key>
curl -s "$BASE/models" -H "Authorization: Bearer $KEY"
```

| Status | Meaning |
| :--- | :--- |
| `401` | Missing, malformed, unknown or revoked key |
| `403` | The key is valid but doesn't have the `model_booking` scope |

## Conventions

- JSON in and out. Send `Content-Type: application/json` with bodies.
- Timestamps are ISO 8601 in UTC, e.g. `2026-11-12T03:00:00.000Z`. The studio runs on `America/Vancouver` time.
- Every error response is `{ "error": "<message>" }`.
- Text fields are trimmed. An empty string means "none" and is stored as `null`. The maximum length is 255 characters.
- Unknown body fields are ignored silently, so a typo like `{"retire": true}` returns 200 and changes nothing. Check the response body.

## Sessions

### `GET /sessions?days=N` or `GET /sessions?from=YYYY-MM-DD&to=YYYY-MM-DD`

Returns every session in the window, ordered by start time.

- **`days=N`** (the default, also what you get with no query at all): every session starting between now and `N` days from now. `N` defaults to 60, 1 to 120.
- **`from`/`to`**: every session starting on or between those two calendar dates (studio-local, `America/Vancouver`), inclusive of the whole `to` day. Use this to reach sessions that already happened — `days` only ever looks forward from now. Give both or neither; one without the other is a `400`.

```bash
curl -s "$BASE/sessions?days=60" -H "Authorization: Bearer $KEY"
curl -s "$BASE/sessions?from=2026-01-01&to=2026-01-31" -H "Authorization: Bearer $KEY"
```

```json
[
  {
    "id": "6f0c2a9e-…",
    "legacyId": "2811",
    "startTime": "2026-11-12T03:00:00.000Z",
    "endTime": "2026-11-12T06:00:00.000Z",
    "sessionType": "G",
    "description": null,
    "status": "Scheduled",
    "modelRequired": true,
    "seriesId": null,
    "modifiedAt": "2026-11-12T01:00:00.000Z",
    "models": [{ "id": "1b7d…", "legacyId": "57", "name": "Jane Doe", "publicName": "Juniper" }]
  }
]
```

| Field | Notes |
| :--- | :--- |
| `status` | `Scheduled` or `Canceled` |
| `sessionType` | `L` Long Pose, `R` Regular, `G` Gesture, `P` Portrait, `S` Special, `X` Extra Long Pose, `Gallery` Gallery Hours, `Party` Party |
| `modelRequired` | `false` for sessions that don't need a model (Gallery Hours, Party, or anything the studio marked that way). It's read-only through this API. |
| `seriesId` | Groups the dates of a multi-week series, typically the same model across all of them. `null` otherwise. |
| `modifiedAt` | When this session's own fields, or its model assignments, last changed. Use it with `modified-on-or-after` below. |
| `models` | Sorted by `name`. Each has `id`, `legacyId`, `name` and `publicName`. An empty array means no model is assigned yet. |

**How to read changes:** each call returns a full snapshot of the window. Poll it (every 10–15 minutes is plenty) and compare against what you have.

- **Canceled sessions stay in the snapshot**, with `status: "Canceled"`.
- **Sessions are never deleted.** A session that drops out of a later snapshot has moved out of the window — the start time passed, it was rescheduled outside `days`/`from`–`to`, or (for a `from`/`to` call) it's simply before/after the range. It was not canceled.
- `400` if `days` isn't a whole number from 1 to 120, or if `from`/`to` aren't both given as valid `YYYY-MM-DD` dates with `from` on or before `to`.

### `GET /sessions?...&modified-on-or-after=<ISO 8601 timestamp>`

Narrows either window to sessions whose `modifiedAt` is at or after the given instant — add it to cut down on re-fetching sessions you've already synced. Cache the timestamp from your own last successful sync (the response's own `modifiedAt` values, or just "now" when you started that sync) and send it back as this parameter next time:

```bash
curl -s "$BASE/sessions?days=120&modified-on-or-after=2026-11-27T00:00:00.000Z" -H "Authorization: Bearer $KEY"
```

This also gives you a round-trip check on your own writes: assign or unassign a model, then a feed call with a `modified-on-or-after` just before that write should include the session again, with a newer `modifiedAt`. `400` if the value isn't a parseable ISO 8601 timestamp.

### `PATCH /sessions/:id`: link to your session

Writes your `sessions.id` onto one of our sessions as its `legacyId`, the same way you set `legacyId` on a model.

```bash
curl -s -X PATCH "$BASE/sessions/$SESSION_ID" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"legacyId": "3170"}'
```

- `legacyId` is required and is the only field: a string, an integer, or `null` to unlink. Unlike the rest of this API, any other field is a `400`, since nothing else about a session can be changed here.
- Returns `200` with the session, in the same shape as the feed. Writing the value it already has changes nothing and also returns `200`, so retrying is safe.
  - `400`: invalid body.
  - `404`: unknown or malformed id.
  - `409`: another session already has that `legacyId`.
- Works on canceled sessions too.
- A change updates the session's `modifiedAt`, so it comes back in your next `modified-on-or-after` call.

### Keeping sessions in sync

- **Match by `legacyId` first.** Sessions migrated from Robobooker already have it.
- **For a session with `legacyId: null`** (created in the new app), look for your session at the same start time. If you have one, link it with `PATCH /sessions/:id`; if not, create yours, then link it.
- **Links survive staging reloads.** A reload imports your export, where your copy has the same `sessions.id`, so the reloaded session comes back with that `legacyId`. In production our ids never change, so keeping our `id` on your side works too.
- **One trap when matching by time:** when an admin edits a recurring schedule, the new app cancels the affected sessions and creates replacements, often at the same start times. The replacements start with `legacyId: null` and no models assigned. So a slot can hold a canceled session and a scheduled one at the same time; the scheduled one is the live session.

## Models

Model shape:

```json
{
  "id": "1b7d…",
  "legacyId": "57",
  "name": "Jane Doe",
  "publicName": "Juniper",
  "email": "jane@example.com",
  "phone": "604-555-0100",
  "retired": false,
  "retiredAt": null
}
```

Contact details are private to the Model Booker and admins in the new app; they're never shown to members. Neither is `name`: only the Model Booking and payout screens show it. Everywhere else, including the host's "model assigned" email, shows `publicName`, or the first word of `name` for a model without one.

### `GET /models`

The full roster, retired models included, sorted by name.

### `POST /models`: hire

```bash
curl -s -X POST "$BASE/models" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"legacyId": "212", "name": "Jane Doe", "publicName": "Juniper", "email": "jane@example.com", "phone": "604-555-0100"}'
```

- `name` is required. `legacyId`, `publicName`, `email` and `phone` are optional. `legacyId` can be a string or an integer.
- Returns `201` with the model.
  - `400`: a missing or blank `name`, a wrong type, a field over 255 characters, or a body that isn't JSON.
  - `409`: another model already has that `legacyId`.
- **Always send your `merdels.id` as `legacyId`.** It keeps the two rosters linked, and it makes retries safe: retrying a timed-out create returns `409`, which tells you the first attempt worked. Without a `legacyId`, a retry creates a duplicate model.
- A model can't be created already retired. Create it, then `PATCH` it.

### `PATCH /models/:id`: update or retire

Send only the fields you're changing: `name`, `publicName`, `email`, `phone`, `legacyId`, `retired`.

```bash
# update contact info
curl -s -X PATCH "$BASE/models/$MODEL_ID" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"email": "new@example.com"}'

# retire (or {"retired": false} to bring a model back)
curl -s -X PATCH "$BASE/models/$MODEL_ID" -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"retired": true}'
```

- Returns `200` with the updated model.
  - `400`: invalid body.
  - `404`: unknown or malformed id.
  - `409`: the new `legacyId` belongs to another model.
- **Retiring a model doesn't touch their existing assignments**, and doesn't stop them from being assigned again. `retired` means "don't solicit this model for arbitrary bookings" (and the new app's own "pick a model" UI hides them accordingly), not "never hire again" — an explicit assign call, like a booker arranging a one-off return, always goes through regardless of `retired`.

## Assignments

### `PUT /sessions/:id/models/:modelId`: assign

```bash
curl -s -X PUT "$BASE/sessions/$SESSION_ID/models/$MODEL_ID" -H "Authorization: Bearer $KEY"
```

- Returns `200` with `{ "sessionId": "…", "modelId": "…", "created": true }`. `created` is `false` if the model was already assigned, so retrying is safe.
  - `404`: unknown or malformed session or model id.
  - `409`: the session is canceled. (A retired model can be assigned — see `PATCH /models/:id` above.)
- On a new assignment the session's host (Session Manager) gets an email telling them a model was assigned.

### `DELETE /sessions/:id/models/:modelId`: unassign

```bash
curl -s -X DELETE "$BASE/sessions/$SESSION_ID/models/$MODEL_ID" -H "Authorization: Bearer $KEY"
```

- Returns `204` with no body, whether or not the model was assigned, so this is safe to retry too.
  - `404`: unknown or malformed session or model id.
- This works for retired models.

### Replacing a model

To replace a model, `PUT` the new one, then `DELETE` the old one. Assigning first means that if the new assignment fails (the session got canceled in the meantime, say), the session keeps its current model. There's no single "replace" call, so your updates and the Model Booker's manual changes in the new app can't overwrite each other.

## PHP

A minimal client for PHP 7.4 and later, using only the standard `curl` and `json` extensions. It was tested end to end against the API on PHP 7.4 and 8.3. Save it as `model-booking-client.php` and set `MODEL_BOOKING_API_KEY` in the environment; `MODEL_BOOKING_API_BASE` is optional and defaults to staging.

Each function returns data on success and throws a `RuntimeException` otherwise, with the HTTP status as the exception code: `404` unknown id, `409` conflict, `401`/`403` key problem.

```php
<?php
/**
 * Minimal Model Booking API client. PHP 7.4+, using the standard curl and json extensions.
 * Set MODEL_BOOKING_API_KEY in the environment and keep the key out of source control.
 */

function mb_base_url(): string
{
    return getenv('MODEL_BOOKING_API_BASE')
        ?: 'https://staging.d27yg9hidehduf.amplifyapp.com/api/model-booking';
}

/**
 * Sends one request and returns [HTTP status, decoded JSON body or null].
 * Throws on a network failure, on 401/403 (bad or under-scoped key) and on 5xx,
 * so callers only handle the statuses each endpoint documents.
 */
function mb_request(string $method, string $path, ?array $body = null): array
{
    $headers = [
        'Authorization: Bearer ' . getenv('MODEL_BOOKING_API_KEY'),
        'Accept: application/json',
    ];
    $ch = curl_init(mb_base_url() . $path);
    curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    if ($body !== null) {
        // (object) so an empty array is sent as {} rather than [].
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode((object) $body));
        $headers[] = 'Content-Type: application/json';
    }
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);

    $raw = curl_exec($ch);
    if ($raw === false) {
        throw new RuntimeException("$method $path failed: " . curl_error($ch));
    }
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    $decoded = $raw === '' ? null : json_decode($raw, true);
    if ($status === 401 || $status === 403 || $status >= 500) {
        throw new RuntimeException("$method $path: HTTP $status " . mb_error($decoded), $status);
    }
    return [$status, $decoded];
}

/** The "error" message from an error response, or '' if there isn't one. */
function mb_error($decoded): string
{
    return is_array($decoded) && isset($decoded['error']) ? $decoded['error'] : '';
}

function mb_fail(string $what, int $status, $body): RuntimeException
{
    return new RuntimeException("$what: HTTP $status " . mb_error($body), $status);
}

/**
 * Sessions in the window, keyed by id. A session missing from a later call has
 * moved out of the window; it was not canceled (canceled ones stay, with
 * status "Canceled"). Pass $days for the usual forward-looking window, or
 * $fromDate/$toDate ("YYYY-MM-DD") to reach past sessions instead.
 */
function mb_sessions(int $days = 60, ?string $fromDate = null, ?string $toDate = null): array
{
    $query = $fromDate !== null ? "from=$fromDate&to=$toDate" : "days=$days";
    [$status, $body] = mb_request('GET', "/sessions?$query");
    if ($status !== 200) {
        throw mb_fail('Listing sessions', $status, $body);
    }
    return array_column($body, null, 'id');
}

/**
 * Only the sessions whose modifiedAt is at or after $cursor (ISO 8601) —
 * pass the cursor you saved from your previous sync to skip re-fetching
 * everything that hasn't changed. $days/$fromDate/$toDate pick the window
 * the same way mb_sessions() does.
 */
function mb_sessions_modified_since(string $cursor, int $days = 60, ?string $fromDate = null, ?string $toDate = null): array
{
    $query = $fromDate !== null ? "from=$fromDate&to=$toDate" : "days=$days";
    [$status, $body] = mb_request('GET', "/sessions?$query&modified-on-or-after=" . rawurlencode($cursor));
    if ($status !== 200) {
        throw mb_fail('Listing sessions', $status, $body);
    }
    return array_column($body, null, 'id');
}

/** The full roster, retired models included. */
function mb_models(): array
{
    [$status, $body] = mb_request('GET', '/models');
    if ($status !== 200) {
        throw mb_fail('Listing models', $status, $body);
    }
    return $body;
}

/** Finds a model by your merdels.id. */
function mb_find_model_by_legacy_id($legacyId): ?array
{
    foreach (mb_models() as $model) {
        if ($model['legacyId'] === (string) $legacyId) {
            return $model;
        }
    }
    return null;
}

/**
 * Hires a model. Pass your merdels.id as $legacyId: then a retried call returns
 * the model the first call created instead of making a duplicate.
 */
function mb_hire_model($legacyId, string $name, ?string $email = null, ?string $phone = null, ?string $publicName = null): array
{
    [$status, $body] = mb_request('POST', '/models', [
        'legacyId' => (string) $legacyId,
        'name' => $name,
        'publicName' => $publicName,
        'email' => $email,
        'phone' => $phone,
    ]);
    if ($status === 201) {
        return $body;
    }
    if ($status === 409) {
        // Already hired, e.g. this is a retry of a request that timed out.
        return mb_find_model_by_legacy_id($legacyId);
    }
    throw mb_fail("Hiring $name", $status, $body);
}

/**
 * Updates a model. $changes holds any of name, publicName, email, phone, legacyId, retired,
 * e.g. ['email' => 'new@example.com'] or ['retired' => true]. Returns the updated model.
 */
function mb_update_model(string $modelId, array $changes): array
{
    [$status, $body] = mb_request('PATCH', "/models/$modelId", $changes);
    if ($status !== 200) {
        throw mb_fail('Updating model', $status, $body);
    }
    return $body;
}

/**
 * Assigns a model to a session (retired models included — retiring only hides
 * a model from default pick-a-model flows, it doesn't block an explicit
 * assign). Returns true if newly assigned, false if it already was.
 * Throws on 404 (unknown id) and 409 (canceled session).
 */
function mb_assign(string $sessionId, string $modelId): bool
{
    [$status, $body] = mb_request('PUT', "/sessions/$sessionId/models/$modelId");
    if ($status !== 200) {
        throw mb_fail('Assigning model', $status, $body);
    }
    return $body['created'];
}

/** Removes a model from a session. Succeeds whether or not it was assigned. */
function mb_unassign(string $sessionId, string $modelId): void
{
    [$status, $body] = mb_request('DELETE', "/sessions/$sessionId/models/$modelId");
    if ($status !== 204) {
        throw mb_fail('Unassigning model', $status, $body);
    }
}

/**
 * Links one of our sessions to yours by writing your sessions.id onto it as its
 * legacyId (null unlinks). Safe to retry. Returns the session.
 * Throws on 404 (unknown id) and 409 (another session already has that legacyId).
 */
function mb_link_session(string $sessionId, $legacyId): array
{
    [$status, $body] = mb_request('PATCH', "/sessions/$sessionId", [
        'legacyId' => $legacyId === null ? null : (string) $legacyId,
    ]);
    if ($status !== 200) {
        throw mb_fail('Linking session', $status, $body);
    }
    return $body;
}

/** Swaps one model for another. Assigns first, so if that fails the session keeps its model. */
function mb_replace(string $sessionId, string $oldModelId, string $newModelId): void
{
    mb_assign($sessionId, $newModelId);
    mb_unassign($sessionId, $oldModelId);
}
```

Using it:

```php
<?php
require 'model-booking-client.php';

// Mirror upcoming sessions into your own table.
foreach (mb_sessions(60) as $id => $session) {
    // $session['legacyId'] is your sessions.id: set by the migration, or by you with
    // mb_link_session(). null means a session created in the new app that you haven't linked.
    // your_session_at() and your_create_session() stand for your own code.
    if ($session['legacyId'] === null && $session['status'] === 'Scheduled') {
        $mySessionId = your_session_at($session['startTime']) ?? your_create_session($session);
        mb_link_session($id, $mySessionId);
    }
    $canceled = $session['status'] === 'Canceled';
    $assignedModelIds = array_column($session['models'], 'id');
}

// Hire (212 is your merdels.id), book, swap and retire.
$jane = mb_hire_model(212, 'Jane Doe', 'jane@example.com', '604-555-0100', 'Juniper');
mb_assign($sessionId, $jane['id']);
mb_replace($sessionId, $jane['id'], $otherModelId);
mb_update_model($jane['id'], ['retired' => true]);
```

## Audit trail

Every change made through the API is recorded in the new app's audit log under the API key's name, so changes from your tooling are distinguishable from ones the Model Booker makes by hand.
