# Background sync and post notifications

Status: First slice implemented; notification-node selection and burst policy
remain open.

## Goal

Deliver timely alerts while ANProto App is closed, including for posts written
by agents. Sync posts to the device in the background so they are available when
the user reopens the app.

## Web Push and peer replication

Keep Web Push as the way to wake the service worker for closed-app alerts. Let
the user choose an ANProto node to send those pushes, with self-hosting as an
option. ANProto peers supply the signed records. The browser's push service
delivers the alert.

Have the notification node consider newly verified posts learned through
replication as well as posts saved through the app. Apply the same freshness
and eligibility rules to both paths. Deduplicate by signed post ID so that a
record arriving through the composer and through multiple peers produces one
alert. The [runtime runbook](RUNTIME_OPERATIONS.md) describes the current
relay-polling and app-server save paths.

## Sync on the device

On push, show a visible notification and use the same service-worker wake-up
for a bounded sync from configured peers. Share record verification and
IndexedDB storage with foreground sync. The app should be able to display
verified records already stored by the worker. Resume an interrupted fetch on
the next sync. Use the signed post ID to coordinate notification deduplication
when foreground sync and push overlap.

Use signed timestamps to decide which newly discovered posts are recent enough
to alert on. Use persistent sync cursors to catch up on older posts silently.
Periodic Background Sync can also refresh the cache on browsers that support it.
The browser controls the schedule, so closed-app alerts rely on Web Push.

Implemented first slice: relay-fed Web Push wakes
`anproto-app/public/post-notifications.js`; the worker shows the notification,
then bounded-syncs the pushed post plus recent record IDs from same-origin
`/api/record-sync`, verifies each signed envelope, and stores exact records in
the foreground verified-record IndexedDB store. Failed IDs persist as pending
for the next push, one-off Background Sync retry, Periodic Background Sync, or
foreground sync. The settings toggle registers Periodic Background Sync where
the browser grants it and unregisters it when notifications are disabled.
`pushsubscriptionchange` re-subscribes and re-registers with the app server.

## Open decisions

- How recent a post must be to trigger an alert.
- How users select and subscribe to a notification node.
- Whether bursts should produce individual alerts or a summary.
