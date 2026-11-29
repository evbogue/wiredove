# Anproto Git replication through AndFS

Use one signed repository hash for Wiredove source across the publisher, replicas, and public Git browser. Each branch update points to a native Git bundle stored as an AndFS file. A replica verifies the signed update, retrieves the bundle through AndFS, and serves the resulting ref through ordinary Git clone and fetch.

## Supported app location

ANProto App is the only supported app location for this cutover. Run app-facing clone, Git browser, and raw-file checks through ANProto App. Remove app routing and configuration used solely by retired locations after verifying that ANProto App has no dependency on them. Preserve signed repository history and the Git and AndFS interfaces needed for replication and recovery.

## Local publisher cutover

The enrolled Wiredove push verifies the Git update on local ANBot and submits
its signed feed announcement directly to local APDS. The app reads the
announcement from APDS. Git updates and AndFS bundles still use ANBot's
repository store. Moving them to APDS requires a durable, verified binary
block write and replication path. See [local Git publishing](RUNTIME_OPERATIONS.md#local-anproto-git-publishing)
for the running configuration.

## Public repository identity

ANBot already implements the core model. `repository.mjs` creates a native bundle, `storage.mjs` stores it by AndFS manifest hash, and `sync.mjs` fetches signed records and verified blocks from another node. The bare repository is a serving cache.

Wiredove's local publishing hook pushes to a loopback ANBot repository identified by `Rcscq09l…`. The public clone route serves a separate repository identified by `QpmtWUnd…`. On November 28, 2026, the local mirror served `48ad8aa` and marked it published, while the public route advertised `94514ae`. The announcement reached the public feed. A replica pins a repository ID and verifies its publisher, so the two histories cannot be joined by copying a bundle or changing a URL. The [runtime runbook](RUNTIME_OPERATIONS.md#historical-public-anbot-source-for-anproto-app) records the unresolved signing identity dependency.

## Implementation order

1. **Establish the canonical publication.** Prefer the existing public hash to preserve clone and browser links. Export and verify its repository record, publisher public key, selected update chain, and bundle availability. Identify an authorized signer for that publisher and check that the desired source tip fast-forwards the public ref. Seed the writer from the verified public selection. Keep the signing key on the writer. If the publisher key is unavailable, preserve the old repository and its signed history at the existing URL. Treat the creation of a successor hash and its documented relationship to the old one as an explicit migration decision.
2. **Use the shared AndFS path.** Keep the existing signed `git-repo` and `git-update` formats. Use native Git to create one self-contained bundle per branch update for the first cutover. Route file storage and retrieval through the existing AndFS adapter over APDS. Preserve existing manifest hashes and support reading historic blocks during migration. Pin or retain the manifest and all referenced chunks for each supported update. Keep Git pack and ref handling in the ANBot adapter. Defer incremental packs, multiple branches, and delegation until the single-ref workflow works.
3. **Converge the write paths.** Have CLI publication and signed Git receive, wherever retained, call the same ref-advance operation. Serialize advances for the canonical repo and ref. Verify the signer, expected previous update, and fast-forward relationship. Verify the bundle and exact advertised ref and commit before selecting the update. Make the blocks and signed record available to replicas before advertising the new selection. A retry after interruption reuses a durably staged update and its bundle.
4. **Replicate and verify the public ref.** Configure a disposable second node with the canonical hash and its verified publisher. Use ANBot's existing sync path as the baseline and replace its Git-specific block path with shared AndFS retrieval once APDS can provide the same bytes. Validate Git connectivity before switching the replica's selected ref. Missing chunks, invalid records, or incompatible ancestry leave the last valid ref cloneable. Wire the production read route to the verified replica after the recovery test passes.
5. **Verify public replication independently.** Track the exact public ref,
   commit page, and any public feed delivery separately from local publication.
   Preserve historical clone URLs, signed records, and required reads. Keep
   application deployment outside the Git publication path.

## Code and configuration to retire

| Area | Retirement decision | Gate |
| --- | --- | --- |
| Local publisher | The installed Wiredove profile uses the loopback ANBot writer and submits announcements directly to local APDS. It saves one announcement with a workspace commit link for retries. | The local integration test verifies push, retry, and reconstruction on an independent peer. |
| ANBot storage and sync | Replace the private block-store wiring in `storage.mjs`, the block-fetch and reconstruction logic in `sync.mjs`, and the block-serving plumbing in `anbot.mjs` where shared APDS/AndFS provides equivalent reads. Inventory HTTP and Trystero consumers before removing flags or routes. Keep any legacy reads still needed to recover historical bundles. | A fresh replica can recover both new and historical bundles through the shared adapter. |
| ANBot publication | Consolidate CLI publication and `stageReceive` around one verified ref-advance operation. Remove duplicate bundle, selection, and verification steps where the shared operation covers them. Keep native Git clone/fetch and signed receive on the canonical writer where the normal push workflow uses it. | CLI and receive tests enforce the same signer, ref, durability, and retry rules. |
| Wiredove server and Git browser | Point the gateway configured by `WIREDOVE_PREVIEW_SOURCE_REPO` and `WIREDOVE_SOURCE_GIT_UPSTREAM` at the verified replica. Remove preview-specific and retired app routing once ANProto App uses the canonical route. Preserve historical repository and commit links used by ANProto App and any clone aliases still needed by supported Git clients. | Exact-commit and historical-file URLs work before and after the routing change. |
| Deployment and operations | Replace GitHub as the Wiredove release source once production can pull and verify the canonical Anproto commit. Retire the superseded local mirror and any obsolete service flags, profiles, runbook steps, and agent instructions after checking live callers. | A release can be prepared from the verified public Git ref and the prior release remains available for rollback. |

Before deleting code, inventory callers in Wiredove, ANBot, APDS, AndFS, and the local publishing tools. Also check production unit files and proxy configuration. Record each entry point, its replacement or compatibility requirement, and the verification that permits removal. Shared social, media, and APDS replication paths stay available for their existing consumers.

## Acceptance checks

- Push two successive commits through the normal entry point using disposable identities and repositories. The same repository hash serves both writes, and ordinary Git clone and fetch see the matching commit on an independently configured replica.
- Rebuild the replica with its Git cache deleted and the original source checkout unavailable. Use only signed records and the AndFS manifests and chunks. Verify the exact commit and a historical file in the Git browser through ANProto App.
- Simulate a missing or corrupt chunk, a wrong publisher, a non-fast-forward, concurrent advances, and an interruption before selection. Confirm the previously verified ref remains cloneable and a valid retry converges.
- Simulate the local mirror advancing while the public replica lags. Confirm local publication completes, then sync the replica and verify its ref without creating a second signed update or feed post.
- Run ANBot's self-host, push, sync, and backend HTTP checks alongside the publishing-hook integration checks. Verify the canonical production ref and browser URL at cutover before retiring the old paths.
