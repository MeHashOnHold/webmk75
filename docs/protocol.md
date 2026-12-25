# MK75 protocol

Offsets are zero-based and hex unless marked. **[HW]** was observed on a real MK75. Everything else comes from static analysis of the vendor driver and is a hypothesis until tested. Default key tables and effect names live in [constants.ts](../src/protocol/constants.ts).

## Transports

| | 2.4 GHz | Bluetooth | USB-C |
|---|---|---|---|
| VID:PID, tested revision [HW] | `3554:FA09`, 3001 | `3554:FA07`, 6701 | `258A:010C`, 2008 |
| Usage page / usage [HW] | `FF02/0002` | `FF02/0002` | `FF00/0001` |
| Report [HW] | in/out `13`, 20 B with ID | same | feature `06`, 520 B with ID |
| Data per report | 14 B | 14 B | 512 B |

- **Radio frame:** `13 cmd count index (selector<<4 | length) data[14] sum8(bytes 0..18)`. A query is one empty frame with count 1.
- **USB frame:** `06 cmd selector 00 pages page lengthLo lengthHi data[512]`. No checksum. Read = send feature, wait 20 ms, receive feature.
- WebHID passes the report ID separately, so buffers there are one byte shorter.
- **Identity gate:** the reply must start with `03 00 00 00 00 C6`. Over radio it is 10 B long [HW].

## Commands

The same number means different things per transport (radio `05` reads identity, USB `05` writes macros). Always match transport, command and direction together.

| Block | Bytes | Radio read / write | USB read / write | Selector |
|---|---|---|---|---|
| Online | 1 | `07` / none, 2.4 GHz only | none | 0 |
| Identity | 6 | `05` / none | `82` / none | 0, USB 1 |
| Lighting | 128 | `44` / `04` | `84` / `04` | 0 |
| Key matrix | 512 | `41` / `01` | `83` / `03` | layer (0 Base, 1 FN1) |
| Palette | 512 | `49` / `09` | `8A` / `0A` | 0 |
| Per-key LEDs | 378 | `42` / `02` | `86` / `06` | 0 |
| Macros | ≤4096 | `43` / `03` | `85` / `05` | 0, radio write: 512 B page |
| Power | 2 | `4A` / none | `87` / none | 0, USB 2 |

**Never send:** factory reset (radio `06`, USB `11`), radio `0A` (profile write, its ACK looks like a status message), and anything not in this table. No firmware-version or DFU command is known.

## Radio behavior

- **Write ACK:** same command and index, bit 7 of byte 2 clear. Set means rejected. Space chunks 15 ms apart, 30 ms on Bluetooth. Pause 50 ms between layers and 100 ms after each macro page.
- **Leftover bytes [HW]:** the unused end of a reply's last chunk holds data from an earlier transfer (seen: `5A A5 78 78 .. DC` after a lighting read). Trust the size nibble and the checksum, not zeros.
- **Lighting `0E` [HW]:** `00` on USB-C, `01` on 2.4 GHz, `02` on Bluetooth. The keyboard sets it itself. Kept as read.
- **Unsolicited `0A`** frames arrive at any time [HW]: `13 0A 01 00 04 type value ...`. Type `02` = online (1) or offline (0), type `05` = battery. Skip them, never treat them as a reply.
- **Short replies [HW]:** matrix stops at 504 B and palette at 490 B. The missing tail is zeros plus the trailer.
- **Macro reads** stop at 1778 B (127 chunks). Larger images need USB-C.
- **Bluetooth drops chunks [HW]** when its transmit queue overflows. Resend the query with a gap that grows 1–2 ms each time and merge the bursts. `07` gets no answer there.
- **2.4 GHz loses single chunks [HW]** now and then (seen: 26 of 27, 36 of 37). Resend the query every 1.5 s and merge.
- **USB replies can be short [HW]:** 8 header bytes plus the data.

## Battery

Two bytes, percent then flags. The same pair follows type `05` in an unsolicited frame.

| Reading | Connection | Meaning |
|---|---|---|
| `64 10` [HW] | USB-C, Bluetooth | 100%, charging |
| `64 01` [HW] | 2.4 GHz, 2026-12-24 | 100%, on battery |

- The app treats flag `10` as charging. The vendor driver uses "high nibble set and low nibble zero", which agrees for every value seen.
- The vendor app reads the level but hides it (`ShowPower=0` in `KB.ini`).
- **Unknown:** whether the percentage is accurate or moves in coarse steps. No reading below 100% has been seen.
- **Unknown:** whether queries reset the sleep timer. The app therefore reads every 30 s only while its page is visible and used within the last minute, or while charging.
- Over Bluetooth, Windows also exposes the standard Battery Service (`180F`). WebHID cannot read it, but it is useful for comparison.

## Lighting block (128 B, trailer `5A A5` at `7E`)

| Offset | Meaning |
|---|---|
| `03` | Debounce stage 0..4 |
| `09` | 1 = Self-define (per-key colors). `0A` is then `12` when chosen with `Fn+\`, or `15` (21) as the vendor driver writes it. Both seen [HW] |
| `0A` | Active mode [HW] |
| `0B` | Always `20` [HW] |
| `12` | Side light: 0 Off, 1 Wave, 2 Cycle, 3 Solid, 4 Pulse [HW] |
| `16` | Tap time, ms |
| `18` | Sleep in units of 30 s, 0 = never. The vendor offers 1, 2, 3, 4, 6, 8, 10, 20, 30, 40. Only 4 (2 min) seen [HW] |
| `38` | `80` while off, else 0. Seen as `FF` (with `39` = `FF`) in a block that matches the vendor driver's defaults [HW] |
| `38 + 2×mode` | Brightness 0..4 [HW] |
| `39 + 2×mode` | `speed<<4 \| color`. Speed 4 is fastest. Color 0..6 = palette swatch, 7 = multicolor [HW] |
| `75` | Self-define brightness 0..4 [HW] |

Preserve every other byte. The `Fn+\` cycle visits modes 01–05, 07–0D, 0F–11, Self-define, Off [HW]. The firmware skips 06, 0E and 12. Modes 03, 0F, 10 and 11 have no color choice. Mode 21 (`15`) is valid only with `09` = 1. Its trailer overrun belongs to another model's layout and does not happen here [HW].

## Other blocks

- **Palette:** 20 rows of 7 RGB triples, row = mode. Trailer `5A A5 00 00 00 00` at `1FA` [HW].
- **Per-key LEDs:** 126 red, 126 green, 126 blue. Index = matrix slot. No trailer.
- **Matrix:** 128 slots × 4 B, slot = column × 6 + row. Trailer `00 00 5A A5` at `1FC` [HW].
- **Macros:** directory of `u16le offset, u16le length` per macro (max 100, first offset = 4 × count), then bodies: `u8 nameBytes, UTF-16LE name (≤30 units), events`. Event = `flags | delay bits 16–19, delay u16be, HID usage`. Flag `80` = release, `10` = modifier. Delay is in ms and follows its event.

## Key actions (4 B)

| Bytes | Action |
|---|---|
| `00 mods key2 key1` | Keys. All zero = disabled. A lone modifier only sets `mods` |
| `01 button count interval` | Mouse: 1 left, 2 right, 3 middle, 4 back, 5 forward, 8/9 scroll up/down with count 0 |
| `02 00 usageHi usageLo` | Consumer (media) usage |
| `03 loop count index` | Macro. Loop 1 = count times, 2 = until any key, 4 = until release |
| `07 00 00 op` | 01 Win lock, 04 factory reset, 05–07 Bluetooth 1–3, 08 2.4 GHz, 0A game mode, 0E Windows, 0F Mac, 11 battery, 13 backlight, 14 wheel, 16 Android |
| `08 what direction zone` | what: 0 effect, 2 color, 3 brightness, 4 speed. Direction: 0 cycle, 1 up, 2 down. Zone: 0 keys, 1 side |
| `0D layer−1 00 00` | FN layer |

**Protected:** Base Fn (slot 59), FN1 Esc (0), FN1 `` ` `` 1 2 3 (1, 7, 13, 19). Losing them could lock the user out of reset or the radio modes. Wheel rotation has no slot.

## Evidence and sources

**Marking a claim [HW]** needs a real keyboard: record the date, connection, action and the values before, after and on return. A static finding needs the build hash and address. Keep conflicting results.

**Method:** match the HID descriptors to the driver's own check (`40C810`), trace strings such as `CDev3632::GetLED` to the code that fills the buffers, compare two decompilers (Ghidra and zword) and let the machine code decide. Then read from the keyboard with the vendor app closed, change one setting, compare, and write last.

Vendor driver `OemDrv.exe`, SHA-256 `ECC97D0C6A329FABB09AE9014A197BF985C24E53A9CE3B0E9DB5E5C37ACCBA25`, base `400000`, plus its `Dev\kb\MK75\KB.ini`. Entry points to re-check a claim: radio write `493930`, radio read `493CC0`, USB transfer `498F70`, settings apply `49BAE0`, lighting builder `49B6B0`, action encoder `49A4D0`, matrix builder `49AF80`, macro encoder `49ABB0`, INI parser `4115E0`, sleep table `4119EA`. Do not commit vendor files or decompiled code.

### Raw analysis in `docs/re/`

Local only, never published. This page wins where they disagree.

| File | Contents |
|---|---|
| `decompile-crossmatch.md` | Start here. Where the decompilers disagreed, and the verdicts |
| `lighting-and-settings.md` | Lighting block, modes, INI options, streaming command |
| `keymap-and-actions.md` | Matrix, default keys, action encoding |
| `macros-and-transports.md` | Macro image, ACK handling, unsolicited messages, USB framing |
| `pass2-verification.md` | Second check, with errata for the three files above |
| `decompile-rea.md`, `decompile-zword.md` | Full report of each decompiler |

Known errors in them: the palette trailer is at `1FA`, not `1FE` [HW]. Brightness is at `38 + 2×mode`, not `53 + 2×code` [HW]. Macro loop 2 means until any key and 4 until release, not the reverse. The battery query and messages are now confirmed [HW].
