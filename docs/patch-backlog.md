# Patch backlog

Known improvements that are not built yet. One PR per item. Delete an item when its PR merges.

Numbers come from the performance hunt of 2026-12-26: headless Edge on a 4-thread laptop, medians, trial fixes against the live build. "Simulated" means the virtual keyboard, not the real one.

## Needs a test on the keyboard

| Patch | Today → trial | Notes |
|---|---|---|
| Ask again sooner after a lost 2.4 GHz packet. Today the wait is a fixed 1.5 s (`radio-transport.ts`, `readRadioBlock`) | Full read 7.2 → 2.3 s (simulated, together with the next row) | Must not answer normal radio jitter with extra requests |
| Stop reading macro memory after the last macro. Wireless always reads all 127 chunks (`hardware/index.ts`) | Check of a 29-byte macro: 2.4 GHz 929 → 62 ms, Bluetooth 3.2 → 0.45 s (simulated) | Late chunks must not disturb the next command |
| Restore only the blocks that differ (`write-engine.ts`, `restoreBackupImage`) | One changed block: 2.4 GHz 15.6 → 2.4 s (simulated, together with the two rows above), USB-C 972 → 587 ms | Bluetooth gets slower if all six differ, about 23 → 34 s (estimate). Touches the write path, so read [safety](safety.md) first |

## Ready to build

| Patch | Today → trial | Notes |
|---|---|---|
| Let browsers keep `/assets/*` between visits (`public/_headers`, `immutable`) | Reload 278 → 218 ms, 420 → 282 ms on 4G | Add `public/404.html` in the same PR. A missing asset returns the home page with status 200 today, and a browser could keep that for a year |
| Save a paint stroke or color drag once, when it ends (`ui/profiles.ts`) | 30-key stroke, connected: 44 → 2.4 ms in total | Not visible today, the slowest step is 4 ms. An edit must never be lost on reload or during Automatic Apply |
| Copy the profile fewer times per edit (`ui/profiles.ts`, `ui/storage.ts`) | Color drag step on a full profile: 8.8 → 1.2 ms | Undo and redo must still get their own copy |
| Save one restore point instead of rewriting the list (`ui/profiles.ts`) | 18.5 → 6.5 ms, 50.6 → 15.3 ms on a full profile | |
| Move the side light off the CSS variable it changes 30 times a second (`ui/lighting-engine.ts`, `ui/keyboard.css`) | Renderer load 10 → 5% while animating (upper bound) | The trial broke the side lights |
| Backup checksum with a lookup table (`hardware/backup-vault.ts`) | 10.5 → 3 ms for 15 backups | Same result, nobody would notice |

## Looked at, no gain worth having
Startup and bundle splitting, database size, memory leaks (none found), battery polling, single clicks, the cost of each lighting effect, and Bluetooth Apply with the window in view, which is limited by the keyboard and the safety checks.
