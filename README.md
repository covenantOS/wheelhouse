<h1 align="center">Wheelhouse by Keystone</h1>

<p align="center">An agent-native desktop browser shell built on open-source <a href="https://github.com/pingdotgg/t3code">T3 Code</a> (MIT).</p>

<p align="center">
  <a href="https://keystonecloud.ai"><strong>keystonecloud.ai</strong></a> ·
  <a href="./LICENSE">Apache 2.0 License</a> ·
  <a href="./NOTICE">Notices</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

Wheelhouse by Keystone pairs an Electron desktop browser workspace with T3 Code's orchestration server, provider adapters, and local agent controls.

It is built on open-source **T3 Code** (MIT, see [NOTICE](./NOTICE)) and preserves T3 Code's local-first architecture for driving Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, and [ACP](./docs/user/providers-acp.md) agents.

## Development

```bash
vp i
vp run dev
```

Production build flags:

- `WHEELHOUSE_SOURCEMAPS=1` re-enables sourcemaps for web, server, and desktop bundles (disabled by default in production builds).
- `WHEELHOUSE_FULL_ASSETS=1` keeps optional heavyweight document/3D preview assets in the web build.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/development.md#first-checkout). The [architecture overview](./docs/internals/overview.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

[Apache 2.0](./LICENSE). Built on open-source T3 Code (MIT, preserved in [NOTICE](./NOTICE)). See [TRADEMARK.md](./TRADEMARK.md) for brand and trademark terms.
