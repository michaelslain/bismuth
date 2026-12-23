# Quick jot and the menu bar icon

Quick jot files a thought in a note without leaving the app you are in: press `Ctrl+Alt+J` anywhere on the computer, type, and press Enter. The same small panel opens from the daemon's crystal in the Mac menu bar, or in the system tray on Windows and Linux.

```bash
bismuth jot "ask Sam about the lease"   # the same, from a shell
```

Each thought becomes a bullet at the end of the jot note. The panel and the icon need the Bismuth desktop app to be running; `bismuth jot` does not.

## Jot from any app

Press the shortcut and the panel opens in the top right corner of the screen your pointer is on, with the cursor in **Jot a thought**.

- Enter saves the text. The field says `filed in <note>` and the panel closes.
- Escape, a click elsewhere or the shortcut again closes the panel. Text you have not saved is still there the next time it opens.
- When the note cannot be written, the field keeps your text and says `not saved, press enter to try again`.

The app you were in stays in front on a Mac, and typing goes back to it when the panel closes.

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

## The daemon's crystal in the menu bar

The icon is a bismuth crystal seen from above, and its lines show what the daemon is doing.

| Icon | Meaning |
|---|---|
| Every square drawn, none filled | The daemon is running and has nothing for you |
| A solid block inside the rim | Pages are waiting for your review |
| The middle square filled, its center open, the rest dim | It is working |
| The top right corner broken away | A scheduled job failed in the last half hour |
| The rim and the center alone | It is off or not running |

Click the icon to open the panel. Below the jot field, **Review 2 pages** opens the [inbox](../daemon/overview.md#the-inbox-crons-services-and-log-pages), and **New chat**, shown when nothing waits, opens a [chat](../chat/overview.md). On Linux the icon opens a menu with **Jot a thought** and **New chat** instead, because a Linux tray reports no clicks.

Set `app.menuBarIcon: false` in `.settings` to remove the icon. The shortcut keeps working without it.

## Closing the window keeps Bismuth running on a Mac

With the icon in the Mac menu bar, closing the main window hides it, and the shortcut and the icon keep working. Click the Dock icon to bring the window back, and press Cmd+Q to quit. With the icon off, closing the last window quits Bismuth.

On Windows and Linux, closing the last window quits Bismuth and removes the icon.

## How it works

`POST /jot` and `bismuth jot` share `core/src/jot.ts`. It resolves `jot.note` against the vault and appends with `O_APPEND`, never rewriting the note, so a jot cannot undo an edit made at the same moment. An editor with the note open merges the added line through the `baseText` guard of `PUT /file`.

The route is owner-only. An agent uses the command, which refuses when the jot note is hidden from it.

The shell part is `app/src-tauri/src/menu_bar.rs`: the tray icon, the global shortcut and one hidden window at `/?panel=jot`, whose page is `JotWindow.tsx`. The main window configures it from `.settings` (`useMenuBar.ts`); when that window closes, another window on the same vault takes over and sends the icon as pixels drawn from the crystal model (`crystalIcon.ts`). On macOS the window is a non-activating panel, so it takes keys while another app stays in front.

Source: `core/src/jot.ts`, `core/src/routes/jot.ts`, `app/src/jot/JotWindow.tsx`, `app/src/jot/DaemonPanel.tsx`, `app/src/jot/JotField.tsx`, `app/src/menuBar/useMenuBar.ts`, `app/src/menuBar/crystalIcon.ts`, `app/src-tauri/src/menu_bar.rs`
