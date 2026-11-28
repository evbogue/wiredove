# Work order for Muse — Move ANProto App signed-record storage to APDS

## Objective

Make APDS the authoritative store for signed social records. Route application backend reads, writes, and public share lookups through APDS. Keep Social feed assembly in the frontend and preserve existing links, publishing retries, and notification behavior.

The production regression is Ev’s “Building on Lawrence Ave” post, `02om7pAgToikrHjXBraAr2sFNhCoJ+RwQsGZJmrzcYM=`. It was found on `apds.anproto.com`, `apds.wiredove.net`, and `pub.wiredove.net`. The anproto.com public lookup returned 404 for this post and 200 for a record in the local application archive. Use the existing post for the [read-only production check](https://anproto.com/api/public-record?id=02om7pAgToikrHjXBraAr2sFNhCoJ-RwQsGZJmrzcYM).

## Confirm the routes and APDS contract

- Inspect the effective production proxy and service configuration for `/api/application`, `/api/share`, `/api/public-record`, and public share paths. Record the effective share feed override, if any, and locate `records.json` and `public-share/aliases.json`. Use an isolated staging target. The former staging hostname `shadcn.anproto.com` redirects to production.
- Use `https://apds.anproto.com` as the proposed primary for anproto.com. Verify that it serves the regression record and expected history. Establish durable write and exact readback behavior with a disposable APDS instance running the intended release. Record the selected origin in deployment configuration.
- Trace the hosted Social routes in [artifact-session.js](../legacy-wiredove/client/runtime/artifact-session.js) and [handler.js](../legacy-wiredove/server/handler.js). Hosted writes can use `/posts` or `/profiles`, while archive mode uses `/api/application`. Identify the active modes and cut over their in-scope Social routes to APDS. Preserve ANBot Git and Workspace routes.

## Implement the APDS record boundary

- Replace [application_backend.js](../legacy-wiredove/application_backend.js)'s disk-backed record storage and the share handler’s record source with a common APDS adapter. Require an explicit APDS origin. APDS outages should produce retryable errors. Remove the runtime fallback to the local record archive.
- Preserve the existing API if feasible. `GET /api/application?after=N` returns `{ records, cursor, more, scope: "backend-archive" }` with pages of at most 100 records. Use an append-ordered durable APDS cursor. The current gossip timestamp cursor can miss equal timestamps and late arrivals. Reuse APDS interfaces where they meet the contract. Add stable pagination and exact-ID lookup to APDS if needed, preserving existing gossip compatibility. Old cursors refer to positions in the old archive. Provide a cursor reset or version transition and replay once with ID deduplication. If the API contract changes, update the [React reader](../anproto-app/src/social.js) and [legacy reader](../legacy-wiredove/client/runtime/artifact-session.js) together.
- Preserve body limits, signature/content verification, and ID verification. Acknowledge `{ id, saved: true }` only after APDS confirms the exact record is durable. APDS gossip HTTP 200 alone does not establish durability. Verify the exact signature and content can be read back and survive restart. If the write commits and its response is lost, retry the same signed bytes and return the same ID without duplicating the record. Keep unconfirmed writes in the browser outbox.
- Call [notification confirmation](../legacy-wiredove/notifications_server.js) after durable publication. Preserve the existing freshness and per-ID deduplication behavior. History imports and feed reads bypass notification delivery.

## Cut over public sharing

- Use the same APDS source for `/api/share`, `/api/public-record`, and public share pages. Use exact-ID lookup where supported and keep the profile, reply, and edit indexes current from APDS history.
- Preserve canonical full-ID URLs and existing short aliases. Back up and carry forward `public-share/aliases.json`. Preserve verification, eligibility, and rendering for posts, profiles, edits, replies, and media. This change covers signed records. Preserve existing media stores and historical media resolution. See [public-share.js](../legacy-wiredove/server/public-share.js).
- Return 404 for a confirmed miss or ineligible item. Return a retryable service error for an unavailable source or incomplete lookup. Check that the [Share dialog](../anproto-app/src/ShareLink.jsx) explains a retryable failure without presenting an unchecked fallback as a working link.

## Reconcile history and stage the cutover

1. Back up the effective archive and alias file. Dry-run a comparison by record ID against the target APDS store. Report exact matches, archive-only records, and invalid or mismatched records. Review archive-only records for publication eligibility and obtain approval when the intended audience is unclear.
2. Rehearse importing eligible missing records into disposable APDS storage with the original signature and content bytes. Verify exact readback and rerun to prove idempotence. Keep unresolved records in the backup and migration report.
3. Test staging with disposable services and isolated identities. Cover equal timestamps, late arrivals, restart-safe pagination, outage and recovery, duplicate submission, and a lost response after a durable write. Verify outbox retries preserve the signed ID.
4. Check the React app and legacy client or embed. Exercise feed replay, publish, profiles, replies, edits, historical media, notifications, and existing aliases. Use test subscriptions for notification checks.
5. For an approved production cutover, take a final snapshot and reconcile writes since the dry run. Briefly pause writes if needed to close the gap. Retain the prior runtime and backups. Before reopening the previous backend for writes during rollback, account for records already acknowledged by APDS so no accepted posts are lost.

## Acceptance and handoff

- The existing Lawrence Ave post resolves on anproto.com at its canonical public page and through `/api/public-record` in a fresh session. Test Share and Copy Link on staging without minting a production alias as a test.
- A staging post written directly to APDS becomes readable through the app and share handler. A post submitted through the app is readable from APDS after acknowledgment and after a restart.
- Existing aliases resolve. Retries preserve the original signed ID. The frontend builds Social from the reconciled records. The app writes no new signed records to `records.json`.
- Report the selected APDS origin, effective route changes, migration counts and exceptions, verification results, rollback procedure, and published commits. Follow [production operations](RUNTIME_OPERATIONS.md) and the workspace publishing instructions. Production rollout and historical publication follow their existing authorization rules.
