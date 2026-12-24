# AI Bookkeeper Sync API

Azure Functions Node.js v4 API for offline-first ledger synchronization.

## Endpoints

- `GET /api/health`
- `GET /api/app-updates/latest`
- `GET /api/app-updates/{tag}/apk`
- `HEAD /api/app-updates/{tag}/apk`
- `POST /api/sync/push?ledgerId={optional-ledger-id}`
- `GET /api/sync/pull?cursor=0&limit=200&ledgerId={optional-ledger-id}`
- `GET /api/transactions/fx?ledgerId={ledger-id}&date=YYYY-MM-DD`
- `GET /api/family/ledgers`
- `POST /api/family/ledgers`
- `GET /api/family/members?ledgerId={optional-owned-ledger-id}`
- `POST /api/family/invitations?ledgerId={optional-owned-ledger-id}`
- `POST /api/family/invitations/{id}/accept`
- `PATCH /api/family/members/{id}?ledgerId={optional-owned-ledger-id}`
- `DELETE /api/family/members/{id}?ledgerId={optional-owned-ledger-id}`
- `PATCH /api/family/settings?ledgerId={optional-owned-ledger-id}`
- `GET /api/categories?ledgerId={optional-ledger-id}`
- `POST /api/categories?ledgerId={optional-ledger-id}`
- `POST /api/categories/import?ledgerId={optional-ledger-id}`
- `GET /api/profile`
- `PATCH /api/profile`
- `POST /api/profile/migrate`
- `GET /api/privacy/settings`
- `PATCH /api/privacy/settings`
- `POST /api/privacy/verify`
- `POST /api/privacy/migrate`
- `POST /api/inventory/unlock`
- `POST /api/inventory/extend`
- `GET /api/inventory?ledgerId={ledger-id}&month=YYYY-MM`
- `POST /api/inventory/people?ledgerId={ledger-id}`
- `PATCH /api/inventory/people/{profile-uuid}?ledgerId={ledger-id}`
- `PUT /api/inventory/entries/{entry-uuid}?ledgerId={ledger-id}`
- `DELETE /api/inventory/entries/{entry-uuid}?ledgerId={ledger-id}`
- `POST /api/inventory/entries/{entry-uuid}/confirm?ledgerId={ledger-id}`
- `GET /api/inventory/history?ledgerId={ledger-id}&month=YYYY-MM[&groupBy=CHANNEL]`
- `GET /api/inventory/stock-quote?ledgerId={ledger-id}&month=YYYY-MM&market={market}&symbol={symbol}`
- `GET /api/inventory/fx?ledgerId={ledger-id}&month=YYYY-MM`
- `GET /api/projects?ledgerId={ledger-id}`
- `POST /api/projects`
- `GET /api/projects/{project-id}/scope`
- `PUT /api/projects/{project-id}/ledgers/{ledger-id}`
- `GET /api/projects/{project-id}/stats?ledgerId={optional-ledger-id}`

The sync endpoints require an Entra External ID bearer token containing the
`sync.readwrite` delegated scope. The server derives ownership exclusively
from the signed token's `iss` and `sub` claims.

The original ledger keeps the owner's user UUID as its ledger UUID. The sync
endpoints accept an optional `ledgerId` query parameter. Omitting it resolves
the caller's default owned ledger, preserving legacy sync behavior. Supplying
it requires `OWNER`, `EDITOR`, or `VIEWER` access; viewers can pull but cannot
push. Family administration endpoints default the same way but only permit the
owner to select a ledger. `GET /api/family/ledgers` lists all owned and accepted
shared ledgers; `POST` creates an additional non-default owned ledger.
Changing a ledger between `PERSONAL` and `FAMILY` never changes transaction
ownership or versions. Converting to personal revokes members and invitations.

## Original transaction recorder

Transaction responses add optional, nullable `recordedByUserId`,
`recordedByDisplayName` and `recordedByEmail`. The canonical original recorder is
derived from the authenticated caller's `resolveLedgerAccess.userId` on insert,
not the ledger owner and never client input. Edits, idempotent retries and
conflicts preserve that original attribution. Input recorder metadata is stripped
before write validation; ordinary transaction fields remain strictly validated.

The recorder UUID and an email fallback are stored additively in the existing
`ledger_transaction.payload` JSON. No PostgreSQL schema migration is required.
Reads join current cloud profile names and account email only after selecting
authorized ledger rows; sync paging retains explicit outer server-version order.
Existing rows without reliable provenance remain unknown rather than being
backfilled as the owner or the next editor. A missing/invalid creator ID does not
become a known recorder merely because an email string exists.

## Transaction currency snapshots

Transaction `amount` remains the **fixed CNY bookkeeping amount**, including for
old clients and every existing monthly/category/trend/project aggregate. Web
manual entry defaults to CNY and also supports HKD and USD. Foreign transactions
add one optional, nullable `foreignAmount` object to the existing JSON payload:

```json
{
  "amount": 20,
  "foreignAmount": {
    "currency": "USD",
    "amount": "10.00",
    "rate": "0.5",
    "rateDate": "2026-10-15"
  }
}
```

The nested amount is the positive original amount, serialized as a two-decimal
string. `rate` is **foreign currency units per CNY 1**, exactly matching the
reference provider's direction; it is not CNY per foreign unit. Reference rates
and manual rates use decimal strings with up to 6 integer and 14 fractional digits.
The rate date is the actual publication date, or null for a manual override.
Conversion divides original minor units by that exact rate, rounds HALF UP once,
and verifies that the result is representable in the existing numeric CNY field
without losing a cent. Missing, zero-result, malformed, unsupported or mismatched
foreign data is rejected rather than treated as CNY or a 1:1 rate.

Omitted/null foreign details mean CNY on a new record. On an existing foreign
record, omitted details preserve the existing snapshot when the CNY amount is
unchanged, including legacy note/category/date edits, retries and soft deletes.
A legacy amount change is rejected with HTTP 400
`currency_client_update_required`, so older Android clients retain an explicit
failed sync rather than erasing foreign data. Their existing unknown-field-tolerant
reader still displays the correct CNY value. A currency-aware client can explicitly
send a new snapshot or null to switch back to CNY. Recorder, project, optimistic
version and ledger-access behavior remain unchanged.

`GET /transactions/fx` requires ordinary Entra authentication and read access to
the requested ledger, not an inventory grant or an inventory passcode setting.
Access is rechecked after fetching. The endpoint reuses the bounded public ECB/
Frankfurter provider with a calendar-day request, `no-store` responses, five-second
upstream deadline, 32-date cache and 8 pending-date bound. Only the date and fixed
CNY/HKD/USD currency codes go upstream, never amounts, merchants, users or grants.
Future dates are capped at today for the provider request; the response
`requestedDate` remains bound to the client's selected date and `date` reports the
actual reference day. Existing inventory month-end semantics remain unchanged.

No database migration, backfill, new grant or AI activation is required: the
snapshot lives in `ledger_transaction.payload`. Deploy the compatible backend
before Web. Once foreign transactions exist, do not roll back to a backend that
can discard `foreignAmount` on legacy writes.

The backend and Web currency release was deployed on **2026-10-16**, without a
database migration or permission/configuration changes. The active backend package
is `ee89a240-aab6-440e-9b9a-b0a38efe88e1.zip`, with 7,679 file contents matching the
approved archive. Existing 30 app settings and 37 functions were preserved;
`transactionFx` is the only added function, for 38 total. Public database access
remains disabled and the new anonymous FX request is rejected with HTTP 401.

## Shared project tags

`PROJECTS_ENABLED` defaults to `false`. Projects are a separate transaction tag
dimension, not a replacement for ledgers, categories, dates or monthly totals.
Migration `013_projects.sql` adds `project_definition` and
`project_ledger_binding`; it does not rewrite financial rows. Runtime access is
only `SELECT, INSERT` on definitions and `SELECT, INSERT, UPDATE` on bindings.
The migration runner supports selecting only `013_projects.sql` and its grants;
do not replay earlier completed migrations or enable database public access.

Project identity/name is shared, while enable/start/end/version settings belong
to each ledger. Creation defaults to the caller's current writable ledgers,
never all site accounts or inaccessible ledgers. Explicit targets are validated
atomically. Both OWNER and EDITOR can manage their ledger's binding; VIEWER can
read but not change it. Adding an existing project to another writable ledger
requires write-authorized visibility of the project. Scope and statistics return
only currently accessible ledgers, without hidden-ledger names or counts.

Enabled bindings with inclusive optional start/end dates apply in
`Asia/Shanghai`. Defaults are evaluated at new insertion time, not by changing
the transaction's financial date. Config writes serialize their low-volume
cross-owner lock acquisition and recheck target ACLs; versions prevent stale
updates. Project statistics use SQL numeric arithmetic, ignore deleted records,
and count a matching transaction once even when it has several tags.

`projectIds` is writable and optional, unlike recorder metadata:
- omitted or null: use current defaults on CREATE, preserve existing tags on EDIT;
- explicit `[]`: deliberate opt-out, never automatically restored;
- explicit IDs: manual assignment to projects associated with that ledger,
  including ended or disabled projects.

Idempotent retries keep previously assigned tags even if project dates change.
Disabled service mode does not read project tables for ordinary defaults and
preserves existing tags; it rejects new nonempty tag assignments instead of
trusting or dropping them. Scope creation is bounded to 100 ledgers and each
transaction to 50 project IDs; excess active defaults fail explicitly, never
truncate silently. Project metadata bodies are limited to 16 KiB; sync requests
retain a larger bounded envelope for existing 200-row batches.

Project API responses contain `projectId`, `ledgerId`, `name`, `enabled`,
`startDate`, `endDate`, `timeZone`, `version`, `active`, and `canEdit`. Stats return
exact decimal-string income/expense/balance plus transaction counts, per visible
ledger and overall. Existing income-display privacy remains a client display
gate; project management never unlocks inventory or changes those rules.

## Official Android update distribution

The two `app-updates` routes are public and do not use Entra, user information,
PostgreSQL, or a GitHub token. They relay only official releases from
`yaerda/ai-bookkeeper`; callers cannot supply a repository, upstream URL, or
authentication headers. No local APK is uploaded or republished.

`GET /app-updates/latest` returns a sanitized GitHub-compatible object with
`tag_name`, `html_url`, `body`, `published_at`, and exactly one selected `assets`
entry. An asset contains `name`, `browser_download_url`, positive integer `size`
in bytes, and the original `sha256:<64 hex>` `digest` when GitHub supplies one.
The `browser_download_url` remains the **original official GitHub URL**, not the
relay URL. Selection prefers `ai-bookkeeper-latest.apk`, then the tag's versioned
`ai-bookkeeper-{version}-release.apk`, then another safe `*-release.apk`; debug,
unsigned, unaligned, unfinished, draft, and prerelease artifacts are not selected.

Clients derive the relay URL from their configured trusted first-party API base
plus `/app-updates/{urlencoded-tag}/apk`, retaining the official GitHub asset URL
as fallback. The production API base is
`https://aibookkeeper-sync-prod-yaerda.azurewebsites.net/api`. This source change
does not deploy these routes, change the hosting region, or establish a mainland
China performance guarantee. An East Asia first-party host and any regional
performance measurements are deployment decisions, not an untrusted proxy.

`GET` and `HEAD /app-updates/{tag}/apk` resolve
`/repos/yaerda/ai-bookkeeper/releases/tags/{tag}`, never whichever release happens
to be latest. Tags must match `^v?\d+(?:\.\d+){1,3}$` and be at most 32 characters.
`HEAD` follows upstream **HEAD** redirects and verifies type and length without
reading the APK. `GET` streams the bytes through this API, not a redirect back
to GitHub. Both return `application/vnd.android.package-archive`, verified
`Content-Length`, a safe attachment filename, and public one-hour cache headers.
When a digest exists, responses include a digest-based `ETag` and RFC 9530
`Content-Digest`. Range requests are not supported; downloads are full responses.

The relay accepts at most 200 MiB per APK. Initial asset URLs must identify the
exact repository, tag, and filename over HTTPS. Up to five redirects are allowed
only to `github.com`, `release-assets.githubusercontent.com`, or
`objects.githubusercontent.com`; GitHub redirects must retain the original
repository/tag asset path. Other hosts (including private IPs), HTTP, userinfo,
nonstandard ports, and fragments are rejected. Authorization, cookies, signed
redirect URLs, and upstream response headers are never returned to clients.

Downloads validate upstream status, binary media type, uncompressed length, ZIP
magic, actual byte count, and SHA-256 when present. The last chunk is withheld
until EOF and digest verification, so truncation, oversize, and corruption cannot
cleanly satisfy the advertised length. Failures before streaming return a
sanitized JSON error: 400 for invalid tags, 404 for unavailable releases/APKs,
and 502/503 for invalid or unavailable upstream responses. Once streaming has
started, failures error the stream rather than return an empty successful file;
clients must still verify final length and SHA-256 before installation.

Only sanitized public metadata is cached in each worker: latest for five minutes,
per-tag for one hour, at most 32 entries, and at most eight distinct metadata
requests in flight. Concurrent requests for the same key coalesce; failures,
APK bytes, and signed redirects are not cached. GitHub's unauthenticated rate
limits can therefore still produce 503 during cold starts or scale-out.
Metadata requests have a ten-second deadline; APK transfers have a three-minute
total deadline and a 30-second idle-read deadline. Cancellation of the returned
response stream aborts and releases the upstream fetch, including blocked reads.

The function module calls `app.setup({ enableHttpStream: true })` at startup;
returning a `ReadableStream` without that opt-in makes the SDK buffer it for RPC.
This app-wide SDK setting requires Azure Functions Host v4.28 or newer and does
not change authentication rules. The installed SDK exposes no public
`HttpRequest` disconnect signal, and its HTTP proxy does not itself connect
socket close/backpressure to response-stream cancellation. Verify actual hosted
disconnect propagation, memory/backpressure behavior, and download timeouts in
a deployment smoke test; deterministic handler tests cannot establish those
host guarantees. The relay deadlines bound upstream work even if cancellation
is not propagated by the host.

Targeted deterministic tests (no live GitHub calls):

```powershell
.\node_modules\.bin\tsx.cmd --test test\appUpdates.test.ts
npm run build
```

## Ledger categories

Category records are scoped by ledger, with a unique `(ledger_id, type, name)`.
Readers use the same membership checks as transaction reads; creating or importing
categories requires `OWNER` or `EDITOR`. A category ID is a cloud catalog ID, never
an Android Room ID. Legacy transactions keep their original category snapshots.

`GET` returns `{ categories }` with `id`, `name`, `type`, `icon`, `color`,
`sortOrder` and `isSystem`. Each ledger starts with Android's 16 defaults and also
retains valid historical custom categories. `POST` takes
`{ name, type, icon, color, sortOrder? }` and returns `{ category }`.
Names are trimmed and whitespace-normalized. Duplicate names within the same
transaction type return the existing definition rather than overwriting it.

`POST /categories/import` takes `{ categories: [...] }` (at most 200 per request)
and returns the merged catalog. It adds missing definitions without replacing
server metadata. Android imports its offline categories only into its own default
ledger, including unused custom categories, and pulls cloud definitions before
merging transactions. Accepted family members read the shared ledger's catalog;
their private categories are not imported into it.

## Cloud account display names

Account profiles are owned by the authenticated, resolved `app_user`, not by a
caller-supplied account/user ID or ledger. They require the existing Entra bearer
authentication only: no passcode, inventory grant or family role is required.
The name is shared across the account's devices and ledgers. This is an
AI Bookkeeper display override, **not** an Entra/Microsoft profile or email rename,
and it does not introduce an Android privacy lock.

`GET /profile` returns exactly
`{ initialized: boolean, displayName: string | null, version: number }`.
No stored row returns `{ initialized: false, displayName: null, version: 0 }`
without creating a profile row. Stored rows return `initialized: true` and a
positive JavaScript-safe integer version.

`PATCH /profile` accepts strictly `{ displayName: string | null, version: number }`.
A string is normalized using JavaScript `trim().replace(/\s+/g, " ")`, with no
case folding or Unicode compatibility normalization. Its normalized length must
be 1–50 JavaScript UTF-16 code units (a supplementary character such as an emoji
counts as two). Invalid Unicode/literal NUL is rejected before PostgreSQL.
`displayName: null` explicitly restores the login/email fallback while retaining
an initialized row. Initial creation expects version `0`; later edits require the
current version and increment it. Stale versions and exhausted safe-integer
versions return 409 `profile_changed`, never silent overwrites or wrapping.

`POST /profile/migrate` accepts strictly `{ displayName: string }` for a one-time
old-browser import. It atomically inserts only when no profile row exists.
Otherwise it returns the existing remote DTO without changing name, version or
timestamps. In particular, a cleared null row cannot be resurrected by a stale
browser. Per-account transaction/advisory locks serialize setup, edits and
migrations. Every profile response/error uses `Cache-Control: no-store`; invalid
requests return 400, rejected authentication 401, and unexpected failures a
sanitized 500.

`GET /family/members` adds the existing optional `displayName` field only when
that member has a non-null remote override. IDs, `userId`, email, role, invitations
and owner-only access stay unchanged; the response is also no-store. Inventory
USER names prefer the remote name and otherwise use `app_user.normalized_email`,
including referenced historical members. USER versions remain null. Name-only
inventory PROFILE people are completely separate: they never create account
profiles, users, principals, membership, invitations or access rights.

`GET /family/ledgers` also joins the owner's current account profile by immutable
user ID. Authorized ledger rows include optional `ownerDisplayName`, and pending
invitation rows include optional `inviterDisplayName`. Names are read on every
request, so later changes or explicit clears propagate without re-inviting
members. `ownerEmail`, `inviterEmail`, ledger names, IDs and roles are unchanged.
Missing or cleared names fall back to the existing email on clients; the response
uses `Cache-Control: no-store`. This reuses migration 010 and its existing read
permission; it requires no new migration or database-network change.

Implementation interfaces:

- `src/shared/profileModels.ts`: `AccountProfile`, `AccountProfilePatchInput`,
  `AccountProfileMigrationInput`, `normalizeDisplayName`, and strict schemas.
- `src/shared/profileService.ts`: `getAccountProfile(client, identity)`,
  `updateAccountProfile(client, identity, input)`,
  `migrateAccountProfile(client, identity, input)`, and
  `AccountProfileConflictError`; callers supply the existing transaction's
  `PoolClient`.
- `src/functions/profile.ts`: `createAccountProfileHandlers(dependencies)` returns
  `accountProfile` (GET/PATCH) and `accountProfileMigrate` (POST). Its
  `AccountProfileEndpointDependencies` contains the existing `authenticate`,
  `getConfig`, and generic `transaction` functions.

## Account privacy settings

Privacy belongs to the authenticated `app_user`, not to a ledger or an email
address supplied by a client. `GET /privacy/settings` returns only
`{ initialized, hasPasscode, requireOnLogin, requireForIncome, version }`,
with `Cache-Control: no-store`; it never returns a hash or salt.

`PATCH` requires the current `version`, both privacy flags, and `currentPasscode`
when a passcode already exists. `newPasscode` creates or replaces a passcode;
`clearPasscode: true` clears it with both flags disabled. Stale versions return
409. `POST /privacy/verify` accepts `{ passcode, version }` and returns
`{ verified: true, version }` only after verification.

New passcodes use salted PBKDF2-HMAC-SHA256 with 600,000 iterations. Plaintext is
not persisted. Verification and settings changes share a per-account throttle:
five incorrect attempts lock verification for five minutes. Failed-attempt
updates must commit even when the HTTP result rejects the passcode.

`POST /privacy/migrate` imports the legacy browser's 120,000-iteration verifier
only if no settings row exists. The old salt is a hexadecimal string encoded as
UTF-8 when deriving the key, not hex-decoded bytes. Explicitly clearing a cloud
passcode retains the settings row, so stale browsers cannot restore it.

The passcode is an additional Web privacy gate. It does not alter Entra login,
transaction API authorization, or Android authentication.

## Protected monthly household inventory

Inventory is separate from transactions and requires both an Entra bearer token
and a sensitive-display grant, initially five minutes. `POST /inventory/unlock` accepts only
`{ passcode, version }`, uses the existing account privacy verifier/PBKDF2 upgrade
and **commits** failed verification attempts to the same shared throttle.
The account must have a passcode and `requireForIncome: true`; otherwise it returns
412 `privacy_setup_required`. Incorrect codes return 403 `invalid_passcode`,
stale privacy versions return 409 `settings_changed`, and shared lockout returns
429 `locked` with `Retry-After`. It never enables privacy options implicitly.
The existing `/privacy/verify` login contract is unchanged.

Successful unlock returns exactly
`{ verified: true, version, grant: { token, expiresAt } }`. The token is 32 random
bytes encoded as base64url; only its SHA-256 hash, account ID, privacy version
and creation/expiry timestamps are persisted. No signing secret is needed.
Issuing a grant removes at most 100 expired grants for that account only.

Except for account-level `/inventory/unlock` and `/inventory/extend`, inventory
routes require **explicit** `ledgerId` and
`X-Inventory-Grant`. Grants are account-scoped, so a grant can be used across that
account's authorized ledgers, but never by a different family member (even with
the same email). Every operation checks the current privacy version, passcode,
income flag and expiry, then uses the existing ledger access resolver. Authorization
is checked again after inventory-lock waits and after FX/stock provider work, so an
earlier valid grant/role does not authorize a queued response or edit. Missing,
expired or revoked grants return 423 `privacy_locked`. `OWNER`/`EDITOR` can edit
entries; `VIEWER` can read. Only `OWNER` can create, rename or archive inventory
profiles. Every inventory response, including errors and FX, has
`Cache-Control: no-store`. Clients must also hide sensitive displays on expiry
and must not persist the grant or decrypted inventory.

`GET /inventory` returns
`{ ledgerId, month, currentPersonId, role, people, entries }`, matching
`web/src/inventory/types.ts`. Months are `YYYY-MM` in 1900–2200.
`currentPersonId` is `user:<resolved-app-user-UUID>`; names for real users prefer
their cloud account profile, falling back to server `normalized_email`.
People include the ledger owner, current accepted members, inventory-only
profiles and historically referenced departed members marked inactive (including
removed/reassigned monthly records, so historical trend filters retain names). USER versions are
`null`; PROFILE versions are positive integers.

`POST /inventory/people` accepts only `{ name }`. A profile ID is
`profile:<UUID>`; PATCH uses the **bare UUID** and
`{ name, active, version }`, returning `{ person }`. Names are NFKC/whitespace
normalized and limited to 100 characters. Names are case-insensitively unique
per ledger, including archived names; duplicates or stale profile versions return
409. Profiles never create `app_user`, `auth_principal`, `ledger_member`,
invitations or login/access rights. Archiving retains financial history.

PUT takes `{ month, expectedRevision, ...InventoryEntryDraft }` and returns
`{ entry }`. Draft fields are `personId`, `name`, `channelType`, `channelName`,
`assetClass`, `currency`, `balance`, nullable `insurance`, nullable `position`,
optional nullable `lendingDirection`, and optional nullable `note`. Names/channel labels are normalized and limited
to 100 characters. Channels are `WECHAT`,
`ALIPAY`, `BANK`, `BROKER`, `INSURANCE`, `OTHER`; asset classes are `DEPOSIT`,
`WEALTH`, `INVESTMENT`, `LENDING` (insurance always uses `INVESTMENT`). Currency defaults
to `CNY`; only `CNY`, `HKD` and `USD` are supported. Money is a **decimal string**,
nonnegative with at most 14 integer digits and two decimals, serialized with
two decimals. Exponents, numeric JSON values and leading-zero strings are
rejected. `balance: null` means unvalued, never zero.

`LENDING` is the Web “拆借” class and requires `lendingDirection: "BORROWED"`
(收储, negative contribution) or `"LENT"` (出借, positive contribution).
Other classes require a null/omitted direction. Stored and input `balance` remain
nonnegative magnitudes: the direction supplies the sign for displayed amounts,
group totals, ordering, FX and historical values. Null valuation stays null.
Every returned entry includes nullable `lendingDirection`; legacy rows have null.
Directions belong to monthly snapshots and survive carry, confirmation and
tombstones. A later explicit change of direction never rewrites an earlier month.
Omitting direction when editing an existing lending row cannot silently turn a
liability into an ordinary positive asset; legacy edits receive a refresh-required
conflict unless an explicit, valid direction/class change is supplied.

Apply `015_inventory_lending.sql` before deploying this backend and Web. It adds
the nullable direction column and expands the existing class constraint, without
backfilling balances, changing revisions/timestamps, or adding grants. The existing
unsigned-balance constraint and insurance/stock compatibility constraints remain.
Migration 015 and the channel/lending backend and Web release were deployed on
**2026-10-16**, in schema → backend → Web order. The private-network migration
preserved existing entries, notes, revisions, timestamps and ACLs; its temporary
container and subnet were removed. Public database access remains disabled.
Production migrations 014 and 015 are complete and must not be replayed.

The earlier lending rollout archive had 7,677 files matching its approved package;
all 30 app settings and 37 function registrations were preserved. For Flex Consumption,
resolve the active package from deployment storage `kudu-state.json`:
`ActiveDeploymentId` → `Deployments[id].UploadedPackageName`, requiring a complete,
successful deployment. Do not assume the active blob is named `released-package.zip`;
that rollout used `04158b25-607d-4e55-83c1-5bb37675fa37.zip`; see the currency rollout
above for the newer active package.
Read deployment state in memory and retain only selected non-secret metadata.
Archive compression may differ, so compare individual file hashes rather than only
whole-ZIP hashes. Remote/Oryx build remained disabled.

`note` is an optional monthly entry remark, not a global asset description or
transaction note. PUT accepts a string or `null`; every returned entry includes
`note: string | null`, including migrated legacy rows (`null`). Strings are limited
to **300 JavaScript UTF-16 code units before trimming** (an emoji outside the BMP
uses two units). Surrounding JavaScript whitespace is trimmed; internal spaces,
tabs, CR/LF, Unicode and emoji are preserved without NFKC normalization. Empty or
whitespace-only strings and explicit `null` clear the note to canonical `null`.
Non-string/non-null values, overlong input, NUL, C0/C1 controls other than tab,
CR and LF, and unpaired UTF-16 surrogates return 400 `invalid_request`.

Omitting `note` is **not** a clear: old/cached clients retain the effective note at
the selected month, including on inherited edits; a new entry with omission gets
`null`. Notes share the entry's month, revision and authorization checks. Automatic
carry-forward, confirm-unchanged, stock valuation updates and tombstones preserve
them. An explicit clear carries as `null`; neither editing nor deleting a month
rewrites earlier months or later explicit/confirmed snapshots. A later explicit
snapshot that reappears after a tombstone retains its own note. Stale/retried
writes still return the existing revision conflict rather than overwriting notes.
Notes are excluded from aggregate history responses, quote-provider requests,
transactions and sync records.

`expectedRevision: 0` requires a new entry UUID within the ledger, including no
future or tombstoned snapshots for that ID. Otherwise the effective revision at
the selected month must match; stale edits return 409 `revision_conflict`.
DELETE takes `{ month, expectedRevision }` with a positive revision and returns
`{ removed: true }`; it writes a tombstone rather than erasing earlier months.
Each edit receives a new globally increasing safe-integer revision. Transactions
and per-ledger shared/exclusive advisory locks serialize inventory reads/writes.
GET selects each entry's latest stored month at or before the requested month,
ignores effective tombstones, and returns `month`, `sourceMonth`, `carried`,
`revision`, `updatedAt`. It creates no snapshots. An earlier correction affects
future inheritance only until the next explicit snapshot. Carried values are
not automatically reviewed. New person targets must be active in the ledger;
an existing entry may retain its unchanged historical person.

Insurance plans carry forward with balances but never create transactions or
derive cash value. Fields are `premiumStartYear`, nullable `premiumYears`
(ongoing), `premiumMonth`, positive `annualPremium`, nullable `benefitStartYear`,
nullable `benefitYears`, `benefitMonth`, and nullable `annualBenefit`. Years are
1900–2200, durations are 1–200 or null, and payment months are 1–12. Benefit
start/amount must be paired, benefit start cannot precede premium start, and
expected benefit may be zero. An insurance channel without a schedule can store
just its independently valued nullable cash balance.

### Explicit session extension

`POST /inventory/extend` is account-level (no `ledgerId`). It requires the bearer
and `X-Inventory-Grant`, plus strictly `{ version, minutes: 5 | 10 }`, and returns
the same `{ verified: true, version, grant: { token, expiresAt } }` DTO as unlock.
The new session starts at renewal time for the selected duration; initial unlock
remains five minutes. There is **no automatic renewal or ten-second grace period**.
The Web client may warn ten seconds before its current deadline, but without a
successful explicit extension it must hide at that original deadline.

Renewal requires an already-valid, current account/settings-version grant. The
service locks the old grant row, checks expiry again, and atomically consumes its
one-time renewal right via `extended_at`. Concurrent renewals yield one success
and a 409 `grant_already_extended`; wrong input versions return 409
`settings_changed`, while expired, revoked or wrong-account grants return 423.
The old token remains readable until **its original expiry**, supporting in-flight
saves while the client swaps tokens. It is neither extended nor revoked by renewal.
The replacement token is random/hash-only as before. A failed insert rolls back
the consumed marker. Renewal never verifies a passcode, resets the shared throttle,
changes privacy flags or adds an Android privacy lock.

### Broker positions and frozen quote provenance

`position` is either null or a strict `{ market, symbol, shares }` draft.
Markets are `CN_SH`, `CN_SZ`, `HK`, `US`, with required original currencies
`CNY`, `CNY`, `HKD`, `USD`. Positions require `BROKER` + `INVESTMENT`.
CN symbols have six digits; HK accepts 1–5 digits and returns five digits;
ordinary US stock/ETF tickers are uppercase, at most 15 characters, with one
optional dot/hyphen suffix. URLs, arbitrary provider parameters and client
quote/price/timestamp injection are rejected.

Shares are nonnegative decimal strings, up to 12 integer and eight fractional
digits, preserving fractional ESPP holdings. Unit prices are positive decimal
strings up to eight integer and six fractional digits. Server scaled-BigInt
arithmetic multiplies them and rounds **HALF UP** to two currency decimals,
checking the rounded result against the existing 14-integer-digit balance cap.
There is no floating-point multiplication of accounting values.

Stock PUT first checks write access, person and revision in a short transaction,
fetches a quote **outside DB locks**, then rechecks authorization/revision and
atomically persists computed balance plus provenance. Client `balance` is not
trusted for stock valuation. Returns include `position: { market, symbol, shares,
quote }`; every legacy/non-stock row returns `position: null`.
Omitted `position` remains accepted for old manual/non-stock clients, but an old
client cannot silently strip an existing stock row: it receives 409
`client_refresh_required`. Explicit `position: null` switches to manual valuation
using the supplied balance. Manual broker cash/class/currency behavior is unchanged.

`GET /inventory/stock-quote` returns `StockQuote` directly: market, canonical
symbol, requested valuation month, currency, decimal unit price, provider
`quotedAt`, actual `fetchedAt`, source, nullable name, `LATEST`/`MONTH_END`,
nullable `delayMinutes`, and market time zone. Current/future market-calendar
months use the latest available regular-session quote—not a future forecast.
Past months use raw unadjusted daily closing bars, never today's price or
split/dividend-adjusted history with historical quantities.

**GET, history and confirmation never reprice stored rows.** Stock quantities
and corporate-action/share-count changes are user supplied; there is no automatic
split adjustment. `POST /inventory/entries/{id}/confirm` accepts only
`{ month, expectedRevision }` with a positive effective revision. Under the normal
grant/ledger/write locks it copies all effective fields unchanged, including
old shares, quote price, quote month, quote/fetch timestamps, insurance schedules
and balance, into a new current-month revision. It makes no provider request and
allows unchanged archived person references. Old non-stock clients may still
confirm through PUT. A quote's month may remain older than the confirmed entry's
source month; that does not make the quotation fresh.

### Quote provider evidence and limits

No quote wrapper or new runtime dependency is used. Only public market/symbol/date
information is sent upstream—never shares, balances, labels, person/account/ledger
IDs, bearer tokens, inventory grants or other client headers.

- Latest: fixed HTTPS Yahoo chart v8 host `query1.finance.yahoo.com`, reading
  **`meta.regularMarketPrice` and `meta.regularMarketTime`**, not OHLC timestamps,
  post-market values or `fulldayPrice`. Returned symbol, currency, market/exchange,
  equity/ETF type and time zone must match. Unknown delay stays null; quotes are
  not labeled guaranteed real-time. Quotes over 14 days old or more than one
  minute in the future are rejected.
- History: fixed HTTPS Tencent
  `web.ifzq.gtimg.cn/appstock/app/fqkline/get` with an empty adjustment suffix and
  a bounded full-month `day` request. Only unadjusted `day` bars are accepted;
  `qfqday`/`hfqday` responses are rejected. CN/HK/US metadata independently verifies
  symbol, currency and stock/ETF type. US metadata resolves validated listing
  suffixes (e.g. `NVDA.OQ`, `MS.N`, `SPY.AM`, `BRK.B.N`) before requesting raw bars.
  Bar dates must be ordered, unique and within the requested month; inconsistent
  OHLC, empty data or a last bar over 14 days before month end returns 503.
  A daily bar provides a **calendar date**, encoded at market midnight in
  `quotedAt`, not a fabricated last-trade/closing timestamp. `kind: MONTH_END` and
  the source identify this; Web displays its market-calendar date only.

Public-only probes on **2026-09-06** verified the implemented latest adapter for
`600519.SS`, `000001.SZ`, `0700.HK`, `AAPL`, and the raw historical adapter:

| Market / public example | Requested month | Returned bar date | Raw close |
| --- | --- | --- | --- |
| CN_SH `600519` | 2024-05 | 2024-05-31 | CNY `1648.45` |
| CN_SZ `000001` | 2024-05 | 2024-05-31 | CNY `11.11` |
| HK `00700` | 2014-04 | 2014-04-30 | HKD `483.2` |
| US `NVDA` | 2024-05 | 2024-05-31 | USD `1096.33` |

Additional public metadata/bar probes covered CN `510300`, HK `02828`, and US
`MS`, `MSFT`, `SPY`, `BRK.B`. NVIDIA's raw pre-split sample is important:
its [issuer announcement](https://nvidianews.nvidia.com/news/nvidia-announces-financial-results-for-first-quarter-fiscal-2025)
documents the June 2024 ten-for-one split. Yahoo chart history is not assumed
unadjusted merely because `includeAdjustedClose` is false; it is never used here
for past-month valuation. These are public reference examples, not holdings.

Requests refuse redirects and non-allowlisted hosts, have an eight-second total
deadline (including both US history requests), a 128-KiB per-response bound,
explicit reader cancellation/cleanup, and at most eight distinct requests in
flight. Public result cache: at most 128 keys, 60 seconds latest / six hours
historical. Cache hits preserve original `fetchedAt`; failures are not cached.
These public, undocumented endpoints have no availability or coverage SLA.
Delisted/suspended instruments, unknown listing formats, missing raw history,
rate limiting or schema changes produce explicit 503 `stock_quote_unavailable`;
users can retain/confirm old values or explicitly switch to manual valuation.
Availability from a developer probe does not establish production-region access
or provider redistribution/usage rights; operators must review those separately.

### Read-only monthly trend/history

`GET /inventory/history?ledgerId&month` returns `{ ledgerId, month, points }`.
It computes the last twelve months ending at the requested month, clipped at
`1900-01`, in chronological order—including unvisited or empty months. There is
no financial copying during GET, scheduled backfill, or historical repricing.
Each month's latest non-removed snapshot per entry contributes to groups keyed
by `{ personId, assetClass, currency }`. Each group returns:

- `total`: exact two-decimal SUM string, with aggregate precision beyond the
  per-entry input cap; null only when all present entries are unvalued.
- `count`, `confirmed`, `carried`, `unvalued`: safe integer counts;
  `confirmed + carried = count`, using source month versus point month.
- `values`: each valued effective entry's two-decimal signed contribution,
  including zero; null balances, absent entries and tombstones are excluded.
  No entry IDs, holdings or quotes are included in this array.

The new Web opts in with `&groupBy=CHANNEL`. That response also includes
`groupBy: "CHANNEL"` and groups by `{ personId, assetClass, currency, channelType }`,
returning `channelType` on every group. Different named banks or wallets within a
type are combined, while a historical channel reassignment takes effect only from
its snapshot month. Omitting the parameter retains the legacy grouping and response
shape, so cached clients are not broken by splitting an existing group into duplicates.
The new Web requires the discriminator and rejects missing/invalid channel metadata
instead of attributing unknown balances to an arbitrary channel.

Only lending groups may have signed negative contributions: `BORROWED` negates each
stored magnitude before SQL aggregation; `LENT` and ordinary assets remain positive.
Both `values` and `total` follow this rule, including exact cancellation to zero.
The Web still rounds FX **per signed entry**, including when the native net total is
zero; e.g. two borrowed USD `0.01` and a lent USD `0.02` can produce a nonzero CNY
rounding residual. Neither missing valuation nor missing FX is replaced with zero.

`values.length = count - unvalued`; `total` is their exact native sum, or null
when all present entries are unvalued. For exact parity with current inventory
totals, Web converts **each value** to target minor units, rounds that entry,
then sums. Converting the group total once is not equivalent: two USD `0.01`
entries can convert to CNY `0.14` entry-by-entry versus `0.13` as one group.
The PGlite/Web-helper regression tests assert this distinction for historical
snapshots, including zeros, nulls, reassignment and removals.

`participants` includes unique user/profile IDs from any stored monthly history
on/before that point, including tombstones and prior assignments. Thus Web can
distinguish no history yet from zero after removals. Absent groups are not
fabricated zero-valued holdings; currencies are never mixed. Departed user labels
remain available in the snapshot people list. Web performs selected person/class
filtering and optional dated FX using the existing protected FX endpoint.
Channel toggles apply before FX requirements and aggregation. Optional MoM/YoY
amount comparisons retrieve the preceding twelve-month range through the same
authorized, `no-store`, abortable history API; only required baseline FX months are
loaded, with the existing three-request concurrency bound. Missing/incomplete
baselines produce an unavailable comparison rather than a fabricated zero.

Interfaces added: `StockPositionDraft`, `StockPosition`, `StockQuote`,
`StockQuoteRequest`, `stockPositionBalance` and strict schemas in
`src/shared/stockModels.ts`; `createStockQuoteService({ fetch, now, ...limits })`,
`getStockQuote`, `parseYahooLatest`, `parseTencentMonthEnd` in
`src/shared/stockQuoteService.ts`. `InventoryEndpointDependencies` now includes
`getStockQuote(request)` (only market/symbol/month). New handler exports are
`inventoryStockQuote`, `inventoryEntryConfirm`, `inventoryHistory`,
`inventoryExtend`; service exports include `prepareInventoryEntryWrite`,
`confirmInventoryEntry`, `getInventoryHistory`, and `extendInventoryGrant`.

### Dated reference FX, not financial-data uploads

The protected FX route returns
`{ base: "CNY", source, requestedDate, date, rates: { CNY: "1", HKD, USD } }`;
all rates are decimal strings and express currency units per CNY.
`requestedDate` is the selected month's end capped to the current **UTC** date.
The fixed upstream is
`https://api.frankfurter.dev/v1/<YYYY-MM-DD>?base=CNY&symbols=HKD,USD`,
the maintained [ECB-sourced Frankfurter v1 API](https://frankfurter.dev/v1/).
`date` is the actual provider date, which may precede the request on holidays or
weekends. Invalid/future dates, wrong base, missing or nonpositive/nonfinite rates
and upstream failures return 503 `fx_unavailable`, never a made-up 1:1 rate.

Only the public date and fixed currencies leave the API; no caller headers,
names, balances, people or ledger IDs reach the provider. Redirects are refused,
requests have a five-second deadline and a 16-KiB response bound. Deadline aborts
explicitly cancel provider body readers and release their locks. Successful
public rate data is cached per worker for 15 minutes, at most 32 dates, with
coalescing and at most eight distinct requests in flight. Current-day cache
entries also expire; failures are not cached. Clients should keep original
currency reporting available when FX fails.

Targeted deterministic tests, using an in-memory PGlite PostgreSQL engine and
injected public FX responses (no production DB, server install or live provider):

```powershell
.\node_modules\.bin\tsx.cmd --test `
  test\profileModels.test.ts test\profile.test.ts test\profileMigration.test.ts `
  test\inventoryModels.test.ts test\inventoryFx.test.ts test\inventory.test.ts test\inventoryMigration.test.ts `
  test\stockQuotes.test.ts test\inventoryStocksHistory.test.ts test\inventoryExtension.test.ts test\inventoryStockMigration.test.ts `
  test\privacy.test.ts test\privacyService.test.ts test\privacyCrypto.test.ts `
  test\family.test.ts test\ledgerAccess.test.ts test\appUpdates.test.ts test\webContract.test.ts
npm run build
```

Tests execute the real migrations, SQL constraints, restricted-role grants,
throttle commits, snapshot inheritance, profile migration/clear/name propagation
and optimistic conflicts. The Web contract test passes real SQL/HTTP responses
through the shipping Web profile/inventory parsers, without a browser or Web
runtime dependency. No new profile runtime dependency is required; PGlite
remains a development-only dependency. Stock/history tests also exercise the
current Web stock/history parsers. SQL tests upgrade a 009/010-only database and
verify old values, expiries and ACLs, exact stock arithmetic and column-level
renewal permissions. PGlite is
single-connection, so production multi-session lock scheduling and Azure-host
behavior still require a separately authorized deployment smoke test.

## Secure Web image extraction (operator-gated, no SQL migration)

The AI routes are a separate, default-deny feature. They do not change existing
sync/push authentication, privacy semantics or confirmation/conflict handling.
No PostgreSQL migration, public database access, new paid service or API key is
required. Existing private database access is still used for live ledger roles,
categories and the caller's existing privacy policy.

### HTTP contract

Both routes use the existing signed JWT, issuer, audience and delegated scope.
Every response, including failures, has `Cache-Control: no-store`. Exactly one
explicit UUID `ledgerId` query parameter is required; extra/repeated parameters
and caller-supplied account IDs are rejected.

`GET /api/ai/access?ledgerId=<uuid>`:

```json
{
  "accountId": "<canonical app_user UUID>",
  "ledgerId": "<selected ledger UUID>",
  "role": "OWNER",
  "configured": true,
  "allowed": false,
  "grants": { "account": false, "ledger": false },
  "blockedReason": "NOT_GRANTED",
  "limits": {
    "maxImageBytes": 4194304, "maxPixels": 12000000, "maxItems": 50,
    "perAccountDaily": 20, "perLedgerDaily": 50, "globalDaily": 100
  }
}
```

`role` is `OWNER | EDITOR | VIEWER`. `blockedReason` is
`READ_ONLY | SERVICE_DISABLED | SERVICE_UNCONFIGURED | NOT_GRANTED | null`, in
that precedence order. A legitimate viewer receives 200 with `READ_ONLY`;
nonmembers receive 403. `configured` describes valid server configuration,
**not** a live Azure connectivity/RBAC check. This metadata route performs no
image/model/quota operations or income-display unlock. It exposes only this
caller's canonical ID and selected ledger metadata, never other users' grants.

`POST /api/ai/ocr/extract?ledgerId=<uuid>` accepts **only**:

```json
{
  "requestId": "<fresh UUID for this intentional attempt>",
  "image": { "mimeType": "image/png", "data": "<canonical base64, no data URL>" },
  "clientDate": "2026-09-07"
}
```

JPEG, PNG and WebP are supported. JSON streaming is capped at
`4 * ceil(maxImageBytes / 3) + 1024` bytes **before** JSON/base64 decoding, even
without a truthful `Content-Length`. The decoded bytes, actual file signature,
container boundaries, dimensions and pixel count are checked. Animated PNG/WebP,
multi-picture/concatenated JPEG, SVG, arbitrary URLs and mismatched MIME types
are rejected. JPEG support is 8-bit baseline/progressive. Validation is pure
JavaScript and structural: it does not decompress pixels or re-encode/strip
metadata. The Web client should normalize/re-encode the original image before
upload; oversized original uploads need not be sent to this API.

A successful response is:

```json
{
  "requestId": "<submitted request UUID>",
  "ledgerId": "<resolved ledger UUID>",
  "source": "AZURE_OPENAI",
  "summary": { "amount": "12.50", "type": "EXPENSE" },
  "items": [{
    "id": "<server-created UUID>",
    "amount": "12.50", "type": "EXPENSE",
    "categoryId": 31, "categoryName": "餐饮",
    "merchantName": "Cafe", "note": "Lunch",
    "date": "2026-09-07", "confidence": 0.95, "warnings": []
  }],
  "warnings": []
}
```

Summary amount/type can be null; summary type can also be `MIXED`. Item
amount/category ID/category name/merchant/note/date can be null. Item type is
always `EXPENSE | INCOME`; amounts are bounded, nonnegative decimal **strings**
with two fractional digits, not floating-point guesses. Confidence below 0.6
clears uncertain amounts/dates/categories with warnings. Invalid/missing dates
remain null, not `clientDate`; dates must be valid calendar dates from 1900–2100.
Only exact current-ledger category name/type matches yield a category ID.
The existing category service may seed/reconcile catalog entries, but extraction
never inserts, updates or deletes financial transactions.

The automatic OCR review flow remains CNY-only, independently of the new manual
Web currency selector. The internal model schema requires a currency code and separate
currency confidence for every row and the summary. Only identified CNY/RMB
with currency confidence at least 0.8 can produce a ready-to-review numeric
amount. USD, HKD and all other currencies yield `amount: null` with
`NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION`. Ambiguous currency (including
uncertain ¥/$/元 context) or contradictory receipt/row currency yields
`CURRENCY_REQUIRES_REVIEW` and a null amount. Chinese text alone does not prove
CNY; clear RMB context remains supported normally. Unsafe or mixed-currency
totals also remain null rather than adding unlike units or presenting a foreign
total as CNY. OCR currency fields remain internal and the public OCR draft shape
is unchanged. Extraction performs no live or guessed FX conversion.
The user can explicitly enter a manually converted RMB amount in the review UI,
or use manual Web entry to preserve HKD/USD with a chosen rate snapshot.

Draft item IDs are generated once for the returned response. The Web client must
retain them as the later `syncId` when confirming/retrying accepted or conflicted
transactions. Nothing is saved by extraction itself. No original image, raw OCR
transcript, prompt or draft result is returned in an auxiliary field, persisted
or logged by this feature. The only financial text returned is bounded,
normalized item descriptions/merchant names intended for user review.

Warnings are stable codes: `LOW_CONFIDENCE`, `AMOUNT_MISSING`,
`AMOUNT_REQUIRES_REVIEW`, `DATE_MISSING`, `DATE_REQUIRES_REVIEW`,
`CATEGORY_REQUIRES_REVIEW`, `TOTAL_ROW_REMOVED`, `TOTAL_ONLY_REVIEW`,
`POSSIBLE_TOTAL_DUPLICATION`, `TOTAL_MISMATCH`, `DISCOUNT_REQUIRES_REVIEW`,
`SUMMARY_TYPE_REQUIRES_REVIEW`, `SUMMARY_AMOUNT_REQUIRES_REVIEW`,
`MIXED_DIRECTIONS_REVIEW`, `ITEM_AMOUNTS_INCOMPLETE`,
`NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION`, and `CURRENCY_REQUIRES_REVIEW`.
Explicit total rows are not also booked as line items; ambiguous duplicate
totals have their amounts cleared. Discounts are not independent income.
Mismatched totals require review; the server does not invent an allocation.

Failures return `{ "error": "<code>", "message": "<safe explanation>" }`:

| HTTP | Representative codes |
| --- | --- |
| 400 | `invalid_request`, `request_timeout` |
| 401 | `unauthorized` (also rechecked after long model work) |
| 403 | `forbidden`, `not_granted`, `privacy_locked` |
| 409 | `request_already_submitted` |
| 413 | `image_too_large` |
| 422 | `invalid_image`, `extraction_unreadable` |
| 429 | `daily_limit_reached`, with `Retry-After` until UTC reset |
| 503 | `service_disabled`, `service_unconfigured`, `ai_unavailable`, `quota_unavailable`, `category_limit_exceeded` |

No provider errors, response headers, tokens, credentials or raw model content
are echoed. Truncated/non-`stop`, refused, filtered, incomplete, invalid-schema or
oversized model outputs are rejected, never returned as successful partial batches.

### Authorization and existing display privacy

```text
valid JWT
AND enabled/configured AI service
AND current resolved-ledger role IN { OWNER, EDITOR }
AND (caller app_user ID in AI_ALLOWED_ACCOUNT_IDS
     OR selected ledger ID in AI_ALLOWED_LEDGER_IDS)
AND successful atomic quota reservation
```

Account grants refer to the **caller**, not the ledger owner's account. They
apply to all ledgers that caller can currently write, never upgrading viewers
or admitting nonmembers. Ledger grants follow current writable membership,
including editors without individual account grants. Neither ledger ownership,
sign-in nor a browser flag permits self-authorization of paid model use.
There is no application grant-administration endpoint.

Photo extraction intentionally does not require the income/inventory passcode or
`X-Inventory-Grant`, and does not read, mutate or unlock account privacy settings.
The caller supplies the image; this operation does not retrieve stored income or
inventory data. Existing login/privacy, income and inventory rules are unchanged.
JWT authentication, current writer access, explicit AI grants and atomic quota
reservation remain mandatory. Authorization is rechecked after upload/catalog/
quota waits and after model work; expired sign-in, lost ledger access and visible
AI grant/config revocation still prevent a completed draft from being released.

Allowlist app-setting changes take effect as Function hosts reload configuration;
they are **not instant distributed revocation** of a setting snapshot held by an
old worker. Ledger roles are checked against the current DB.

### Isolated AI configuration

Invalid AI configuration fails closed for AI only; `getConfig()` and ordinary
routes are unchanged. Blank allowlists mean no grants; comma-separated full
UUIDs are trimmed, case-normalized and deduplicated. Invalid entries, wildcard
values, trailing commas and empty entries reject the entire AI configuration.
Each allowlist is limited to 1000 IDs / 40,000 characters.

| Variable | Default / allowed range |
| --- | --- |
| `AI_ENABLED` | `false`; only `true` or `false` |
| `AI_OPENAI_ENDPOINT` | Required; fixed server HTTPS `*.openai.azure.com` origin, no path/query/credentials |
| `AI_OPENAI_DEPLOYMENT` | Required; server-selected deployment; intended regional `ChatGPT` on `GPT-150` (actual `gpt-4.1-mini`) |
| `AI_QUOTA_TABLE_ENDPOINT` | Required; fixed server HTTPS `*.table.core.windows.net` origin |
| `AI_QUOTA_TABLE` | `aibookkeeperaiquota`; no other table name accepted |
| `AI_CREDENTIAL_MODE` | `managed-identity`; `azure-cli` allowed only explicitly on a non-Azure development host |
| `AI_ALLOWED_ACCOUNT_IDS` | Empty; canonical app account UUIDs, never email/Entra/managed-identity IDs |
| `AI_ALLOWED_LEDGER_IDS` | Empty; canonical ledger UUIDs |
| `AI_MAX_IMAGE_BYTES` | 4 MiB; 1024–8 MiB decoded |
| `AI_MAX_PIXELS` | 12,000,000; 1–24,000,000 |
| `AI_MAX_ITEMS` | 50; 1–50 |
| `AI_PER_ACCOUNT_DAILY` | 20; 1–1000 |
| `AI_PER_LEDGER_DAILY` | 50; 1–5000 |
| `AI_GLOBAL_DAILY` | 100; 1–10,000 |
| `AI_OUTPUT_TOKENS` | 6000; 1000–12,000 |
| `AI_MODEL_TIMEOUT_MS` | 60,000; 1000–120,000, covering token/fetch/body together |
| `AI_MAX_RESPONSE_BYTES` | 262,144; 16,384–1,048,576 |
| `AI_REQUEST_TIMEOUT_MS` | 15,000; 1000–30,000 |

Production uses explicit system-assigned `ManagedIdentityCredential`; local CLI
mode uses explicit `AzureCliCredential`, not an API-key or environment-secret
fallback. OpenAI v1 chat/completions requests use
`https://ai.azure.com/.default`, the configured deployment, a strict JSON schema,
`store: false`, bounded output, no tools and no automatic inference retries.
Only the image, client date and category **names/types** reach the model.
App account/ledger IDs, JWTs, inventory grants and category IDs do not. The
category catalog is limited to 200 entries to bound prompt size.

### Distributed quotas in the existing storage account

`@azure/data-tables` uses the same keyless credential. The application never
creates a table or reads storage keys. It conditionally reserves three UTC-day
counters (account, ledger and global) and one durable request tombstone in a
single four-operation, same-partition Table batch. Existing counters use exact
ETags; missing counters and the request use create-if-absent. Conditional
conflicts get at most five bounded retries within a ten-second total deadline;
SDK automatic retries are disabled. Storage failures and ambiguous commits
fail closed; counters are never merely process-local.

The `aiquota-v1` partition uses day-qualified counter keys and a hash of
`callerId + requestId` for request keys, **excluding the day and ledger**.
Changing ledger/day cannot reuse a request ID for another paid call. Keys hash
account/ledger IDs; rows contain only counts/reservation metadata, never image
bytes, prompts, category data or financial values. Retain request tombstones
across days; this initial version performs no cleanup. Do not delete them to
reset daily usage.

These are **reserved attempt** limits, not success counts or an exact currency
budget. Failed/filtered/expired/ambiguous attempts are not automatically refunded.
A duplicate returns 409, not a cached draft: wait for the original request or,
if the result was lost, deliberately start a new request ID/attempt. Results live
only in Web memory. Daily counters reset by UTC date-qualified keys. Azure
deployment TPM/RPM is separate and may be shared with other workloads.

### Explicit operator provisioning and grants (not performed by the application)

The parent/operator owns Azure changes, frontend integration, testing against
Azure and all staged deployments. Backend code does not perform these steps:

1. Grant Function principal `133e61fa-944c-4772-b112-58ecabb81f76`
   **Cognitive Services OpenAI User** on `AzureResource150/GPT-150` only.
2. Create table `aibookkeeperaiquota` inside existing
   `rg-aibookkeeper-prod/aibookkeepersayaerda`; grant that principal
   **Storage Table Data Contributor** only on
   `<storage-account-resource-id>/tableServices/default/tables/aibookkeeperaiquota`.
3. Configure `AI_OPENAI_ENDPOINT=https://gpt-150.openai.azure.com`,
   `AI_OPENAI_DEPLOYMENT=ChatGPT`, and
   `AI_QUOTA_TABLE_ENDPOINT=https://aibookkeepersayaerda.table.core.windows.net`.
   Enable only after review. No PostgreSQL migration/network opening is needed.
4. Initially leave **both business allowlists empty**. The user must copy their
   `accountId` and/or selected `ledgerId` from `/api/ai/access` and explicitly
   choose the grant target and trusted operator. These IDs/admin authority cannot
   be inferred from Azure login or resource ownership.

An already-authorized operator can use `scripts\ai-grants.ps1` with the existing
Azure CLI login. It never logs in, switches tenant, assigns roles, touches SQL or
sets any variable other than the one selected AI allowlist. Reads project only
that non-secret setting; writes merge only that named setting and verify it.
Serialize operator updates: Function app settings do not offer this script a
compare-and-swap grant transaction. App-setting changes can restart the app.

```powershell
# Read one allowlist, without printing other app settings:
.\scripts\ai-grants.ps1 -Operation List -Scope Account `
  -SubscriptionId '<subscription UUID>' -ResourceGroup rg-aibookkeeper-prod `
  -FunctionApp aibookkeeper-sync-prod-yaerda

# Preview an explicit account grant; remove -WhatIf only after operator approval:
.\scripts\ai-grants.ps1 -Operation Add -Scope Account -Id '<copied accountId UUID>' `
  -SubscriptionId '<subscription UUID>' -ResourceGroup rg-aibookkeeper-prod `
  -FunctionApp aibookkeeper-sync-prod-yaerda -WhatIf
```

Use `-Scope Ledger -Id '<copied ledgerId UUID>'` for a ledger grant, or
`-Operation Remove` to revoke one UUID without discarding existing grants.
`-WhatIf` still reads the selected allowlist but never changes it.

### Operator-only account ID resolver

`POST /api/ai/admin/resolve-accounts` is a **host master-key-only** metadata
operation, registered with Azure Functions `authLevel: "admin"` and POST only.
It is not a Web/user route. App JWTs, function-level keys and default host
function keys do not satisfy this gate; the Azure Functions host enforces it
before invoking the handler. There is no anonymous/function/JWT fallback or
application master-key setting.

An authorized service operator can briefly hold the host admin credential from
their existing control-plane access and send it in the `x-functions-key` header.
Never put it into Web code/config, an app setting, a URL query, logs or a durable
request artifact. This handler rejects all query parameters, including `code`;
use the header. Keep local Core Tools authentication enabled if testing this
administrative route, and never expose an authentication-disabled development
host with production database access.

The strict body is `{ "emails": ["operator-selected@example.test"] }`: one to
ten email addresses, normalized using the same trim/lowercase function as
authentication, validated to 254 characters after normalization. Duplicate
normalized addresses and extra fields (including issuer, SQL or grant choices)
are rejected. Raw JSON is limited to 4096 bytes even without a truthful
`Content-Length`, with a 15-second body deadline.

```json
{
  "results": [
    {
      "email": "operator-selected@example.test",
      "accounts": [
        { "accountId": "<canonical app_user UUID>", "displayName": null }
      ]
    },
    { "email": "missing@example.test", "accounts": [] }
  ]
}
```

The fixed parameterized `SELECT DISTINCT` reads only `app_user`, `auth_principal`
and `account_profile`, and filters principals to the current configured
`AUTH_ISSUER`. A profile is optional; canonical UUIDs are deduplicated, while
separate accounts sharing an email remain distinct. All matching accounts are returned:
zero matches stay `[]`, and multiple matches stay multiple. More than 100 total
matches fails closed with 503 `account_resolution_limit_exceeded`, never a
truncated set that might appear unique. Requested email order is preserved.
All handler responses are `no-store`; logs contain no emails, bodies, profile
values, SQL parameters or raw exceptions. No financial data, tokens or principal
subjects are selected, and the resolver makes **no writes, identity bindings,
grants, model calls or quota reservations**.

For an explicitly selected account-wide grant, the operator must verify
**exactly one current-issuer canonical account per requested address** before
merging those UUIDs into `AI_ALLOWED_ACCOUNT_IDS`. Missing/ambiguous matches or
lookup failures remain blocked; do not choose the first result or use email as
runtime authorization. Keep the ledger allowlist empty when only account grants
were approved. Resolution itself never activates AI or grants access.
No migration, new SQL permission or PostgreSQL network opening is required;
the function uses its existing private database access. Deployment and live
verification of host admin-key gating remain the parent/operator's responsibility.

Targeted local validation (PGlite, injected model/token/fetch/Table dependencies;
no production DB, paid inference or Azure writes):

```powershell
.\node_modules\.bin\tsx.cmd --test test\ai.test.ts test\aiAdmin.test.ts test\aiConfig.test.ts `
  test\aiImages.test.ts test\aiModels.test.ts test\aiProvider.test.ts test\aiQuota.test.ts `
  test\auth.test.ts test\ledgerAccess.test.ts test\categories.test.ts `
  test\privacy.test.ts test\privacyService.test.ts test\inventory.test.ts
npm run build
```

Runtime Azure RBAC/egress, current `ChatGPT` model/version structured-output
support, and a separately authorized small smoke test remain operator checks.
No live model call is made by GET access or by these tests.

References: [OpenAI v1/Entra authentication](https://learn.microsoft.com/en-us/azure/foundry/openai/api-version-lifecycle),
[vision support](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/gpt-with-vision),
[Table Entra scopes](https://learn.microsoft.com/en-us/azure/storage/tables/authorize-access-azure-active-directory),
[Table atomic batches](https://learn.microsoft.com/en-us/rest/api/storageservices/performing-entity-group-transactions),
[ETag concurrency](https://learn.microsoft.com/en-us/rest/api/storageservices/update-entity2).

## Configuration

| Setting | Purpose |
| --- | --- |
| `AUTH_ISSUER` | Exact issuer from the External ID OpenID configuration |
| `AUTH_AUDIENCE` | API application client ID |
| `AUTH_SCOPE` | Required delegated scope |
| `AUTH_JWKS_URI` | External ID signing-key endpoint |
| `PG_HOST` | PostgreSQL Flexible Server hostname |
| `PG_DATABASE` | Database name |
| `PG_USER` | PostgreSQL Entra role mapped to the Function managed identity |
| `PG_PORT` | PostgreSQL port; defaults to `5432` |

No database password is stored. `DefaultAzureCredential` obtains a PostgreSQL
token from the Function App's system-assigned managed identity.

## Development

```shell
npm ci
npm test
npm run build
```

`npm run migrate` applies all SQL files in `migrations/` in lexical order using
the current Azure CLI login. Migrations must be idempotent. The command requires
`PG_HOST` and `PG_USER`; `PG_DATABASE` defaults to `aibookkeeper`.
Optional filename arguments apply **only** the selected existing SQL basenames,
in lexical order; paths, traversal, unknown and repeated names are rejected before
Azure authentication. For an environment already on `008`, an authorized operator
can select only the two additive feature migrations:

```powershell
npm run migrate -- 009_monthly_inventory.sql 010_account_profile.sql
```

An environment already on `009` can select just `010_account_profile.sql`.
The compiled CLI accepts the same basename arguments, for example
`node dist\scripts\migrate.js 010_account_profile.sql`.

**For an environment where 009 and 010 are already applied, do not replay them.**
After review/authorization, select only the new stock and renewal migrations:

```powershell
node dist\scripts\migrate.js 011_inventory_stock_positions.sql 012_inventory_grant_extension.sql
```

The migration CLI retains a ten-second PostgreSQL connection timeout. These
examples describe operator actions; tests execute SQL only in in-memory PGlite.

**Monthly entry notes require `014_inventory_entry_notes.sql` before the updated
backend, followed by the updated Web client.** For an environment already on
`013` (including `009`–`012`), an authorized operator should select only:

```powershell
node dist\scripts\migrate.js 014_inventory_entry_notes.sql
```

The compiled migration CLI must first be built with `npm run build`. Migration
`014` adds nullable `inventory_entry.note` with canonical-text and UTF-16-length
constraints; it has no backfill, default, new grant or unrelated data rewrite.
Existing snapshots read as `null`, and rerunning it preserves stored notes,
revisions and timestamps. Existing inventory-entry table grants cover the column.
Complete the backend rollout before shipping clients that send `note`, because
the older strict API rejects the new property. Do not deploy the updated backend
before the migration: its entry queries require the column.
Production completed `014`, the notes-enabled backend and Web rollout on
2026-09-11; see `docs\handoff\2026-09-09.md` for the release state. Do not replay
already-applied migrations. Use an authorized private-database operator process,
without opening PostgreSQL network access or expanding runtime grants.

Targeted note/snapshot validation uses local in-memory PGlite only:

```powershell
node .\node_modules\tsx\dist\cli.mjs --test test\inventoryModels.test.ts test\inventoryNotes.test.ts `
  test\inventoryNoteMigration.test.ts test\inventory.test.ts test\inventoryStocksHistory.test.ts `
  test\inventoryMigration.test.ts test\inventoryStockMigration.test.ts test\webContract.test.ts
npm run build
```

`PG_RUNTIME_USER` optionally grants the Function managed identity the explicit
DML/sequence permissions. No-argument full migration runs retain the legacy
family, transaction, category and account-privacy grants. **Filename-selected
runs never replay those legacy GRANT blocks**, preserving any independently
narrowed production permissions. Selecting `009_monthly_inventory.sql` applies
only that file and, when `PG_RUNTIME_USER` is set, only the three inventory
GRANT statements below. Selecting `010_account_profile.sql` adds only
`SELECT, INSERT, UPDATE` on `account_profile` (no DELETE or sequence grant).
Selecting `009` and `010` together applies them in lexical order with exactly
four scoped GRANT statements, without replaying `001`–`008` or changing unselected
object ACLs. Selecting `011_inventory_stock_positions.sql` issues **no grants**:
the existing inventory-entry table grants cover the new nullable columns.
Selecting `014_inventory_entry_notes.sql` likewise issues **no grants**.
Selecting `012_inventory_grant_extension.sql` issues only
`GRANT UPDATE (extended_at) ON inventory_privacy_grant`; it does not grant table
UPDATE, expiry/creation-time/settings-version changes, or other column updates.
Selected `011+012` applies only those files and that single column grant, without
replaying `001`–`010` or altering any table ACL. Other selected files with no
associated new permission block do not change runtime ACLs. No-argument full runs
include the feature permission blocks and legacy grants.
Inventory adds `SELECT, INSERT, UPDATE` on `inventory_person` and
`inventory_entry`; `SELECT, INSERT, DELETE` on `inventory_privacy_grant`; and
`USAGE, SELECT` on `inventory_revision_seq`. It does not grant physical deletion of
inventory history/profiles, expiry modification, or blanket table permissions.
Migration `009` creates only new inventory objects; `010` creates only the
`account_profile` table with an `app_user` FK, nullable normalized display name,
safe bigint version and timestamps. `011` adds nullable stock/provenance columns
and complete-position/exact-value constraints, leaving legacy rows unvalued by
stocks. `012` adds the nullable renewal marker and permits only five/ten-minute
grant durations while preserving existing expiry values. They are rerunnable without rewriting
transaction, category, privacy or existing profile/inventory data.
The updated family/inventory name queries require `010` and runtime SELECT on
`account_profile`; the stock/history implementation requires `011`, renewal
requires `012` plus its column grant, and monthly notes require `014`, before
deploying the new API. Missing schema
is not silently treated as missing user data. Apply migrations and deployment through
your existing authorized operations process before enabling clients. Running
tests/builds does not apply production migrations, change networking/resources
or deploy this API.
