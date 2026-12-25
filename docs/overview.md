# Overview

WebMK75 replaces the proprietary Windows app for the owner's LINGBAO MK75 with a web page. It covers lighting, remapping, macros, profiles and hidden settings that prove safe, over the 2.4 GHz receiver, USB-C and Bluetooth.

## Terms

| Term | Meaning | Not |
|---|---|---|
| Receiver | USB dongle for 2.4 GHz | Bluetooth adapter |
| Model tag | Six bytes that identify an MK75 | Serial number |
| Frame | One HID report including its ID | Profile |
| Block | A complete table built from frames | Packet |
| Draft | Edits not yet written | Keyboard state |
| Backup | Verified blocks read from the keyboard | Restore point |
| Restore point | A saved copy of the draft | Factory reset |

## Decisions

| Decision | Why | Accepted cost |
|---|---|---|
| WebHID only, no helper program | Nothing to install, secure or update | Desktop Chrome and Edge only |
| Stage edits, verify on Apply | A saved write outlives a closed tab | No live preview on the keyboard until a temporary command is proven |
| Profiles stay in the browser, with limited history, export and delete | Survives a crash, no server | Others using the same browser profile can see saved macros |
| Firmware flashing is out of scope | Can destroy the keyboard | Use the vendor tool |
| Show working controls only | No promises the hardware cannot keep | Unproven features live in the inventory below |

## Feature inventory

| Area | State | Notes |
|---|---|---|
| Layout | Built | 81 keys and a wheel. K75, K87 and K98 share the USB IDs, only the model tag differs |
| Base and FN1 layers | Works on hardware, wheel not tried | FN2 and Tap exist in the protocol, the MK75 does not use them |
| Lighting presets, side light, palette | Works on hardware | The vendor app has no side light control |
| Per-key color | Works on hardware | Self-define mode |
| Macros | Works on hardware | 100 macros, 4096 bytes. Repeat count, until any key, until release |
| Debounce, sleep | Works on hardware, sleep timed at 3 min | |
| Automatic Apply | Built, simulation only | Off by default. See [safety](safety.md) |
| Battery | Reads live | The vendor app hides it (`ShowPower=0`). See [protocol](protocol.md#battery) |
| Profiles, import and export | Built | The vendor's `.dct` files are not a raw keyboard image and are not supported |
| Dynamic and music effects | [After launch](roadmap.md#after-launch) | |
| Win lock from the app | No command known | `Fn+Win` works on the keyboard |

## Risks

- **Shared IDs and stale replies:** check the model tag in every session.
- **Partial writes:** never replay blindly. Read back, then restore. See [safety](safety.md).
- **Lock-out:** protected keys keep Fn, reset and the connection switches reachable.
- **Privacy:** macros can hold passwords. Never log or upload them. Exports include them, and the app does not warn about that yet.
