# WebMK75

Browser-only (WebHID) replacement for the LINGBAO MK75 vendor driver. Vanilla TypeScript, Vite, no runtime dependencies.

## Now
Stage 8 · v0.6 beta, public on GitHub, live at <https://webmk75.pages.dev>. Cloudflare Pages builds every push to `main`, so a push is a release. All features for launch are built. Read, Apply, cancel and restore passed on the owner's keyboard over USB-C, 2.4 GHz and Bluetooth (2026-12-25). Automatic Apply is proven in simulation only. Next: the battery check below 100%.

## Read only what you need
| Doc | For |
|---|---|
| [status](docs/status.md) | What is proven, untested or broken, and dated history |
| [roadmap](docs/roadmap.md) | Stages, launch scope, extras after launch |
| [patch-backlog](docs/patch-backlog.md) | Measured fixes not built yet, with numbers and risks |
| [overview](docs/overview.md) | Purpose, terms, decisions, feature inventory |
| [testing](docs/testing.md) | Setup, hardware checklist, sweep and comparison tools, troubleshooting |
| [safety](docs/safety.md) | Write rules, blocked commands, recovery, audit findings. Read before touching writes |
| [protocol](docs/protocol.md) | Frames, commands, block layouts, key actions, battery, sources. Indexes the raw driver analysis in `docs/re/` (local, never publish) |

## Code
- `src/protocol/`: codecs and the command allowlist. No I/O
- `src/hardware/`: transports, write engine (backup, write, read back, roll back), backups, profile ↔ block mapping
- `src/workbench.ts`: connect, battery, apply, restore. `src/diagnostics.ts`: read-only inspector
- `src/ui/`: editor. `test/virtual-keyboard.mjs`: simulated keyboard with fault injection

## Rules
- Never send factory reset (radio `06`, USB `11`), radio `0A`, DFU or any command outside `transport-policy.ts`.
- Writes start locked. Every write goes through `write-engine.ts`. Check the model tag first.
- Keep bytes the editor does not manage. Protected keys stay protected.
- Build DOM with `el()`. No `innerHTML`, no `eval`.
- After code changes run `npm test` and `npm run build`.
- After each milestone update status with evidence, then sync **Now** and the roadmap. Link new docs above.
- Separate hardware observations [HW], static findings and simulation. Record untested hardware paths.
- Update or merge docs. Do not delete one without the owner's OK.
- Never commit vendor files, decompiled code, personal profiles, backups or raw captures.
- Commit and push only when the owner asks, as `MeHashOnHold`.
