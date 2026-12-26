# Testing

## Setup and automated checks

Node 24 or newer. `npm ci` once, then `npm run dev` (<http://127.0.0.1:5173>). `npm test` runs everything against a simulated keyboard, `npm run build` type-checks and bundles. Neither proves anything about real hardware. Results from the real keyboard go in [status](status.md).

## Before each hardware session

1. Quit the LINGBAO app and close other tabs that use the keyboard.
2. Run `npm run build` and `npm run preview`, then open <http://127.0.0.1:4173> in desktop Chrome or Edge.
3. Start with USB-C. Repeat on 2.4 GHz, then Bluetooth.

## Hardware checklist

Stop at the first failure and note the transport, the step and the exact message.

1. **Read.** Click **Connect**. Expect no warnings, and lighting and keymap that match the keyboard.
2. **Save the backup.** Open **Settings → Backups and diagnostics** and click **Export** on the new backup.
3. **Trial.** On the same page turn on **Allow writing to the keyboard**, change brightness by one step, then **Run reversible trial**. The light changes and returns.
4. **Apply, one kind of change at a time.** Click **Apply**, turn on the **Writing is locked** switch in that window, then **Apply** there. Writing locks again after every disconnect. After each Apply, check the keyboard, reconnect, and confirm the value was kept:
   1. brightness, speed, effect, side light
   2. effect color (palette)
   3. one per-key color in Self-define
   4. debounce, and sleep at 3 min (measured: 187.5 s after the last key)
   5. a spare key such as PgDn to `A`, then to mouse Back and Forward
   6. a two-key macro on PgDn, in each repeat mode. This also proves which event flag means release
5. **Failure.** Cancel an Apply halfway. Expect the old settings back and the draft kept.
6. **Unplug during an Apply.** Expect a restore prompt. Reconnect and restore.
7. **Power.** Turn the keyboard off and on. Everything applied must still be there.
8. **Restore** the backup from step 2.

### Battery

1. On 2.4 GHz, unplugged, note the level. Compare it with `Fn+B` on the keyboard.
2. Plug in USB-C power. Within 30 s the level should show the charging bolt. Unplug, and it should go away.
3. Repeat after a few hours of use. The level should drop. Record each reading, the connection and the time.
4. **Sleep:** with the page open and visible, leave keyboard and mouse alone for 5 minutes. With sleep at 2 min the keyboard should be asleep by then.

**If the keyboard misbehaves:** restore the backup. Last resort: hold `Fn+Esc` for 3 s, which erases all onboard settings.

## Read-only lighting tools

Both are under **Settings → Backups and diagnostics**, after a scan with **Connect**. You press the shortcuts, the app only reads.

- **Continuous mapper:** pick a chain (brightness, full sweep, effect cycle or free watch), click **Start mapping** and press each shortcut it asks for. **Skip step** when a preset lacks the control. It stops when the effects wrap around. **Copy report** keeps the result, even after a disconnect.
- **Single comparison:** **Capture baseline**, change one setting by one step, **Read change**, undo it on the keyboard, **Check return**. A return matches only if all 128 bytes do. It does not show that a setting survives a power cycle.

### Onboard shortcuts

`Fn+↑/↓` brightness, `Fn+←/→` speed, `Fn+Tab` color, `Fn+\` effect, `Fn+RShift` side light. [Vendor manual](https://officialapi.lingbaoes.com/static/pdf/2026-0415-174520-1962.pdf).

## Troubleshooting

- **No device in the picker:** use desktop Chrome or Edge on `localhost` or HTTPS, not an embedded preview.
- **Offline or timeout:** tap Shift to wake the keyboard, check the mode switch and close the LINGBAO app.
- **Very slow or failing over Bluetooth:** keep the window in view. Browsers slow hidden pages, and the worker that keeps the pace is only proven in simulation.
- **Macros too large to read over radio:** connect over USB-C.
