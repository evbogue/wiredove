# ANProto App

## Project direction

- Repository `evbogue/wiredove`, default branch `master`.
- ANProto App is the source of truth for the shared application. Its frontend lives in [anproto-app/](anproto-app/) and its standalone server starts with `node serve-app-node.js`.
- The rollout names are **Anproto** on anproto.com and **Wiredove** on wiredove.net. The intended later rollout is evbogue.com under its own identity. shadcn.anproto.com is the existing staging host.
- [legacy-wiredove/](legacy-wiredove/) contains the old Wiredove website, embeds, runtime, and tests. It also houses backend, protocol, media, and UI modules used by ANProto App. Put new app UI work in `anproto-app/`. Changes to shared code need checks in both apps. Read the [legacy instructions](legacy-wiredove/AGENTS.md) for compatibility requirements and release history.
- Keep signatures and signed historical content intact. Preserve historical APDS images and anblob playback alongside AndFS. Use isolated test identities and local fixtures. Test workflows that publish only against disposable backends.

## Development and releases

See the [app guide](anproto-app/README.md), [runtime runbook](docs/RUNTIME_OPERATIONS.md), and [agent publishing guide](docs/AGENT_PUBLISHING.md). The publishing guide describes workflows for separately authorized posts. Keep keys, backups, configuration, and runtime data out of commits.

The workspace Git synchronization instructions apply. Also sync `master` to both ANBot publications. The local ANBot remote uses the existing publication in `~/.anbot-wiredove-git` on 127.0.0.1:8793. If stopped, run:

```sh
node ../anbot/anbot.mjs serve --data ~/.anbot-wiredove-git --host 127.0.0.1 --port 8793 --enable-push
```

Fetch and reconcile first. Push with `node ../anbot/anbot.mjs push --branch master --data ~/.anbot --url "$(git remote get-url anbot)"` and verify the branch using a fresh `git ls-remote`.

Ev's standing release authorization covers deployment of tested, completed changes to shadcn.anproto.com unless Ev requests a hold. Follow the [ANBot source and release procedure](docs/RUNTIME_OPERATIONS.md#production-anbot-source-for-anproto-app) to sync source, build from the verified publication, preserve a rollback release, and verify the running service. Each target-domain cutover is a separate release.
