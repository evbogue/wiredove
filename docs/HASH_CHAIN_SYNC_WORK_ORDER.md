# PRIORITY work order — Decouple peer sync and replace relay-local cursors

**Priority: address before relay consolidation or any cutover that changes the backing inventory.** This is an architectural correctness issue for a distributed social network, not just a deployment inconvenience.

## Why this matters

The current site client stores a numeric position in one relay's arrival-ordered inventory and sends that position back on later reads. Another relay can hold the same signed records in a different order. Resuming the old number against it can silently omit records, leaving an apparently healthy but incomplete feed. A relay replacement, restore, rebuild, failover, or independent replication can therefore change what a client sees. The existing peer path may recover some records, but its completeness is not established.

This coupling makes a relay's private storage order part of the client's understanding of history. It undermines portability and peer independence, and makes operational changes capable of causing invisible data loss from a reader's view. The records are not necessarily deleted; the client may simply never discover them. The same principle applies to synchronization among peers: no peer's private ordering or cursor may become an unqualified network-wide checkpoint.

## Distributed design requirement

The client is an independent peer. It owns its verified records, author and chain state, outstanding gaps, synchronization decisions and presentation order. It verifies signatures, hashes, authors and links itself; it merges, deduplicates and reconciles records received from any available peer. A relay can store, transport, index and suggest records or heads, but its order, claims of completeness and continued availability must not be the authority for client history. No particular server or other peer is required to preserve a client's interpretation of records already obtained.

Apply this independence to all peer-to-peer synchronization, not only the site feed. Peers may use local cursors as scoped transport optimizations, provided those cursors are never interpreted as portable history or completeness and losing one cannot silently skip records. Discovery still requires reaching peers that have the relevant data: no design can guarantee finding a record unavailable from every reachable peer. Specify how discovery, multiple sources, offline operation, gaps and reconciliation expose that limit rather than pretending one relay has complete knowledge.

## Goal and scope

Fix the dependency on a relay's append-order cursor and restore reverse hash chains as the basis for author-history traversal and ordering. A site must be able to switch between equivalent relays without silently skipping history. Keep signed records and their original bytes intact. This work order does not itself authorize a production cutover or deletion of stores. Coordinate with [domain consolidation](DOMAIN_CONSOLIDATION_WORK_ORDER.md); its proposed generation reset is a possible compatibility transition, not the settled long-term design.

## Current behavior and frontend dependencies

These are source observations at `ceeb18f`, not a live production audit:

- Node APDS maintains `public-record-inventory-v1` in local append order. `GET /records?after=N` pages complete verified records by numeric position. The application server's `legacy-wiredove/server/apds-record-store.js` proxies this as `GET /api/application`, while `POST` verifies and saves signed records. Preserve the write and exact-record lookup contracts independently of the listing change.
- `anproto-app/src/social.js` reads the site inventory, verifies each signature and ID, merges profiles and posts, and saves a version-2 browser checkpoint with cursor, source, posts, authors and profiles. `Feed.jsx` refreshes it and saves a first page. A switch to a differently ordered inventory can skip records; the same source label does not identify the backing inventory. A failed full refresh does not commit a new snapshot.
- Peer sync already calls `/gossip/heads`, fetches hashes, verifies records and follows `previous` with an initial depth of 32. It has cached first-page and historical replay paths and an explicit older-post request. Existing head discovery selects one record per author by timestamp and ID, not all actual chain tips; it can hide forks, disconnected records or a later-arriving older record. This path alone is not yet proof of complete history.
- The visible site and peer feeds currently sort by signed timestamp and ID; chain order is not the current display order. Reverse links provide an author's partial order, not a total order across authors or forks. Define and test the desired merge and tie-breaking behavior explicitly rather than assuming one global chain.
- The legacy artifact session pages `/api/application` with an in-memory numeric cursor; the public-share server also holds a cursor for its feed, profile and share reads. Legacy widgets and embeds, the Ev author view, profile derivation, edits, replies, Git cards, notifications and media/share routes need a dependency audit. Separate ANBot/gossip cursors exist and must not be conflated with this inventory cursor. Establish their contracts before changing them.
- The legacy single-author feed already follows `previous` after discovering a candidate, but sorts results by timestamp. Publishing chooses a previous record and uses a signing queue; `previous` can be absent, and multiple devices or offline writes can fork. Git records have their own `previous` semantics: do not treat every field of that name as an author-history link without checking record type and producer.

The inventory is therefore used for initial and incremental site discovery, cached feed and profile reconstruction, and server-side public views; replacing it has broad user-visible effects. Peer sync is a useful starting point, not a drop-in complete replacement. Measure actual production client versions and usage, and enumerate all consumers before removing an endpoint or checkpoint.

## Efficient head discovery and peer-state boundaries

Build on existing gossip: a request containing an author's public key can return a locally selected signature, which a client can verify and follow through `previous`. Today `getLatest` returns one matching entry from that peer's opened log, so it is a candidate from that peer, not proof of the sole or globally latest head. Preserve compatibility with existing gossip clients while specifying how upgraded peers advertise all known candidate heads, including forks and disconnected roots.

Each peer should maintain its own efficient, rebuildable index of heads derived from verified records, rather than scanning its entire database on every request. Specify and validate incremental updates when records arrive in any order, predecessors are missing or later arrive, and multiple successors or roots exist. A predecessor is superseded as a head only when the relevant verified same-author chain relationship is established; preserve unknown or unresolved cases for reconciliation. Treat rebuild and incremental results consistently, and avoid rewriting signed records. Bound request and index work; measure actual performance before choosing data structures.

Head advertisements are untrusted, peer-local hints: they must never replace the client's own verified records, known heads or unresolved gaps. A peer's empty or incomplete response must not erase another peer's known head. The client asks available peers, verifies signature, hash, author and chain links itself, deduplicates by record ID, and retries gaps through other peers or later connections. Do not transfer a local log position or cursor between peers or treat it as proof of completeness. Define discovery of unknown authors, cross-author replies and historical disconnected records separately; walking a known author's chain alone cannot guarantee finding them.

When work resumes, validate an incremental index in an isolated test network against a full-scan reference used only as a test oracle, not as a required sync protocol. Exercise out-of-order arrival, multiple branches, missing and recovered predecessors, independent peer states, reconnect, restart and rebuilding. No prototype or implementation is requested by this note.

## Future research: fork repair

If forks become a practical problem, investigate an author-signed merge record referencing multiple heads, along with multi-device publishing and how older readers would interpret it. Existing signed records must never be rewritten to repair a fork. This research is not a prerequisite for the current work: sync must discover and retain all known valid branches without discarding them, whether or not a merge convention exists.

## Design and implementation

1. Document the actual protocol contract and inventory of record producers and consumers, including legacy, ANBot, Git and non-post records. Measure coverage of valid previous links, missing predecessors, separate roots, forks, unavailable content and mismatched authors on consistent, privacy-preserving snapshots. Identify which records cannot be reached from current heads. Do not infer completeness from equal record counts or the latest timestamp.
2. Specify authenticated per-author chain traversal: discover all relevant tips including forks; verify signature, content hash, ID and author at each step; detect cycles and bound work; retain missing links as retryable gaps. Specify discovery of new authors, late records, disconnected roots and non-chain records. A relay-provided tip list is a discovery index, not proof of completeness: define reconciliation across peers and how historical unlinked records are found. Preserve a compatible inventory or other verified enumeration path as long as needed; do not silently discard unreachable history.
3. Define deterministic display ordering. Respect predecessor relationships within verified author chains; specify behavior for timestamp disagreement, concurrent forks, unlinked records and merging different authors, including stable ID tie-breaks. Preserve reply and edit semantics and make incomplete histories visible or safely retryable. Establish expected ordering with product examples before changing the UI.
4. Design durable, versioned client state around verified record IDs, per-author tips and outstanding gaps, not relay-local numeric offsets. Preserve verified cached records and profiles; reverify stored signed bytes, deduplicate by ID, and commit progress only when its associated data is durable. Handle interrupted traversal, late arrivals, offline use, storage failures, restart and rollback. Bound work and progressively render a verified first page without presenting partial discovery as complete.
5. Design a staged compatibility transition for old browser tabs and deployed clients, legacy embeds and server consumers. Keep existing read/write APIs functional until their callers have migrated; specify a safe inventory-generation reset and replay as a transitional fallback if a site relay must change first. Reconcile each target relay's data and preserve original inventories so old clients cannot resume an offset against a different order. Provide rollback that cannot reuse an incompatible checkpoint.
6. Implement the agreed protocol and frontend behavior with disposable relays and identities. Coordinate APDS and app changes as separate repositories and preserve existing signed publication and durable write contracts. Update the runtime runbook and consolidation order to reflect the chosen transition and verified topology.

## Acceptance checks

- Two relays with identical signed records in different arrival orders, plus a record present on only one, converge without omission or duplication after switching and reconnecting. Include an old numeric checkpoint at a known unsafe offset, fresh clients, offline clients, rollback and old tabs.
- Exercise multiple authors, clock skew, forks, multiple roots, disconnected and late records, missing and subsequently recovered predecessors, bad signatures, wrong authors, duplicate IDs, cycles and bounded traversal. Compare discovered verified IDs and exact bytes against a complete independent fixture inventory; explicitly report unresolvable gaps.
- Test failed pages and hash requests, interrupted replay, disk failures, browser and service restarts, concurrent writes, cache migration, partial data and retry. No committed checkpoint may imply records are durable when they are not.
- Browser tests cover initial render and loading/error states, incremental updates, stable scrolling and pagination, author pages, profiles, replies, edits, Git cards, moderation, cached first page and offline recovery. Verify the legacy app and embeds, Ev's author view, public shares and notifications, and media links. Check representative large histories for responsiveness and network cost.
- Verify old and new clients during staged rollout, APDS writes and exact lookup, relay replication and Git announcements. Use isolated identities and backends for writes. Record data coverage, exceptions, rollout and rollback steps; do not retire the inventory, relay or stores until consumers and retained history are accounted for.

## Baseline regression harness

With Node 22+ and a sibling APDS checkout prepared with `npm ci`, run from
Wiredove:

```sh
node anproto-app/scripts/measure-sync.mjs ../apds 200 5
```

The script starts two independent loopback APDS processes with temporary
stores and disabled peering. It writes a signed chain through the app's
APDS adapter, gives the second relay a different arrival order and one
additional record, and checks replay against the exact signed fixture.
It measures archive response bytes, pages, client verification attempts,
time through the first verified archive page, and total reader time.
These are loopback archive measurements. Browser rendering, relay resource
usage, network latency, and candidate measurements require separate runs.
A cold reader starts from an empty checkpoint against an already-running
relay.

The initial run used Wiredove `9fafef1` and APDS `ac16ce1`. Across five
runs with 200 fixture records, resuming the first relay's cursor against
the second omitted the additional record each time. Resetting and replaying
recovered all 200 exact records but transferred 74,363 response bytes and
reverified all 200. Median reset replay was about 2.5 seconds on that
runner. Use the same fixture and runner for comparisons before drawing
performance conclusions.

Start the candidate with a verified-record ingest boundary shared by live
updates and local rebuilds. Signature-first arrivals remain pending until
the corresponding body is validated. A valid same-author child supersedes
its parent as a tip only after both records and the record-type-specific
link are verified. Treat the index as rebuildable and the exact signed
records as durable source data. Each relay owns its index and each reader
owns its verified IDs, pending gaps, and any peer-scoped resume tokens.
A relay's restart, replacement, or empty response must not erase reader
progress. Compare candidate discovery to the independently signed fixture
manifest and compare its index to a full-scan test oracle before wiring
it into either app.

## Shared sync candidate

The candidate creates one verified record index per peer. It updates author
tips and unresolved predecessors on ingest, including when children arrive
first. It retains non-chain records for ID discovery. Verification and the
caller's persistence operation complete before a record becomes visible
in the index. The caller owns the durable store and can rebuild the index
by ingesting its saved signed envelopes. Tip traversal checks the expected
author and returns a retryable position when it reaches a missing record
or the work budget. ID discovery still covers histories outside those links.

Run the conformance fixtures in Node from the repository root:

```sh
node --input-type=module -e "import('./anproto-app/scripts/peer-sync-conformance.mjs').then(m => m.runConformance())"
```

To run those same fixtures in a browser, serve the repository root on
loopback and open `/anproto-app/scripts/peer-sync-conformance.html`.

The benchmark above now also reports `candidateSwitch`. It seeds the
receiver with its own verified history, builds a separate index from the
second relay's actual inventory, and serves a static ID snapshot through
a test-only HTTP server. The receiver fetches missing envelopes from the
second relay's existing exact-record endpoint. Index construction and
receiver cache hydration happen before timing. This measures a warm
receiver switching sources and still enumerates every advertised ID.
It does not measure cold boot, browser rendering, or production overhead.

In five loopback runs with 200 signed records, the candidate recovered the
one missing record with two ID pages and one exact request. The median
was 24 ms and the combined response bodies were 9,814 bytes. Reset and
replay took a median of 2.45 seconds and 74,367 response bytes.
Each run compared the recovered exact record bytes against the fixture.

Before app integration, wire the index to completed-record events and
rebuild in APDS, validate production record classification and durable
recovery, and add incremental discovery so an unchanged peer need not
send its entire ID inventory on every poll.

## Node and browser integration

Use a Node APDS relay with `GET /records/sync` and start the standalone
application with `ANPROTO_RECORD_SYNC=1` and `APDS_ORIGIN` pointing to that
loopback relay. The application proxies discovery and exact-record batches
through `/api/record-sync`. Leave the flag off to use the previous feed
paths while validating the new pairing.

The relay's discovery token identifies an offset in that running relay's
inventory. An unknown generation causes a scan from the beginning of the
new inventory. The browser keeps signed envelopes in its own IndexedDB
store, reverifies them on reload, and uses tokens only during the current
reader session. It can render cached data before contacting the relay.
An empty reader requests a bounded recent batch before walking the
inventory. An unresolved envelope leaves its discovery page retryable.
The browser and a Node consumer can run the same reader with different
storage adapters.

Build the app and install the legacy server dependencies before running
the integration check from the Wiredove checkout:

```sh
npm --prefix anproto-app ci
npm --prefix anproto-app run build
npm --prefix legacy-wiredove ci
npm --prefix legacy-wiredove exec playwright install chromium
node anproto-app/scripts/test-record-sync-browser.mjs ../apds
```

The test uses two disposable Node APDS relays and blocks browser WebSocket
traffic to isolate the archive path. It checks the unchanged poll, a
switch between differently ordered inventories, a subsequent publication,
and browser reload with the relay offline. It also checks that a Node
reader's local records change only when that reader refreshes.

Legacy readers, public share views, and the original gossip endpoints
retain their existing interfaces. Keep production cutover and domain
consolidation gated on wider performance, compatibility, and rollback
rehearsal.

## Author-tip gossip

Node APDS serves `GET /gossip/heads/v2` for up to eight repeated `author`
parameters. Each result returns up to 16 local candidate tips and a
`more` flag. Supply the last tip ID as `after` with one author to
continue. The relay builds the index on first use, updates it from
completed inventory records, and rebuilds it after a local purge.
The standalone Node app proxies the route at `/api/record-sync/tips`.

The browser prioritizes the open author or thread and followed authors.
It can query the site's relay and one additional enabled relay per poll.
The shared browser and Node reader treats tips as hints and follows
verified same-author links within a work budget. It retains independent
retry positions and stops at an ancestry it has already checked. The
archive's ID pages still cover non-chain records and undiscovered authors.

The browser integration test holds the archive discovery request until
a post renders via tip gossip. Its Node reader also merges separate
branches, fetches a late predecessor from another relay, and checks
that an unchanged settled chain needs only the tip request. After a
new descendant arrives, it checks that tip discovery fetches exactly
that one envelope. These are request-count checks on loopback.

## Relay and reader state ownership

Each APDS relay owns its signed records, inventory, author-tip index, and
cursor generation. Each browser or Node reader owns its verified local
copies, author indexes, pending requests, and pagination position. The
standalone server forwards sync GET requests over HTTP. It uses no client
database, filesystem mount, or signing key to answer them. Sync requests
carry no cookies or referrer. Publishing remains a separate operation
that sends a signed envelope.

A relay restart, replacement, or purge can invalidate the reader's
pagination token. The reader starts discovery again from the relay's
replacement generation and retains its own verified records. A purge is
local to the relay. Local reader deletion requires its own explicit
operation. The integration test checks that readers can see the union of
two histories while each relay retains its own history.

## Follow-up: retire the legacy Deno relay

Make Node the only supported server runtime for Wiredove and APDS; keep
the shared sync code runnable in browsers and Node. The new sync passed
the Chromium and Node two-relay tests. The legacy Node↔Deno checks could
not start the Deno relay because this environment could not download its
startup dependencies. That is a reason to remove the extra runtime from
the supported setup, not evidence of a sync regression.

Before removing the Deno entry points, document and rehearse migration
of any remaining Deno deployments to Node. Verify exact signed-record
preservation, publishing and lookups, relay gossip and reconnect, and
rollback. Once the migration is verified, remove Deno-only setup and CI
steps and keep equivalent Node and browser coverage.
