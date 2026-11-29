# Anproto Git replication and public serving

Handoff for Muse. Start with Wiredove `master`, repository
`KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo`, and publisher
`6nQlum1WskJbgdDdv4tnKu7Jwmc6wllikUyWI56ScKg=`.

A local Git push should finish offline after the writer publishes the signed
update and one announcement to local APDS. When peers reconnect, their normal
gossip connections should retrieve the signed records and missing AndFS
blocks. Both Wiredove and Anproto should then show and clone the verified
revision from their own APDS, even after the original publisher disconnects.

## Production status

The Wiredove cutover is live on both sites. The apps run release
`cbbf692` and both APDS relays run `5febdad`. The public Git browsers and
read-only clone URLs serve the canonical publication. The old Git service
and preview routing were retired.

- Published `cbbf6922b5602b0f1347c44c31199cde37771bcd` with peer connectivity
  disabled. Both production replicas advanced after the writer rejoined
  Trystero, without a temporary tunnel or production Git push.
- Built the production app release from the verified APDS-backed replica.
  Verified both public repository pages, exact commit and raw file reads,
  signed Git activity, fresh clones, and rejection of Git write requests.
- Stopped the writer and removed both replicas' Git caches from their active
  directories. Both rebuilt from local APDS and cloned the same commit while
  the writer was offline. The retired public clone URL returned HTTP 404.
- Verified the APDS reconnect fix by starting Anproto's relay before its
  upstream peer was available. It connected when the Wiredove relay started.

The remaining rollout is ANBot `93061c0` on both Git replicas. The commit is
published and adds fast-forward enforcement for signed Git updates and
removes the publisher-qualified clone alias. Both replica services still
run `6636c3e`. After upgrading them, confirm that both public sites still
browse and clone the selected revision and that an unrelated Git history
cannot replace it.

## Verified starting point before the cutover

- The local Wiredove publisher already writes signed Git records, AndFS bundle
  blocks, and the signed announcement to APDS. The Git filesystem fallback was
  removed in ANBot `bb90b90`. ANBot still uses local state for its signing key,
  selected revision and rebuildable Git cache.
- ANBot `6636c3e` supports signed repository discovery and on-demand sync over
  APDS WebSocket peers and Trystero. APDS `b6be0c3` follows signed Git updates
  for configured repositories through the normal WebSocket gossip connection.
- Both production APDS relays watched the new publication and pulled
  `44486cc6364c72f5f109d92d3bf56a877943f3bf` over gossip. Each retained the
  signed update, manifest and 17 chunks, and verified the update after restart
  with zero additional fetches. The test used a temporary connection to the
  local publisher. That connection was removed after the test.
- Before the cutover the public Git routes served the older publication `QpmtWUnd…` at
  `94514ae`. Production APDS held the new repository before the Git routes switched. Both sites use ANProto App.
  See the [runtime runbook](RUNTIME_OPERATIONS.md) for effective service
  settings and rollback locations.

## Design and implementation

### APDS and peer gossip

Keep APDS as the only durable store for signed repositories, updates,
announcements, and AndFS manifests and chunks. Reuse the existing WebSocket
gossip connection for missing blocks and the existing Trystero transport for
peer requests. A fresh node should discover signed repository advertisements
from its connected peers. Fetch a bundle when a repository is selected or
watched. Use the repository ID and block hashes to request data. Any peer with
the verified bytes can supply them.

Finish the production peer configuration so a local writer can reconnect
through a configured reachable peer without an ad hoc SSH tunnel or a fixed
Git origin. Verify retry after an initial connection failure, reconnect, and
catch-up when records and blocks arrive in either order. The production test
required a sequential restart after a simultaneous restart left Anproto's
outbound WebSocket disconnected. Cover that startup order in a regression
test. Keep ordinary posts and image gossip working during the rollout.

Start with the existing implementations in APDS `relay-server.js`,
`lib/git-gossip.mjs` and `lib/git-peer.mjs`, and ANBot `peer-git.mjs` and
`vendor/apds/trystero.mjs`. Share the AndFS manifest contract across paths.
Keep the explicit repository discovery and fetch commands available for
bootstrap and diagnosis.

### ANBot publication and selection

Use one verified ref-advance operation for local CLI publication and signed
Git receive. Keep the current native Git bundles and signed record formats.
Serialize updates for a repository and ref. Verify the publisher, ref,
previous update and fast-forward ancestry. Make the signed records and
verified blocks durable in APDS before advancing the selected ref. Persist
and reuse the signed announcement on retry. A local push completes without
waiting on a public peer, GitHub or git-ssb.

Add a persistent read-only ANBot replica on production for each site's local
APDS. It should discover new updates already arriving through gossip, verify
the chain against the pinned repository and publisher, and select the exact
ref and commit only after the complete bundle validates. Keep serving the
last verified revision during incomplete transfers. Restarting the service
or deleting its Git object cache must allow recovery from local APDS. Use
ANBot `repository.mjs`, `storage.mjs`, `apds-git-store.mjs` and `sync.mjs`
as the starting points. Keep Git verification and serving in ANBot.

### Public Git routes and deployment

Configure the ANProto App gateway on both domains to serve the canonical
repository from each site's verified replica. Check repository overview,
commit, tree, raw file, and smart HTTP clone and fetch routes. Advertise the
new clone URL and use the same signed repository ID in feed links and the Git
workspace. Keep authenticated Git receive on the local writer. The public
gateway exposes read-only Git.

Use the verified replica for a production release test. Clone or fetch the
exact selected commit into a fresh release directory, run Git integrity
checks, install locked dependencies, build, then switch the app service with
a rollback path. The previous deployment test already demonstrated a build
from an isolated APDS-backed clone. Repeat it using the production peer
workflow. GitHub and git-ssb source synchronization can run separately.

## Retirement scope

- Retire the older `QpmtWUnd…` public service and routing once both sites serve
  `KVK0yrjw…` and the production rollback is verified. Ev approved a fresh
  publication. Migrating the old signed history and preserving its clone
  URLs are outside this cutover.
- Remove superseded preview routing, test drop-ins and temporary pull
  procedures once the normal path passes. Audit their live callers first.
- Replace fixtures that expect ANBot filesystem Git records or blocks with
  APDS-backed fixtures. Keep the old Git storage implementation out of the
  code and avoid adding a parallel store or permanent fallback.

## Acceptance checks

1. Start a fresh node with local APDS and peer connectivity. Discover the
   signed repository, select it by ID, and clone its exact verified ref.
   Confirm there are no ANBot Git record or block files outside APDS.
2. Disconnect the writer and make a local commit and push. Verify the local
   clone, one signed announcement and an offline completion. Reconnect.
   Both production peers should advance automatically through gossip, with
   no manual sync, temporary tunnel, GitHub fetch or HTTP push to production.
3. On both domains, open `#git/KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo`,
   browse the exact new commit and one of its files, and run a fresh public
   clone and `git fsck`. Verify both public branch tips match the local
   committed SHA and the public endpoints reject Git writes.
4. Disconnect the publisher again. Restart the replicas and rebuild their Git
   caches from their own APDS stores. Repeat the public browser and clone
   checks. Simulate a missing or corrupt block, an untrusted publisher and
   a non-fast-forward. The prior verified ref should remain available until
   a valid update completes.
5. Build and verify one production release using the verified APDS-backed
   clone. Record the repository ID, signed update ID, exact commit, both
   public clone URLs, and the release and rollback locations in the handoff.
