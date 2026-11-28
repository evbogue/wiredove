# ANProto App

ANProto App is the source of truth for the shared ANProto experience. It brings Social and Workspace together in one application. It will ship as **Anproto** on anproto.com and **Wiredove** on wiredove.net. The same app is intended to power evbogue.com in a later rollout.

**ANapp** for short, especially when it needs a nap.

## Start here

- [ANProto App development and features](anproto-app/README.md) covers setup, Social, Workspace, and configuration.
- [Runtime and releases](docs/RUNTIME_OPERATIONS.md#anproto-app-runtime) covers the standalone app server and the existing rollout environment at shadcn.anproto.com.
- [Legacy Wiredove](legacy-wiredove/README.md) is the original Wiredove website and embed application. Its folder also houses shared modules that ANProto App currently imports.

Current development starts in `anproto-app/`. The production cutovers for anproto.com, wiredove.net, and evbogue.com are separate rollout steps.
