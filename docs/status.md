# Status

v0.6 beta, published on 2026-12-25 on GitHub and at <https://webmk75.pages.dev>. Update this after each milestone, with evidence. The [hardware checklist](testing.md#hardware-checklist) passed on the owner's keyboard over USB-C, 2.4 GHz and Bluetooth on 2026-12-25, apart from the gaps below. Next: the battery check below 100%.

## Proven on the real keyboard

Tested revisions: 2.4 GHz 3001, Bluetooth 6701, USB-C 2008.

| Check | USB-C | 2.4 GHz | Bluetooth |
|---|---|---|---|
| Full read, no warnings | 2026-12-24 | 2026-12-24 | 2026-12-24 |
| Write, read back, restore lighting byte `5A` | 2026-12-24 | 2026-12-24 | 2026-12-24 |
| Battery query | `64 10` | `64 01` | `64 10` |
| Code after the 2026-12-24 rewrite | read, backup, trial, Apply, cancel, restore 2026-12-25 | read, Apply, cancel, restore 2026-12-25 | read, Apply, cancel, restore 2026-12-25 |
| Apply: lighting, palette, per-key RGB, keymap, macros | all of them, 2026-12-25 | all of them, 2026-12-25. Palette and macros only as a restore of the same data | same as 2.4 GHz, 2026-12-25 |
| Settings survive a power cycle | lighting, keymaps, per-key RGB, 2026-12-25 | untested | untested |
| Sleep at 3 min | untested | 187.5 s, 2026-12-25 | untested |
| Battery below 100%, live updates in the page | untested | untested | untested |

## Known gaps

- Release leftovers are listed under [Before launch](roadmap.md#before-launch).
- The 2026-12-25 USB-C read lists 10 notes about unknown actions, all in slots the editor has no key for (base 23, 29, 41, 47, 70, 75, 76, 85, 86, FN1 75). They are kept as they are. Decide before launch whether to hide them.
- Automatic Apply is tested on the simulated keyboard only.
- Not tried: remapping the wheel, pressing a macro key or changing the palette over 2.4 GHz and Bluetooth, unplugging the receiver or losing Bluetooth during a write.
- A hidden or covered window makes Bluetooth very slow (Apply over 1.5 min, one failed read), because browsers slow the timers of hidden pages. Waits now also run in a worker (`src/timer.ts`), which keeps its pace in simulation. Not yet tried on the keyboard, so the app still asks to keep the window in view.
- A restore cannot empty macro memory. If the backup had no macros, macros written later stay stored with no key using them.
- In "Until any key is pressed" the page did not receive the Shift press that should have stopped the macro. Either the keyboard swallows it or something else stopped it.

## History

**2026-12-25 · Website.** Live on Cloudflare Pages. All 4 files are byte-identical to the local build, and the page loads in headless Edge with no errors and WebHID allowed. Connecting a keyboard on that address has not been reported yet.

**2026-12-25 · Owner feedback after the comparison.** The Side LED switch is back above the board, the knob choices are written in full, and the preview is titled LINGBAO MK75 Live Preview, without the state badge. New setting: edits can apply by themselves. 182 of 182 tests passed. The board keeps its size at 13 window widths from 480 to 1920 px. Simulation only.

**2026-12-25 · v0.6 cleanup.** Removed the Win lock switch, which did nothing on the keyboard, and the preview wording. Old profile files still import. Asset paths are relative, so the build runs from any folder. On wide windows the main area had no definite row height, so the board was laid out twice at different sizes on most edits. With a definite row, one effect or key change takes 2 to 6 ms at seven window sizes from 1024×768 to 1920×1000, before 3 to 69 ms (headless Edge, same layout sizes). Dialogs fade in. Not run on the keyboard since, the hardware code did not change.

**2026-12-25 · Bluetooth writes.** [HW] Full read 13 s and identical to the USB-C backup apart from lighting byte `0E`. Apply of lighting, base keymap and per-key colors 15 s, only the expected bytes changed. PgDn typed `A` and FN + PgDn typed `C`. A cancel mid-write and a full restore (23 s) both ended with identical bytes. Byte `0E` names the connection: `00` USB-C, `01` 2.4 GHz, `02` Bluetooth.

**2026-12-25 · Sleep timing.** [HW] Set to 3 min over 2.4 GHz, the keyboard sent its offline message 187.5 s after the last key, and the owner saw the lights go off at the same moment.

**2026-12-25 · 2.4 GHz writes.** [HW] Two faults found and fixed. After a write the keyboard leaves old bytes in the unused end of a reply's last chunk. The app demanded zeros there, so it could not verify the write, roll back or even connect ("Nonzero frame padding"). And the link loses single chunks now and then, which cost a 5 s timeout and sometimes a whole block. The query is now repeated every 1.5 s and the replies merged. After that, 6 of 6 full reads passed, about 8 s each. One Apply of lighting, base keymap and per-key colors took 3.2 s and changed only the expected bytes. PgDn typed `A` and FN + PgDn typed `C`. A cancel mid-write and a full restore (14 s) both ended with identical bytes.

**2026-12-25 · Interrupted writes.** [HW] Pulling the cable during a write exposed a hang: Brave never settles a feature report cut off by an unplug, so the app stayed on "Writing FN1 keymap" for over a minute. A reload during a write also left half-saved settings with no warning. Now a disconnect ends the write at once, a USB report that takes 5 s counts as failed, and the backup to return to is remembered per connection until the write is finished. The next Connect then offers the restore. After the fix, on the owner's keyboard with each write report delayed by 0.9 s: a reload mid-write was brought up on the next Connect and restored, a pull mid-write asked for a restore within 3 s, and Restore Backup gave identical bytes. Lighting, both keymaps and per-key colors survived a power off. The remembered backup is not offered when connecting over a different connection.

**2026-12-25 · Automated USB-C run.** [HW] A script pressed the app's own buttons in Brave against the owner's keyboard, reloaded the page and read everything again after each Apply. Debounce changed only `03` (`02` to `03`), sleep 5 to 3 min only `18` (`0A` to `06`). PgDn to `A`, Back and Forward changed only that key's bytes, and the owner's presses arrived as `A`, button 3 and button 4 with clean releases. A macro (A, B, 120 ms steps) played exactly 3 times, repeated while held, and repeated until stopped, at 116 to 122 ms per step with no stuck key. That proves the key-up flag. A cancel after lighting had been written restored it, and a fresh read was identical. Restoring the first backup gave identical bytes, apart from the test macro left in memory.

**2026-12-25 · UI improvements.** The owner approved all 11 findings of a UI review. One Review button with change counts on the tabs. Writing is allowed in the review window and locks again on disconnect. Results and failures show in that window. Keycaps show their current function, with a list of changed keys. Grouped actions, colors in use, opt-in paint by typing, one undo step per stroke or drag, arrow keys on the board, a warning about macros on export. The lag came from two places: the side lights redrew the whole board, and a container unit in the stage height restyled every key on each edit. Headless Edge, before and after at 1440×900: GPU process load 56–59% to 9% of a core, one edit about 38–58 ms to 2–10 ms. Windows about 720 px high still take longer. 179 of 179 tests passed. Checked on a simulated keyboard, not yet by the owner.

**2026-12-25 · First USB-C session.** Connect read all blocks and exported a backup. The reversible trial was refused before anything was sent, because the keyboard was in Self-define stored as mode 21 (`09` = 1, `0A` = `15`), which the app wrongly treated as unsafe. The trailer was intact. Mode 21 is now accepted with the Self-define flag. After the fix the owner repeated the trial on the keyboard and reported that it passed. A Self-define brightness Apply (`75`) then worked and survived a power off, as reported by the owner. Rainbow Wave, speed 1 and 4, side light Solid and Off, and the return to Self-define then all passed as separate Applies. So did the palette: red, green, blue and `#FEEED7` on Always On, then Colorful and back to Self-define. Then per-key RGB: G and PgDn painted, erased and restored one Apply at a time.

**2026-12-24 · Battery.** A read-only probe over 2.4 GHz returned `64 01`: the first reading on battery. It also caught two messages the keyboard sends on its own, online (`02 01`) and battery (`05 64 01`). The app now refreshes the level while in use instead of once per sync, and shows no number until it has read one. The probe was a separate script. The page itself has not been tested on hardware.

**2026-12-24 · Audit and rewrite.** Source cut from 518 to about 330 KB with no feature removed. Fixed: sleep times were off by one step or more above 2 min, mouse Back and Forward were swapped, USB-C pages could be sent too fast. Simulation only.

**2026-12-24 · Connect, Apply and recovery UI.** One Connect button for all connections, Apply with backup, read-back and rollback, banners for interrupted work. Side light found at `12` by watching `Fn+RShift`.

**2026-12-24 · First writes.** The one-byte reversible trial passed on all connections. Bluetooth reads needed repeated queries with shifting gaps, because its transmit queue drops chunks.

**2026-12-24 · Full reads.** Every block read on USB-C and 2.4 GHz. Matrix and palette replies turned out shorter over radio. An 11-preset sweep confirmed the brightness, speed and color bytes.

**2026-12-23 · Lighting layout.** A 21-preset sweep over 2.4 GHz proved brightness at `38 + 2×mode`, Self-define brightness at `75` and the Off flag at `38`.

**2026-12-22 · Editor and codecs.** v0.5 editor, offline codecs for all connections, continuous mapper. Vendor driver analyzed with two decompilers and cross-checked.

**2026-12-21 to 22 · Reading works.** Identity and lighting read in the browser over 2.4 GHz. Three scans with six matching reads, wake from sleep and recovery after unplugging the receiver.
