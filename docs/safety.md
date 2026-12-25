# Write safety and recovery

Merged from the write runbook and the 2026-12-22 security audit.

## Rules

1. One keyboard, one connection, one tab, vendor app closed. A browser lock covers other tabs, not the vendor app.
2. A command number means nothing alone. Bind it to connection, descriptor, direction, selector and length ([transport-policy.ts](../src/protocol/transport-policy.ts)).
3. Model tag before anything else.
4. Read fresh, patch only managed bytes, refuse any other difference.
5. Back up before writing, read back after, restore on any mismatch.
6. Writes start locked, and lock again when the keyboard disconnects or changes. Only the user unlocks them. After an interrupted write they stay unlocked so the backup can be restored. A reload locks them, and the next Connect over the same connection offers the restore.
7. Automatic Apply is off by default and works only while writing is allowed. It waits 1.5 s after the last edit, uses the same write engine, and pauses after a failure or a cancel until the user clicks Apply. Its backups keep the one from before the first automatic Apply and the latest, so older ones are not pushed out.

## Never send

| Command | Why |
|---|---|
| Radio `06`, USB `11` | Factory reset, no confirmation |
| Radio `0A` | Profile write. Its ACK looks like a status message |
| DFU or firmware | Out of scope, no known command |
| Radio `88`, USB `08` (streaming) | Unknown if temporary. Blocked until proven |

Mode 21 without the Self-define flag is refused. An empty macro image has unknown erase behavior, so it is never written.

## When a write is interrupted

The result is unknown until read back:

- **Same as the backup:** nothing landed. Retry if wanted.
- **Same as the edit:** it landed. Done.
- **Anything else:** partial. Restore the backup.

The app rolls back by itself while connected. After an unplug it shows **The keyboard needs a restore**. Reconnect and choose **Restore Backup**, or import the saved backup file. Last resort: hold `Fn+Esc` for 3 s, which erases all onboard settings.

## Audit findings

| Finding | Now |
|---|---|
| Command numbers collide between connections | Allowlist per connection |
| A valid keymap can remove Fn, reset or connection keys | Protected in editor, import and encoder |
| Mode 21 and palette overrun | Rejected. Mode 21 is allowed with the Self-define flag, as the keyboard stores it |
| Macro image can overflow | Size checked before encoding |
| A failed USB read can return stale data | Header, page and length checked, failure ends the read |
| Unsolicited `0A` mistaken for an ACK | Always skipped |
| HTML injection in early mockups | Mockups gone. DOM built without strings, enforced by a test |
| Imported files and stored records are untrusted | Validated before use |
| Tabs interleaving | Exclusive lock around each operation |
| Timeouts leave I/O pending | Partly. Late replies are skipped or refused, open and close have no deadline |
| Streaming can flood the receiver | Not built. Needs a rate limit |

Open on hardware: losing the 2.4 GHz or Bluetooth link during a write. Unplugging USB-C during a write is proven, see [status](status.md).
