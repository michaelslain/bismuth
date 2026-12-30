# Bismuth Jots and the menu bar icon

Bismuth Jots saves a thought in your vault without leaving the app you are in: press `Ctrl+Alt+J` anywhere on the computer, type, and press Enter. The same small panel opens from the daemon's crystal in the Mac menu bar, or in the system tray on Windows and Linux.

```bash
bismuth jot "ask Sam about the lease"   # the same, from a shell
```

Each thought becomes a bullet at the end of the jot note, with the date and time you wrote it:

```markdown
- 2026-12-26 18:12 ask Sam about the lease
```

Two settings change that: [leave the date out](#leave-out-the-date-and-time), or [save each jot as its own note](#save-each-jot-as-its-own-note). The panel and the icon need the Bismuth desktop app to be running; `bismuth jot` does not.

## Jot from any app

Press the shortcut and the panel opens in the top right corner of the screen your pointer is on, with the cursor in **Jot a thought**.

- Enter saves the text. In the panel's place you see the end of the jot note for a moment, with your jot lit and `saved` stamped under it, or the jot folder when each jot is its own note. The whole sheet comes down like a stamp. It goes away by itself.
- On a Mac you can keep typing in your app and click through it meanwhile, and the shortcut opens the panel for the next jot. On Windows and Linux it is shorter and holds the keys while it shows.
- Escape, a click elsewhere or the shortcut again closes the panel. Text you have not saved is still there the next time it opens.
- Right-click an underlined word for its [spelling fixes](../editor/spell-check.md). The whole menu shows, past the edge of the panel.
- When the jot cannot be saved, the field keeps your text and says `not saved, press enter to try again`, with the reason under it.

The app you were in stays in front on a Mac, and typing goes back to it once a jot is saved or the panel closes.

## Change the shortcut or the note

Both are keys in `.settings`:

```yaml
jot:
  note: notes/Ideas.md
keybindings:
  quick-jot: Ctrl+Alt+Space
```

`jot.note` takes a name, a wikilink or a path, and the note is created when missing. Separate several shortcuts with a comma; an empty string turns the shortcut off.

A shortcut belongs to the whole computer, so another app can hold it already. Bismuth then says which one was refused, and you set a different one. On Linux under Wayland, system-wide shortcuts may not be available; use the tray icon or `bismuth jot`.

## Leave out the date and time

`jot.dateTime` is on by default and saves when each jot was written, in your computer's local time. Turn it off to save the words alone:

```yaml
jot:
  dateTime: false
```

The setting applies to jots you write from then on. Jots already in a note stay as they are.

A jot that starts with a checkbox, such as `[ ] buy milk`, stays a task: its date goes on the line below, so the task's text is only your words. A flashcard's date goes below it too.

## Save each jot as its own note

Turn on `jot.separateNotes` and each jot becomes a new note in the folder `jot.folder` names, instead of a bullet in the jot note:

```yaml
jot:
  separateNotes: true
  folder: notes/Jots
```

The folder is `Jots` unless you set one, is made when missing, and has to be inside the vault. The note is named after the jot's first line. A name that is taken gets a number, as in `ask Sam about the lease 1`, so a jot never replaces a note. A name used anywhere else in the vault counts as taken, so links to that note keep opening it. When a file has the folder's name, the jot is not saved and the reason names the file: rename or move it, or set another `jot.folder`.

With `jot.dateTime` on, the note carries the date and time as its `created` property:

```markdown
---
created: 2026-12-26T18:12
---

ask Sam about the lease
```

## The daemon's crystal in the menu bar

The icon is a bismuth crystal seen from above, and its lines show what the daemon is doing.

| Icon | Meaning |
|---|---|
| Every square drawn, none filled | The daemon is running and has nothing for you |
| A solid block inside the rim | Pages are waiting for your review in the [inbox](../daemon/overview.md#the-inbox-crons-services-and-log-pages) |
| The middle square filled, its center open, the rest dim | It is working |
| The top right corner broken away | A scheduled job failed in the last half hour |
| The rim and the center alone | It is off or not running |

It follows the daemon within about five seconds, also while Bismuth's windows are hidden (on a Mac, from macOS 14). Click the icon to open the panel, whose crystal shows the same state [in color](../daemon/overview.md#talk-to-the-daemon-and-see-its-state). On Linux the icon opens a menu instead, because a Linux tray reports no clicks: **Jot a thought** opens the panel, and **New chat** opens a [chat](../chat/overview.md).

Set `app.menuBarIcon: false` in `.settings` to remove the icon. The shortcut keeps working without it.

## Closing the window keeps Bismuth running on a Mac

With the icon in the Mac menu bar, closing the main window hides it, and the shortcut and the icon keep working. Click the Dock icon to bring the window back, and press Cmd+Q to quit. With the icon off, closing the last window quits Bismuth.

On Windows and Linux, closing the last window quits Bismuth and removes the icon.

## How it works

`POST /jot` and `bismuth jot` share `core/src/jot.ts`. For the jot note it resolves `jot.note` against the vault and appends with `O_APPEND`, never rewriting the note, so a jot cannot undo an edit made at the same moment. An editor with the note open merges the added line through the `baseText` guard of `PUT /file`.

A jot that is its own note is made by `createNewNote` (`core/src/newNoteFile.ts`), which saved web pages use too. It opens the file only if none has that name, tries the next number otherwise, and removes a file it could not finish writing. `core/src/jotText.ts` holds the text of both forms.

The route is owner-only. An agent uses the command, which refuses when the jot note, or the jot folder, is hidden from it or is a link to a place that is, and [asks you](../vault/visibility-for-agents.md#when-an-agent-wants-to-write-outside-the-vault) when the link leads outside the vault.

The shell part is `app/src-tauri/src/menu_bar.rs`: the tray icon, the global shortcut and one hidden window at `/?panel=jot`, whose page is `JotWindow.tsx`. The main window configures it from `.settings` (`useMenuBar.ts`); when that window closes, another window on the same vault takes over and sends the icon as pixels drawn from the crystal model (`crystalIcon.ts`). `JotWindow.tsx` reads the daemon's state each time the panel opens. On macOS the window is a non-activating panel, so it takes keys while another app stays in front.

The window is as large as the panel. While the right-click menu is open, `JotWindow.tsx` works out how much further down it has to reach (`menuRoom.ts`) and asks for that with `jot_panel_menu`, and the menu shows once the window has it. On macOS the added part is clear; elsewhere it has the panel's ground, and a panel above a bottom taskbar grows upwards, with the menu standing over the word. Hiding the panel or saving a jot takes the room back.

Once a jot is saved, `JotWindow.tsx` reads the note or the folder back and swaps the panel for `JotSaved.tsx` in the same window. The `jot_panel_saved` command keeps the window in sight and, on macOS, gives the keys and clicks back to the app below and clears the window around the sheet, so `jot_panel_size` can leave room for the sheet to come down from larger; `jot_panel_saved_end` fades it and hides it. A note that cannot be read back within half a second shows the stamp alone.

Source: `core/src/jot.ts`, `core/src/jotText.ts`, `core/src/newNoteFile.ts`, `core/src/routes/jot.ts`, `app/src/jot/JotWindow.tsx`, `app/src/jot/DaemonPanel.tsx`, `app/src/jot/JotField.tsx`, `app/src/jot/JotSaved.tsx`, `app/src/jot/savedJot.ts`, `app/src/jot/menuRoom.ts`, `app/src/menuBar/useMenuBar.ts`, `app/src/menuBar/crystalIcon.ts`, `app/src-tauri/src/menu_bar.rs`
