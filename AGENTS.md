# ANProto App

## Project direction

- Repository `evbogue/wiredove`, default branch `master`.
- ANProto App is the source of truth for the shared application. Its frontend lives in [anproto-app/](anproto-app/) and its standalone server starts with `node serve-app-node.js`.
- The rollout names are **Anproto** on anproto.com and **Wiredove** on wiredove.net. The intended later rollout is evbogue.com under its own identity. shadcn.anproto.com redirects to anproto.com.
- [legacy-wiredove/](legacy-wiredove/) contains the old Wiredove website, embeds, runtime, and tests. It also houses backend, protocol, media, and UI modules used by ANProto App. Put new app UI work in `anproto-app/`. Changes to shared code need checks in both apps. Read the [legacy instructions](legacy-wiredove/AGENTS.md) for compatibility requirements and release history.
- Keep signatures and signed historical content intact. Preserve historical APDS images and anblob playback alongside AndFS. Use isolated test identities and local fixtures. Test workflows that publish only against disposable backends.

## Development and releases

Remove completed work orders after preserving any needed operational guidance and updating references.

See the [app guide](anproto-app/README.md), [runtime runbook](docs/RUNTIME_OPERATIONS.md), and [agent publishing guide](docs/AGENT_PUBLISHING.md). The publishing guide describes workflows for separately authorized posts. Keep keys, backups, configuration, and runtime data out of commits.

Use the installed local `publish` Git remote on `master`. It verifies the
signed Git update on local ANBot and submits a signed announcement directly to
local APDS. Start the two loopback services using the runbook. The app reads
the announcement from APDS and can be stopped during a push. If the hook
reports `Publication pending`, run its printed retry command to deliver
the same signed post. Peers replicate the signed update and bundle after
reconnecting. Source synchronization to GitHub and git-ssb can run separately.
Both public sites serve the canonical repository from their APDS replicas. See [local Git publishing](docs/RUNTIME_OPERATIONS.md#local-anproto-git-publishing)
and [production deployment](docs/RUNTIME_OPERATIONS.md#anproto-app-production-deployment).
