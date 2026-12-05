# Application runtime operations

This runbook covers [ANProto App](#anproto-app-runtime) and the [original Wiredove runtime](#legacy-wiredove-runtime).

## Legacy Wiredove runtime

Run the commands in this section from `legacy-wiredove/`. The old site and embeds run from this directory. ANProto App also imports shared modules from it.

This file is the single current runbook for Wiredove runtime operations: the
default Node server, checks, Docker, and production cutover/rollback. Detailed
procedures live here so there is exactly one current authority; other documents
only point here. Dated deployment evidence stays where it was recorded: the
"Production release verified" session entries in [legacy agent notes](../legacy-wiredove/AGENTS.md),
whose older Deno-only deployment procedure is preserved verbatim and labeled
historical, and [HOST_PROXY_WORK_ORDER.md](HOST_PROXY_WORK_ORDER.md) for the independent
host services, which are outside the application runtime. Completed consolidation evidence lives in the [recovery guide](SECOND_NODE_RECOVERY.md),
[behavior matrix](BEHAVIOR_MATRIX.md), and [release record](RELEASE_RECORD.md).

Wiredove's default server is Node.js 22+ (`npm ci && npm start`). Both Node and
optional Deno (`npm run start:deno`) use `server/handler.js`, identical routes and
disk formats. Keep the Deno launcher and lockfile for compatibility and rollback.
Browser CDN imports are browser dependencies, not Node server dependencies.

## Low-bandwidth local testing

1. Keep a persistent local test dataset outside disposable checkouts. Start
   Wiredove with `HOST=127.0.0.1 PORT=8000 DATA_DIR=/absolute/path/to/test-data npm start`
   after installing dependencies with `npm ci`. Use the same URL and dedicated
   browser profile across manual runs so IndexedDB survives. Keep that profile
   separate from your everyday Wiredove identity.
2. Before testing, verify that the local dataset serves the latest post hashes
   needed for the test and that their referenced media loads. Keep a known-good
   local snapshot for reseeding. When a newer dataset is needed, catch up on
   Wi-Fi by fetching missing posts and media incrementally. On a hotspot, use
   the existing snapshot or local fixtures.
3. For sync testing, start a separate, persistent local APDS relay seeded with
   the relevant posts, heads and legacy image blobs. In a local-only checkout,
   point `makeWs` in [connect.js](../legacy-wiredove/connect.js) at the loopback relay and
   disable the public `makeRoom('wiredovev1')` connection. Set
   `FEED_ROWS_UPSTREAM` to the local HTTP upstream serving feed rows. The Node
   server's feed setting only affects server-side feed requests. Browser alias
   lookups and Settings' remote log can still call the public relay directly.
   Block external data requests and WebSockets in the test browser, then verify
   in its Network panel that sync and feed requests stay local before opening
   a fresh profile. Keep local endpoint edits out of source commits.
4. For a clean browser state or when a seeded relay is unavailable, use local
   fixtures. For example, run
   `WIREDOVE_TEST_RUNTIME=node node tests/application-flow.browser.cjs` for
   a local archive/media test with website relay sync disabled. Its browser
   dependencies can still require small CDN or GitHub downloads. Use the
   [second-node recovery fixtures](SECOND_NODE_RECOVERY.md) when historical
   image and media coverage is needed.

## Verification and route inventory

`npm run check`, `npm test`, `npm run test:media`, `npm run test:server` and
`WIREDOVE_TEST_RUNTIME=node npm run test:browser` require no Deno for application
execution. Some browser fixture servers still use Deno; the full application flow
selects the actual Node handler. `npm run check:deno`, `npm run test:media:deno` and
`TEST_DENO_PARITY=1 npm run test:server` verify optional Deno compatibility.

`tests/server.test.js` exercises real listeners and disk reopen, not just handlers:

| Routes | Contract |
| --- | --- |
| `/`, static JS/CSS, `/client/*`, `/vendor/*`, `/embed.js`, `/app-embed.js`, `/dist/app-v1/*` | MIME, GET/HEAD, conditional reads, ranges, public module CORS |
| `/api/application` | Exact signed archives, validation, duplicate retry and durable retrieval |
| `/api/media`, `/blobs/<AndFS hash>`, `/media/<hash>` | Signed authorization, verified blocks, limits, ranges/HEAD, corruption and restart |
| `/blobs/anblob:v1:…` | Historical PUT/GET/HEAD, unchanged identifiers and bytes |
| `/vapid-public-key`, `/subscribe`, `/unsubscribe`, `/push-now` | Existing keys, persistent subscriptions, injected delivery and expired pruning |
| `/feed-rows/home`, `/feed-rows/author/*`, `/feed-rows/alias/*` | Upstream feed contract and error responses |
| Private paths and malformed URLs | Reject data/config, dotfiles, node_modules, traversal, private/outside symlinks; malformed escapes return 400 |

Route precedence is archive, AndFS, legacy blobs, notifications/feed, then static.
The browser suite verifies website and separate-origin application behavior,
identity/profile/draft recovery, media, exact retries and warm-cache upgrades with
public fixture writes blocked. This is runtime acceptance, not full shared-UI parity.

The read-only monitor uses Node filesystem APIs and local pinned ANProto/YAML:
`node scripts/monitor-posts.js data/monitor.json`. It preserves atomic cursor
updates and the exclusive overlap lock. Browser imports remain unchanged.

## Docker

`docker compose up --build -d` starts Node on port 8000 with a persistent named
volume. The image runs as UID 1000 (`node`); fresh named volumes inherit writable
ownership. VAPID config lives inside the volume at `/app/data/config.json` and is
retained across recreation. Never overwrite existing keys when migrating data.
For an existing bind mount, ensure UID 1000 can write it and set
`VAPID_CONFIG_PATH` to the existing config (mount it privately). Back up data first;
do not switch an existing bind deployment to a new empty named volume.

Only production npm dependencies are installed from the lockfile. Private config,
data, keys, environment files and local tooling are excluded from the build.
CI builds the image, verifies non-root startup and health, and compares the public
VAPID key across restart with the same volume. CI does not deploy services.

## Production cutover and rollback

Read `/root/AGENTS.md` and `systemctl cat wiredove.service` before operating the
host. Preserve `/root/wiredove` and its production-only changes. Fetch source,
create a detached release worktree at the reviewed commit, install production npm
dependencies in `legacy-wiredove/` and link its `data` to `/root/wiredove/data`. Keep port 8081 and
`VAPID_CONFIG_PATH=/root/wiredove/config.json`.

Stage Node on another loopback port with a separate data directory and a private
copy of the existing config. Never run concurrent Node/Deno writers on live data.
Back up the service unit, data and config with private permissions. Stop Wiredove,
then set WorkingDirectory to the release’s `legacy-wiredove/` directory and
ExecStart to `/usr/bin/node serve-node.js`,
reload systemd and start it. Verify service logs, public asset SHA-256, media and
isolated read-only browser smoke. Retain the old release and Deno executable.

Rollback: stop Wiredove, restore the saved unit (old WorkingDirectory and Deno
ExecStart), daemon-reload and start; verify public assets and service health. No
schema conversion occurs. Code rollback does not undo signed public writes.

## Independent host services

The shared TLS proxy and HTTP redirect are separate releases. Other hosted apps
are outside Wiredove's migration. See
[HOST_PROXY_WORK_ORDER.md](HOST_PROXY_WORK_ORDER.md); keeping Deno
installed is deliberate, not an application dependency. Production status and
observed validation are recorded in [legacy agent notes](../legacy-wiredove/AGENTS.md).

## Verified application release — 2026-11-04

Production runs Node 22.22.0 from `/root/wiredove-release-0086c74`. Previous Deno
release `a25a0be` and private unit/data/config backup at
`/root/deploy-backups/wiredove-node-0086c74/` are retained. All 112 persisted files
matched backup after cutover; public source hashes and read-only mobile browser
smoke passed. See [legacy agent notes](../legacy-wiredove/AGENTS.md) for checks and scope. The independent proxy remains Deno.

## Shared application closeout release — 2026-11-07

Wiredove runs Node from `/root/wiredove-release-d80b0b9`; evbogue.com source
`9d132c9` pins the same application `d80b0b9`. See the release record for observed
checks. Wiredove rollback unit/data/config are retained under
`/root/deploy-backups/wiredove-closeout-d80b0b9/`. Restore the saved unit to select
`0086c74`, reload systemd and restart Wiredove; both releases use the same data.
Do not restore old data over later publications.


## Enable public share pages

Set `WIREDOVE_PUBLIC_SHARE_ORIGIN` to the public HTTPS origin that owns
the links. Loopback HTTP works for local review. Share pages read the local
APDS inventory. Configure the local APDS to receive the public records that
the site should serve. This includes ANBot posts when the site and ANBot
share a local APDS instance.

Carry `DATA_DIR/public-share/aliases.json` forward with the data directory.
The server uses a single writer for its alias file. Back up the
alias file during releases so old links retain their destinations. The full
43-character URL-safe ID is canonical. Share reserves an eight-character
alias and extends the new prefix by one character at a time on collision.

Public pages work with JavaScript disabled. They use a locally available
signed AndFS image for the preview when eligible and use the same Lucide
bird as the prototype otherwise. The App button opens the shared post or profile
and starts local sync. Each post timestamp also opens its post in the app.
Readers can create an identity from the app.

ANProto App can use the same public share server by starting Vite
with `WIREDOVE_PREVIEW_SHARE_BACKEND` set to that server's origin. Set
`WIREDOVE_PUBLIC_SHARE_APP_ORIGIN` on the share server to the prototype's
origin to send App and timestamp links to its hash routes. Configure the
prototype to read the same archive as the share server. Loopback HTTP is
supported for local review.

## Legacy APDS profile photos

Posts carry the author's profile photo in signed frontmatter, and older
photos are APDS blobs referenced by a 44-character base64 hash. The media
service serves those at `GET /blobs/<hash>` (percent-encode the hash). On
a cache miss it fetches the data URL from the APDS relay, verifies
SHA-256 of the bytes equals the hash, decodes the image, and caches the
raw bytes under `DATA_DIR/legacy-blobs/` (8 MiB per photo, 256 MiB total).
Only images are stored or served; anything else stays unavailable and the
page keeps its initials fallback. Set `LEGACY_BLOB_UPSTREAM` to the relay
origin (default `https://pub.wiredove.net`); set it empty to serve local
cache only. Share pages resolve a 44-character photo at `/media/` first,
then at this route.

## ANProto App runtime

From the repository root, install the backend and frontend dependencies, build
the app, and start its standalone server:

```sh
npm --prefix legacy-wiredove ci --omit=dev
npm --prefix anproto-app ci
npm --prefix anproto-app run build
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR=/absolute/path/to/app-data HOST=127.0.0.1 PORT=8793 node serve-app-node.js
```

Use a dedicated writable `DATA_DIR`. The application archive, media, and
notification keys use that directory. Set `SITE_TITLE` on each application service
to customize the browser tab title. Set `APDS_RELAY_URL` to the site's public
WebSocket relay URL. `VAPID_CONFIG_PATH` can point at an existing notification key
file when upgrading a deployment. On wiredove.net, set
`APDS_BROWSER_DATABASE=wiredovedbversion1` to retain same-origin browser
identities and APDS storage from the legacy site. Set
`WIREDOVE_PUBLIC_SHARE_ORIGIN` and `WIREDOVE_PUBLIC_SHARE_APP_ORIGIN` to the
site's HTTPS origin. Set `APDS_ORIGIN` to the loopback origin of Node APDS.
Web Push is fed from relay gossip as well as app-server saves by default
(every 5s), so posts submitted directly to the relay (for example by
assistants) notify subscribers. Set `NOTIFICATIONS_RELAY_POLL_MS=0` to
disable, or another interval to tune it. `NOTIFICATIONS_RELAY_URL` defaults
to `https://pub.wiredove.net`.
All three application services require `APDS_ORIGIN`. Node APDS serves the durable
public record inventory and exact record lookup. Application and share reads
use that inventory, and new AndFS uploads store blocks and media metadata in
APDS. Existing AndFS media remains readable from the previous app directory
on an APDS miss. Retain the old state directories for historical recovery.
The browser can also replicate from configured peers.
An optional `WORKSPACE_GIT_UPSTREAM` supplies read-only Workspace Git views.

### ANProto App production deployment

All three domains use the verified release selected by
`/opt/anproto-app-current`. Each systemd service has that symlink as its
`WorkingDirectory` and keeps its own runtime settings and state.

| Domain | Unit | Loopback port | State |
| --- | --- | --- | --- |
| anproto.com | `anproto-app-anproto.service` | 8795 | `/var/lib/shadcn-wiredove` |
| wiredove.net | `anproto-app-wiredove.service` | 8796 | `/root/wiredove/data` |
| evbogue.com | `anproto-app-evbogue.service` | 8797 | `/var/lib/anproto-app-evbogue` |

Run `git push` through the local publishing remote. Verify the signed
announcement and that the public Wiredove Git replica serves the exact
published `master` commit. Then run from that checkout:

```sh
ssh root@evbogue.com bash -s -- "$(git rev-parse HEAD)" < scripts/deploy-production.sh
```

The command builds once in a fresh directory from the public Git replica
and reuses a release directory on repeat runs. It switches the shared
pointer, restarts each service, and checks the public title, JavaScript,
feed, Git commit and Web Push key. The evbogue.com check also covers its
signed-out homepage and timeline. A failed rollout restores the previous
pointer and restarts any services already switched. The command prints
the backup path containing the previous release and unit settings.

The proxy redirects shadcn.anproto.com to anproto.com, retaining path and query.
Wiredove uses its existing VAPID configuration and media storage.

All three application services use `http://127.0.0.1:9001` for record
and media storage and the notification poller. Both
`wss://apds.wiredove.net/` and `wss://apds.anproto.com/` reach the same
relay on port 9001. The application services leave the alternate relay
unset because the two hostnames share a store.

The existing pub.wiredove.net relay on port 9000 remains active.
Port 9002 retains the former Anproto store for rollback and the
independent Anproto Git replica. The replication timer continues to keep
signed records current. Use `journalctl -u apds-replication.service` to
review recent pulls. Check APDS routing by comparing the record inventory
cursors at both public APDS hostnames with the loopback listener on port
9001.

### Troubleshoot relay-fed Web Push in production

If posts sent from the app trigger pushes but fresh posts sent directly
to APDS do not, check the app service's relay poller first. App-server
saves trigger notifications separately. For relay posts, polling defaults
to every five seconds when `NOTIFICATIONS_RELAY_POLL_MS` is unset. An
explicit value of zero disables it. Verify polling with the service
journal and a fresh relay-only post.

1. Start with the domain installed on the phone. Confirm the app unit
   and the shared APDS HTTP port before changing anything.

   | Installed site | App unit | Notification relay |
   | --- | --- | --- |
   | anproto.com | `anproto-app-anproto.service` | `http://127.0.0.1:9001` |
   | wiredove.net | `anproto-app-wiredove.service` | `http://127.0.0.1:9001` |
   | evbogue.com | `anproto-app-evbogue.service` | `http://127.0.0.1:9001` |

2. Read the running process's poll interval without dumping the rest of
   its environment. Check that the selected relay supports polling:

   ~~~sh
   unit=anproto-app-anproto.service    # choose the installed site's unit
   relay=http://127.0.0.1:9001        # shared APDS HTTP origin
   systemctl show "$unit" -p EnvironmentFiles -p DropInPaths
   pid=$(systemctl show "$unit" -p MainPID --value)
   if [ "$pid" -gt 0 ]; then
     sudo awk -v RS='\0' '/^NOTIFICATIONS_RELAY_(POLL_MS|URL)=/{print}' "/proc/$pid/environ"
   fi
   since=$(( ($(date +%s) - 300) * 1000 ))
   curl -fsS --max-time 10 "$relay/gossip/poll?since=$since" |
     jq -e '(.messages | type == "array") and (.nextSince | type == "number")'
   ~~~

   If polling is already enabled, verify the effective relay URL
   (defaults to `https://pub.wiredove.net`) and
   inspect the service journal before making changes. Do not share the
   full service environment or subscription records.

3. Record the current values. If polling is off or points at the wrong
   relay, set both of these on the selected **app** service only. If an
   existing environment file sets either variable, edit the effective
   file using plain `NAME=value` lines; it overrides `Environment=`
   assignments. Otherwise, add a named drop-in such as
   `/etc/systemd/system/<unit>.d/relay-notifications.conf`:

   ~~~ini
   [Service]
   Environment="NOTIFICATIONS_RELAY_POLL_MS=5000"
   Environment="NOTIFICATIONS_RELAY_URL=http://127.0.0.1:9001"
   ~~~

   Substitute the matching relay from the table. Reload systemd if the
   unit or drop-in changed, restart just the selected app unit, and
   verify the effective poll interval. Keep the existing VAPID keys,
   subscriptions, and relay cursor.

4. With the phone subscribed to that domain and the PWA backgrounded,
   publish one fresh signed text post **directly to the selected APDS
   relay**, not through the app. Verify that the relay serves it and
   the phone receives one notification. Then confirm an app-published
   post still alerts. Use fresh posts: notifications expire five
   minutes after the signed timestamp. If delivery fails, check whether
   `notification-relay-state.json` in the app's data directory updates,
   and review `journalctl -u "$unit" --since '10 minutes ago'` for
   `Relay notification poll failed`, `Push failed`, or
   `Removing expired subscription`. A recorded notification ID does
   not prove successful delivery; temporary push failures are not retried.

5. To roll back, restore the previous values or remove only the drop-in
   added for this change, reload systemd if needed, and restart that app
   unit. Do not delete data or rotate keys. Repeat on the other domain
   only after the first passes.

### Production Git replication

The canonical Wiredove repository is
`KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo`. Anproto and Wiredove expose
`/git/KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo.git` for read-only
clone and fetch. Evbogue.com also exposes the repository through its
configured upstream. `ANPROTO_GIT_REPO` selects it in each app. Set
`ANPROTO_GIT_UPSTREAM` to the configured local replica.

| Site | Git replica unit | Git origin | APDS origin |
| --- | --- | --- | --- |
| Wiredove | `anproto-git-wiredove.service` | `http://127.0.0.1:18795` | `http://127.0.0.1:9001` |
| Anproto | `anproto-git-anproto.service` | `http://127.0.0.1:18796` | `http://127.0.0.1:9002` |

Wiredove's replica pulls from Trystero room
`wiredove-KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo`. Its APDS gossips
signed records with Anproto's APDS, which requests missing AndFS blocks on
the same connection. Anproto's replica verifies and selects from its own
APDS WebSocket endpoint. The replicas keep serving their last verified Git
revision during outages. Use `git ls-remote` on both public URLs and
`journalctl -u anproto-git-wiredove -u anproto-git-anproto` to check
convergence.

The ANBot units keep only their serving selection, identity, and caches.
APDS holds the durable signed records and AndFS blocks. Keep the writer's
signing key private. The production Git endpoints accept read operations.

### Staging multiple Git repositories

Keep the primary repository configured with `ANPROTO_GIT_REPO` and
`ANPROTO_GIT_UPSTREAM`. Set `ANPROTO_GIT_REPOSITORIES` to a JSON object
mapping additional full URL-safe repository IDs to their read origins. Use
one ANBot selection directory and listener per repository. All listeners
can use the same local `ANBOT_APDS_ORIGIN`. The app routes clone, fetch,
and repository-scoped browser reads by full ID. The primary still serves
the existing gossip poll. Give the app operator control of the mapping.

To check local recovery, sync both selections to the shared replica APDS,
stop the origin services, and restart the replica readers with empty Git
caches and the same selection directories. Clone each repo through the app
and verify its expected tip and files. The workspace `publish/test-local.sh`
exercises this flow with disposable stores. This configuration uses explicit
routes. Repository discovery and on-demand recovery are tracked in the
[multi-repository Git work order](MULTI_REPOSITORY_GIT_WORK_ORDER.md).

## Local Anproto Git publishing

Use the local signed Git writer on port 8793 and APDS on port 9000.
Start APDS before the writer so ANBot can recover the selected Git bundle.
Start the Wiredove writer from the ANBot checkout:

```sh
ANBOT_APDS_ORIGIN=http://127.0.0.1:9000 node anbot.mjs serve \
  --data "$HOME/.anbot-wiredove-apds" --host 127.0.0.1 --port 8793 --enable-push \
  --trystero-room wiredove-KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo
```

Start APDS from its checkout:

```sh
APDS_DATA_DIR="$HOME/.local/state/apds-wiredove" APDS_PORT=9000 node serve-node.mjs
```

To browse the feed and repository, build the app and start it from its checkout:

```sh
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR="$HOME/.anbot-wiredove-preview" HOST=127.0.0.1 PORT=8794 \
  WORKSPACE_GIT_UPSTREAM=http://127.0.0.1:8793 \
  ANPROTO_GIT_UPSTREAM=http://127.0.0.1:8793 \
  ANPROTO_GIT_REPO=KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo \
  node serve-app-node.js
```

Run `git push` from the enrolled `master` checkout. The publisher verifies
the signed Git ref, submits the announcement directly to APDS, and verifies
it in the APDS poll. Open the app on port 8794 to see the announcement and
its workspace commit link. The app can be stopped during a push. APDS stores the signed
repository records and AndFS bundle blocks. ANBot keeps the local selection,
signing identity, and rebuildable Git cache.
The app exposes read-only Git clone and fetch at
`/git/KVK0yrjwSZEeGtWjBKXw-nqnbv0jP95DzDr2u24l9Uo.git`.

On Ev's Mac, launch agents `net.wiredove.apds-git` and
`net.wiredove.anbot-git` keep the local services running. Production can
catch up as soon as the writer reconnects to Trystero. The Git cache can be
rebuilt from APDS and the selected revision; the source checkout is only
needed for new local Git pushes.
