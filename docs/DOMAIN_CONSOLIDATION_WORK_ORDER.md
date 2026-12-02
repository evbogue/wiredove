# Work order — Consolidate domain deployments

## Status: blocked by priority peer sync work

Do not start server restructuring, app release consolidation, relay migration, proxy changes, or production cutover under this work order until the [PRIORITY peer sync work order](HASH_CHAIN_SYNC_WORK_ORDER.md) is completed and its migration, old-client compatibility, and rollback checks are satisfied. Resolve the client and peer dependence on relay-local inventory order first; otherwise a seemingly successful relay switch can silently omit records from existing clients. The plan below and earlier authorization do not override this dependency. Reassess the plan against the verified sync design before resuming.

## Objective

Run anproto.com, wiredove.net, and the author-focused evbogue.com from one verified ANProto App release, with separate domain configuration and state. Consolidate the two site APDS relays where safe, preserving public endpoints, existing data, and Git publishing. Ev authorized this work on 1 December 2026; no production changes were made during the initial investigation.

## Observed production state

Recheck all observations before acting; the server can change concurrently. On `root@evbogue.com`, three systemd app services use ports 8795, 8796, and 8797 respectively. Anproto and Wiredove used release `58e74de23991759ffd6e3fc19bc05ddea99dfa77`; Ev used `452e618116712db99d2c92803930690fcf56fb90`. Each has its own state and settings. Ev sets `SITE_FEED_AUTHOR` to enable its author homepage. Preserve that behavior, identity, and domain-specific settings. The homepage may read a live APDS feed; do not assume it is static HTML.

Four APDS services were active: `apds-wiredove` on loopback 9001, `apds-anproto` on 9002, `apds-anbot` on 9003, and the Deno `apds-public` on 9000. Ev and Wiredove apps used 9001; Anproto used 9002. The public and ANBot services have distinct roles and are outside the initial consolidation unless their dependencies and data are independently understood. `anproto-git-anproto.service` requires and peers with the 9002 relay. A timer runs `/usr/local/libexec/anproto-apds-sync.mjs` across ports 9000–9002; its most recent observed run checked zero new signed records, which does not establish complete historical equivalence.

The actual systemd private stores are `/var/lib/private/apds-anproto` and `/var/lib/private/apds-wiredove`, each about 220 MB. A live read-only comparison found the same 2,830 relative filenames and matching file bytes except for `public-record-inventory-v1` and `private-v1/keypair`. The differing inventory could affect cursor continuity; investigate its contents and semantics. The distinct private keypairs may represent relay identity or other private state; establish their purpose and preserve any necessary identity. This live comparison is not a consistent snapshot and proves neither completeness nor safe migration.

### Read-only follow-up — 1 December 2026

- Anproto and Wiredove had advanced to app release `2de7d085d30df52395c1ad0420c09b9bccd3640c` while Ev remained on `452e618116712db99d2c92803930690fcf56fb90`. Git confirms Ev's commit is an ancestor of `2de7d08`; the latter adds two commits affecting the feed and composer. This makes `2de7d08` a candidate shared release, not proof that Ev's production behavior has been verified. Check current deployment again before acting.
- A later live read of the private inventory files found 1,089 unique IDs on Anproto and 1,094 on Wiredove: every Anproto ID was present on Wiredove, which had five additional IDs. Their first 91 positions matched; only 228 corresponding positions matched overall. These counts are a point-in-time observation, not a consistent snapshot or a content/durability verification.
- APDS `/records?after=N` treats `N` as a position in the local append-ordered inventory. The standalone React feed caches that numeric cursor under the source label `apds-records-v1`, rather than an identity for the specific relay. Switching Anproto's backend to Wiredove without resetting or migrating its checkpoint can therefore skip records even when the target contains all IDs. Design a versioned checkpoint reset and replay with ID deduplication, and test both existing and fresh clients. Inspect the legacy reader too.
- The APDS relay initializes its own keypair in its private store if one does not exist, and exposes its public key through its APDS identity. The differing keypairs are relay identities; determine any external reliance and preserve both old stores before retiring a relay. The impact of changing which identity serves a public hostname remains unverified.
- No service settings or production data were changed in this investigation. No migration rehearsal or deployment has yet been performed.

### Cursor replay preparation

The longer-term direction and frontend dependency audit are tracked in [hash-chain sync](HASH_CHAIN_SYNC_WORK_ORDER.md). Treat the generation reset below as a possible compatibility transition, not a settled replacement for that design.

A read-only simulation using the two live inventory lists treated the Anproto prefix as a client's existing IDs, then resumed at the same numeric offset in Wiredove's list. At offsets 91, 100, 500, and 1,089 it missed respectively 0, 9, 0, and 0 target IDs; replaying the entire Wiredove list and deduplicating by ID missed none in those snapshots. This demonstrates that the unsafe outcome depends on the cursor position. The live lists can change, and this set simulation does not verify signatures, profile state, media, client behavior, or concurrent writes.

Implement a durable, deployment-controlled inventory generation exposed to the client, separate from the existing generic `apds-records-v1` source. Change the generation when a site's backing inventory changes. An old or mismatched generation must start at cursor zero; persist the new generation and cursor only after the full replay succeeds. Preserve or safely rebuild cached posts and profiles while deduplicating verified records by ID, and ensure partial failures retry without advancing the committed checkpoint. Use a stable generation across ordinary restarts; consider rollback and existing clients explicitly. Avoid resetting cursors on every request or using the local loopback URL as a browser-visible identifier.

Before production, exercise this behavior with disposable relays and clients: divergent inventories with the same count and order changes, an old client checkpoint at an unsafe offset, added and late records during replay, duplicate IDs, a failed page followed by retry, a service restart, and a rollback to the previous inventory. Check both React and legacy consumers and confirm cached profiles and non-post records remain correct. No implementation or end-to-end test has been completed yet.

## Plan and safeguards

1. Inspect current effective units, proxy routes, releases, APDS state, record inventories, media and AndFS blocks, identities, Git replicas, and replication. Identify all consumers and public WebSocket/HTTP routes, including `apds.anproto.com` and `apds.wiredove.net`. Do not expose private state in logs or commits.
2. Compare the three app releases and choose a single verified release containing all required domain functionality. Follow [production deployment](RUNTIME_OPERATIONS.md#anproto-app-production-deployment), preserve each site's config and state, and verify Ev's author view. Keep separate processes unless there is a justified, separately tested need for host-based configuration in one process.
3. Design and rehearse a complete APDS migration using consistent snapshots and disposable instances. Compare signed records by ID and exact bytes, inventory order and cursor behavior, media, AndFS blocks, and other persistent state. Resolve missing or conflicting data without discarding acknowledged writes. Preserve signatures, identities and historical content; do not copy a private key blindly or merge opaque state files. Establish a cursor reset or transition if required, with deduplication and regression tests.
4. Determine whether the two site public relay hostnames can safely route to one selected relay and how to update the Anproto Git replica's dependency and peer settings. Adjust replication so it does not depend on a retired service, while preserving required paths to public and ANBot services. Account for concurrent writes during cutover and rollback. Preserve independent public and ANBot instances unless a separate verified plan covers them.
5. Capture backups and effective settings, rehearse rollback, and carry out the cutover with a final reconciliation of writes. Retain the old stores and release directories until recovery is proven. Do not publish test posts to production; use disposable identities and backends.

## Acceptance and handoff

- All three sites use the same verified app release with their own domain settings and state; Ev's author-focused homepage and feed still work.
- Both existing site relay hostnames, feeds, signed-record reads, existing media, and AndFS content work through the intended configuration. Verify inventory pagination and old-client cursor transition, durable writes and restart recovery using isolated tests.
- Verify both read-only Git endpoints and signed announcement replication end to end; check public and ANBot services and all changed unit dependencies. Verify service health after restart and reboot behavior.
- Update [runtime operations](RUNTIME_OPERATIONS.md) to reflect the actual topology, recovery and rollback. Report the chosen release, services and stores retained, migration counts and exceptions, checks, and rollback steps. Follow workspace source synchronization and publishing instructions.
