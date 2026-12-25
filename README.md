# WebMK75

Configure the LINGBAO MK75 keyboard from your browser. No install, no account, no server: everything stays on your computer.

- Works over USB-C, the 2.4 GHz receiver and Bluetooth
- Lighting effects, side light, per-key colors, key remapping on two layers, macros, debounce and sleep
- Live battery level, which the vendor app does not show
- Profiles, undo, restore points, JSON import and export
- Apply with one click, or let edits apply by themselves
- Read-only until you allow writing, and again after every disconnect. Each Apply makes a backup, reads every change back and restores the old settings if anything fails

> **Status:** v0.6 beta. Reading, applying, cancelling and restoring settings work on a real MK75 over all three connections, tested on one keyboard. Export a backup before your first change. The battery level has only been seen at 100% so far. See [status](docs/status.md) and [roadmap](docs/roadmap.md).

## Run it

You need Node 24 or newer, and desktop Chrome or Edge. Quit the LINGBAO app first.

```sh
npm ci
npm run dev
```

Open <http://127.0.0.1:5173> and click **Connect**.

## Develop

`npm test` runs the tests and `npm run build` type-checks and bundles. The keyboard's wire format is in [docs/protocol.md](docs/protocol.md).

## License

[GPL-3.0](LICENSE). Not affiliated with LINGBAO. Use at your own risk.
