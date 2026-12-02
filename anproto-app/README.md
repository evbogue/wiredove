# ANProto App

One React and shadcn/ui application for Social and Workspace. The public names will be **Anproto** on anproto.com and **Wiredove** on wiredove.net. The eventual personal-site rollout is evbogue.com. The [original Wiredove application](../legacy-wiredove/README.md) lives in `legacy-wiredove/`, where this app also gets its shared protocol, media, transport, and server modules.

## Run locally

Start the local API backend from the repository root:

```sh
npm --prefix legacy-wiredove ci
HOST=127.0.0.1 npm --prefix legacy-wiredove start
```

Start ANProto App from a second terminal in the repository root:

```sh
npm --prefix anproto-app ci
npm --prefix anproto-app run dev -- --strictPort --port 5173
```

Open http://localhost:5173/. The app proxies API requests to `http://127.0.0.1:8000`. Set `WIREDOVE_PREVIEW_BACKEND` when starting Vite to use another Wiredove origin.

- **Social** starts with up to 50 recent verified posts, then shows older posts in batches of 25 and can publish signed text and media posts in local archive mode. The paperclip attaches PNG, JPEG, GIF, or WebP images and one audio or video file to new posts and replies. Supported video containers are MP4, WebM, and Ogg. The app verifies AndFS bytes before playback. Read-only share pages use native players for locally available audio and video. Attachments are written to browser APDS through the AndFS adapter before the signed post enters the local outbox. Retry delivery resumes missing uploads to the configured server before sending the exact signed post. Viewed media and the verified feed checkpoint are cached in the browser. The app uses the same pinned APDS module as Wiredove and requires choosing a public key before publishing. Confirmed publication shows a short toast with a link to the post. Failed deliveries stay beside the composer with Retry delivery and survive reload in the signed outbox.
- The inline composer stays above the main feed. The bottom-right **New post** button opens the same draft in a popup from any writable screen. On phones, the popup fits above the keyboard.
- New posts, replies, public messages and edits go through **Preview** before **Publish**. **Back to editing** keeps the current text and attachments. The draft and preview show your message avatar, display name, and a Now timestamp. Preview and Publish have visible labels. The other composer controls use icons with accessible names. The app’s question mark explains why a signed post can’t be recalled.
- Photos use a single tile or a two-column grid of square tiles. A single portrait photo is cropped to a square in the card. Galleries with more than four photos show the remaining count on the fourth tile. Open a tile to browse the full images. Composer previews use the same layout.
- Reply, public-message and edit drafts save in this browser for the current identity and target. Reopen the same composer after closing it or reloading to restore its text and any reply attachments. The **Discard draft** trash icon removes it. Sending clears the draft once the signed publication has been saved.
- **Git activity** appears in Social when an ANBot Git gateway is configured. A signed repository card opens the repo by its record hash. Initial publication and push cards also link to the exact revision. The app reads the Git record stream and verifies the pusher's signed announcement inside each push receipt. Revision cards show up to three commit subjects at first, each with a link to the exact commit. Expand the list for the rest of the signed receipt, which contains up to 20 commits. The commit link opens inline file diffs. For a multi-commit push, **Compare push** in the card menu compares the exact before and after commits when both updates are available. The repository card shows the branch tracked by the publication.
- Older posts in the feed and author views load as you approach the last card. **Load more posts** also works with the keyboard. When you're reading farther down the feed, newer arrivals wait behind **Show new posts**.
- **Message cards** use Wiredove’s shared Markdown renderer for formatted text and links. The app gallery and public share pages recognize the same signed AndFS image references in Markdown and show alt text when an image is unavailable. Cards offer replies, thread and author views, shareable links, author-owned edits, edit history, and **Raw**. That dialog shows the signature and content of the displayed version. Hide, mute, and block apply to this browser’s preview. These controls are reversible and leave the archive intact. Author and message links use a bare `#<id>` like Wiredove. The app uses verified archive records and the current identity to resolve the destination. With `WIREDOVE_PREVIEW_SHARE_BACKEND` configured, the Share dialog and Share profile issue short public links from that server. The [runtime guide](../docs/RUNTIME_OPERATIONS.md#enable-public-share-pages) covers setup and alias storage.
- **Workspace** uses the same feed and adds a sidebar and a repository page with files, paged history, branches and tags, commit details, per-file diffs, and comparisons. Files and diffs scroll within the page. File links and **Copy commit link** pin the exact revision. **Refresh** reads the current publication on an unpinned page. **Discuss this commit** appends the pinned link to the existing Social draft and opens the popup from the commit page when publishing is enabled. Use the Workspaces button in the navbar to open or close the sidebar; on phones it opens as a drawer. Start Wiredove with `WORKSPACE_GIT_UPSTREAM` pointing to an ANBot instance with a selected repository to try the file tree and text previews.
- **Source code** opens the anproto-app/ folder of the published Wiredove repository from the Git folder icon beside Peers and Settings. Set `ANPROTO_GIT_REPO` to the full URL-safe repository hash from its ANBot clone URL. The link opens the repository by hash inside Wiredove in either layout. Set `WIREDOVE_PREVIEW_GIT_BACKEND` if Git reads come from a separate ANBot origin.
- **Peers** opens from the header in either layout. Its question mark explains how Wiredove verifies the same signed post from different connections. It shows WebSocket relay URLs and connection status, plus the IDs of peers currently connected in the Trystero room. When a WebSocket is unavailable, the client polls and sends through the relay's HTTP gossip endpoints, retrying failed sends while the connection remains enabled. Missing images and AndFS blocks can also be fetched over HTTP, verified by hash, and stored locally. Add relay addresses and connect or disconnect them individually. Join or leave the room and pause or resume sync with a connected peer. The app connects to `wss://pub.wiredove.net/` and joins the Trystero room by default. It remembers if you disconnect the default relay or leave the room. Added relay addresses are saved in the browser and connect on request.
- **Peer lookup** starts when you open a bare `#<hash>` that is missing from the feed. The existing Wiredove queue prioritizes the selected record, its signed content, and its immediate parent. Visible legacy APDS images use the normal lane. Author history follows up to 32 `previous` links per discovered head at low priority. The app checks signature and content hashes before indexing a record and caches verified records for reopening offline. Use **Retry lookup** after an unanswered request.
- **Peer media** checks the browser cache and fetches verified AndFS blocks from the signed media origin, enabled relays that serve AndFS blocks over HTTP, or a Trystero peer running the same block exchange. Origin-free references also try Wiredove’s public media store. For historical APDS photos, the app requests the hash from peers and also checks enabled relays over HTTP. It verifies the original data URL before caching it. Historical anblob media uses the existing HTTP reader. Replication depends on which records and blocks the peers hold. A thread can discover newer replies through announcements and archive polling.
- The **Workspaces** button in the navbar opens or closes the sidebar without navigating away from the current page.
- **Identity setup** starts from the key icon or the composer before the first publication. Generate or regenerate a candidate, or search for a case-sensitive, two-character Base64 prefix. **Use this key** saves the keypair in the app’s browser storage, opens the new public profile, and opens its editor. **Restore backup** opens a returning user’s profile directly.
- **Profile** opens from the avatar and shortened key in Social or the Workspace sidebar. On your own page, the pencil opens a popover for display name, bio, links, photo, and key backups. Closing the popover keeps unsaved edits in memory for that profile until you save, cancel, or reload. Saving publishes a signed profile update. Photo edits retain the original and crop. A private backup can be downloaded or restored under **Public key and backups**. Restore validates the file and requires pending signed deliveries to be retried first.
- **Post notifications** in Settings enables Web Push on this device. A new post confirmed by the local archive or through the hosted Wiredove publishing gateway can alert for five minutes from its signed timestamp. Replies and media-only posts qualify. Replaying the same post stays silent. Tapping an alert opens its post in the app. Use HTTPS or localhost and serve the app worker from the app’s own origin.
- **Settings** opens from the header gear. It controls light and dark mode and can delete the app’s local browser data after confirmation. Download a backup from your profile editor first if you want to keep your identity.
- To let visitors browse a hosted feed before choosing a key, set `WIREDOVE_PREVIEW_FEED_BACKEND=https://bot.anproto.com` when starting Vite, or put it in the app’s ignored `.env.local`. The browser verifies records and polls through a GET-only proxy while the tab is visible. Saving or restoring a key switches both views to the writable backend, which defaults to the local Wiredove archive. Already-saved identities open in writable mode. The **Write a post…** composer is at the top of **Feed**.
- Video posts include a **Direct video link** to `/media/<manifestHash>` on the media source. In Vite, the writable backend serves uploads and has priority for media reads, with the hosted feed backend available as a fallback. The source must have the media blocks to serve the file. A standalone same-origin `blob:` URL or Markdown image can display while the creating browser keeps that URL alive.
- Set `VITE_WIREDOVE_HOSTED=1` when running or building the app to use the ANBot-backed feed and publishing routes of a Wiredove gateway. Use a disposable local gateway for publishing tests. The origin selected for the app keeps its own browser storage.

Run `npm --prefix anproto-app run build` with the same feed settings to bundle the app and `npm --prefix anproto-app run preview` to serve that bundle with the same API proxy.

For a standalone build with its own API and storage, see the [ANProto App runtime](../docs/RUNTIME_OPERATIONS.md#anproto-app-runtime). Existing environment variable names remain supported.


## Preview an author homepage

Use a disposable local APDS store and a new app state directory. With APDS
listening on port 9000, run from the Wiredove checkout:

```sh
npm --prefix anproto-app ci
npm --prefix anproto-app run build
demo_state="$(mktemp -d)"
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR="$demo_state" PORT=8794 \
  WIREDOVE_PUBLIC_SHARE_ORIGIN=http://127.0.0.1:8794 node serve-app-node.js
```

Open http://127.0.0.1:8794/. Under **Peers**, disconnect the default relay and
Trystero before publishing test posts. Create a demo identity, publish a profile and
a top-level post, then copy the public key from your profile. Stop the app and
restart it from the same shell, pointing at the same APDS store:

```sh
APDS_ORIGIN=http://127.0.0.1:9000 DATA_DIR="$demo_state" PORT=8794 \
  WIREDOVE_PUBLIC_SHARE_ORIGIN=http://127.0.0.1:8794 \
  SITE_FEED_AUTHOR='<demo public key>' node serve-app-node.js
```

The homepage shows up to 12 recent top-level posts by that author. Open it in
a separate browser profile to test anonymous reading. Disconnect its default
relay and Trystero at http://127.0.0.1:8794/app#peers before publishing a test
reply. Then use the homepage’s **Reply** or
**Follow** to open the corresponding thread or author in the same-origin app.
Set up or restore a key when prompted, then use the thread's reply composer or
the author's follow control. Follows are saved per identity on the browser.
Use a seeded local APDS replica and substitute your public key to preview your
real feed. Disable the homepage by leaving `SITE_FEED_AUTHOR` unset.
