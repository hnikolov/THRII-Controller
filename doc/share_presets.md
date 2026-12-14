# Sending presets and banks to other people

Presets and banks travel as the files the app already knows: `.thrl6p` for a preset (THR Remote's format) and the
`thrii-memory-set` JSON for a bank. No server is involved. Sending goes through the device's share menu (WhatsApp,
Signal, mail, Drive, …). On Android, the installed app can also receive files from that menu. This is option 1 of
[plan_share_friend.md](../plan_share_friend.md).

## Using it

### Sending
1. On the Presets screen, tap **EXPORT**, in the PRESETS or the BANKS tab.
2. The list becomes a choice: rows lose their tools, a tap checks or unchecks a row (✓), and a gold banner replaces
   the bottom bar.
   - PRESETS: what plays now is checked. That is its list entry when it is unchanged, or else a "What plays now" row
     on top.
   - BANKS: the open bank is checked. The banks stay closed while you choose.
3. In the banner:
   - **SEND** gives every checked file to the share menu in one go. It appears only where the browser can share
     files.
   - **SAVE** writes the files. One file goes through the save dialog. Several files become downloads, because a
     browser opens only one dialog per tap; Chrome asks once whether to allow several downloads.
   - **CANCEL**, a second tap on EXPORT, a tab switch or another screen ends the choice.

EXPORT followed by SAVE does what the old Export did: what plays now goes to a file and is kept in the list.

```
PRESETS  BANKS            + ADD  IMPORT  EXPORT    <- EXPORT underlined; + ADD and IMPORT wait
────────────────────────────────────────────────
▌What plays now: Lead 1          LEAD          ✓   <- only when what plays is not an unchanged entry
 Clean Megadeth                  DELUXE            <- tap: check / uncheck
▌Funk Chorus                     CLEAN         ✓
────────────────────────────────────────────────
█ CHOOSE PRESETS               SEND  SAVE  CANCEL █
█ 2 SELECTED                                      █
```

### Receiving
- **Android, installed app:** in the chat or mail app, open the file's share menu and choose **THR-II**. The app opens
  on the Presets page and adds the files as a multi-file Import does:
  - presets are listed;
  - banks are created, together with their presets, and the BANKS tab is shown;
  - files already in the list are skipped;
  - files the app cannot load are named in the message.

  Nothing is loaded and nothing is sent to the amp.
- **Anywhere else** (desktop, iOS, the browser instead of the installed app): save the file, then use **Import**.

## The `.txt` names
Browsers share only some file types. Chromium browsers (Chrome, Edge, Samsung Internet) take images, audio, video, PDF
and plain text, but no `.thrl6p` and no `.json`. Their `navigator.canShare` can't detect this: it says yes to any file,
even `.exe`. The refusal comes only from `share()` itself, as `NotAllowedError: Permission denied`. That is what
version 1.0.9 hit on Android: every SEND failed. So the app decides without `canShare`:
1. In a Chromium browser (recognised by `navigator.userAgentData`, which only Chromium has), files always go as
   `Lead 1.thrl6p.txt` / `THR bank Gig.json.txt` (`text/plain`). The message then says "(as .txt files, which THR-II
   imports as they are)".
2. Elsewhere (Safari, Firefox) files go under their real names. If such a browser refuses them, the message asks for
   one more tap on SEND, and from then on, for the rest of the session, it sends `.txt`. The share can't be retried at
   once, because a share uses up the tap's permission.
3. SEND is hidden when the browser can't share a `.txt` file at all (`canShareFiles`).

The text inside is the same either way. Import and the share target read a file by its content, so `.txt` files come
back in unchanged; Import's file dialog accepts `.txt` too. THR Remote needs a received `.txt` renamed to `.thrl6p`.
SAVE always writes the real names.

A binary encoding would not avoid this: the browser checks the name and the type, not the content. A preset hidden in
an image would be lost when a chat app recompresses the picture.

## How it is built

| Piece | Role |
|---|---|
| `src/ui/presets/presetLibrary.js` | Export's choice (`startSelect`, `toggle`, `selectedFiles`, `sendSelected`, `saveSelected`, `endSelect`). The bank file comes from `bankText(set)`. Received files go to `receive(files)`, which is `addFiles` plus the usual Import report. It still imports nothing from the rest of the app: `shareFiles`, `canShare` and `saveFiles` come from boot. |
| `src/app/files.js` | `shareFiles(list)`, which resolves to `'shared'`, `'txt'` or `null` (cancelled), and `canShareFiles()`. Nothing waits before `navigator.share`, so the tap still counts as the user gesture the share menu needs. |
| `src/app/boot.js` | Cleans file names (no `\ / : * ? " < > \|`), chooses dialog or downloads for SAVE, and returns `receiveFiles(list)`, which shows the Presets page and hands the files to the library. |
| `src/ui/runtime/mount.js` | `showPage(key)` on the shell handle. |
| `manifest.json` | `share_target`: a POST of `multipart/form-data` to `./?share`, field `files`. It accepts JSON, plain text, `application/octet-stream` (a chat app often labels `.thrl6p` so), `.thrl6p`, `.json` and `.txt`. |
| `sw.js` | It answers that POST, keeping at most 20 files of up to 64 KB each in the `share-inbox` cache, then redirects to `./?shared`. The cache name does not start with `thrii-`, so a release's clean-up keeps it. |
| `src/app/main.js` | `takeShared`: on `./?shared` it resets the address to `./` (a reload adds nothing again), reads and deletes the inbox entry, and calls `app.receiveFiles`. Only the installed app does this; `dev.html` has no share target. |

There is no flag: nothing here talks to the amp, and wire bytes, timing and the state shape are unchanged.

## Tests
- `test/unit/presets.test.js`: Export's choice (what is checked first, toggling, SEND with several files, the `.txt`
  message, a cancelled share, nothing checked, the "What plays now" row kept after SAVE, no SEND without a share menu,
  CANCEL and another screen); received files (listed, refused ones named, nothing twice).
- `test/unit/memorySets.test.js`: two banks sent as two bank files.
- `test/unit/files.test.js`: `.txt` in a Chromium browser (modelled on Chrome: `canShare` yes, `share` "Permission
  denied"), real names elsewhere, a refusal there leading to `.txt` on the next tap, a cancelled share, no SEND.
- `test/unit/presetFlow.test.js`: Export then SAVE writes the edited preset; with nothing playing, SAVE is disabled.

## Checked so far, and still to check on devices
Checked offline: the unit tests (`python scripts/run_tests.py`), `python scripts/check_release.py`, and the layout of
both choices at 390 px in headless Chrome.

Still to check on real devices:
- SEND from the Android phone: it should now say "(as .txt files, …)" (1.0.9 failed with "Permission denied").
- SEND of one and of several presets, and of two banks, through a chat app and through mail.
- After installing this release, THR-II in the Android share menu for a received `.thrl6p`, `.json` and `.txt`. The
  installed app may need to be opened once after the update before Android lists it.
- A reload after receiving adds nothing again.
- SEND in desktop Chrome or Edge on Windows (the Windows share menu).
