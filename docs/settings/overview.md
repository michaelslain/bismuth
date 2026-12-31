# Settings

Each vault has one settings file, `.settings`: a hidden YAML file with no extension at the vault root. It holds only the values you change; every key you leave out uses its default. There is no settings screen. You open `.settings` in the editor like any note, with autocomplete and inline lint.

```yaml
# .settings: only what you change lives here
appearance:
  theme: paper
  editorFontSize: 15
layout:
  sidebarSide: right
keybindings:
  command-palette: Mod+Shift+K
```

Read this page to learn how `.settings` behaves. [Settings reference](reference.md) lists every section, key and default.

## Open and edit .settings

Run the command **Open Settings** from the command palette (Cmd+P) to open `.settings` as a tab. A fresh vault starts with a two-line comment and no keys.

Settings apply as soon as you save. While a line is half typed and the YAML does not parse, the app keeps the settings it had. Comments, key order and keys the schema does not know are never touched when the app writes the file. When it removes the last key of a section, the section goes too, unless it has a comment: then its header stays with nothing under it, ready for a line you type.

## Find a setting

Press Cmd+F, or Ctrl+F on Windows and Linux (the `find` binding, which the corner of `.settings` shows), in the file and type what the setting is about: `font`, `sidebar`, `dark`. The search covers every setting, set or not, by its name, its section, what it does and the words people use for it.

Matches show in the file where they belong. A setting the file has no line for shows as the line it would be, without a line number, holding its default; a [design token](tokens.md) holds the current theme's value. The rest of the file fades.

| Key | Does |
|---|---|
| Up, Down | picks the match above or below |
| Left, Right | moves a number one step; opens the list of any other setting that has one, where Up and Down pick and Enter sets |
| Enter | closes the search and goes to the value, writing its line if the file has none |
| Esc | closes the search |

The arrows around a number do the same with the mouse, and go on while held. A setting that takes one of a list of words, or `true` or `false`, is a dropdown: click its value to open the list, which names the default. Changing a value writes only that setting's line. A setting the file has a line for also shows the back arrow that [restores its default](#how-defaults-work). A file written in a way that leaves no safe edit, such as a value other settings point at with a yaml alias, stays as it is.

`editorFontSize` and `uiFontSize` carry a link icon. While the link is on, the size follows `textSize`: changing any linked size changes `textSize`, so all of them move together. Clicking the link writes the size on a line of its own, which it then keeps; clicking it again removes that line.

A search that no setting answers looks through the file's text, as in a note. From a terminal, `bismuth settings find <words>` prints the same matches.

## Autocomplete and lint

Type part of a setting's name anywhere in `.settings`, or press Ctrl+Space (the `open-completion` binding), to list the settings that answer it, each with what it does. Settings of the section the cursor is in come first; the others carry their section's name, such as `appearance.textSize`. Picking one from another section writes its line in that section. Picking one the file already has goes to its value.

After the colon, the list holds the values the setting takes, with the default marked. A number shows its default and range. Lint underlines a wrong type, an out-of-range number or an unknown enum value as you type.

## How defaults work

An absent key is its default. Writing a key at its default value is allowed and is kept. To restore a default, press the back arrow at the end of the setting's line, which shows on the line of the caret or the pointer and names the default. It takes the line out, and its section when nothing is left in it; undo puts both back. From the keyboard, run the command `Reset setting to its default` with the caret on the setting. Deleting the key by hand does the same.

The file is per vault: there is no global settings file, and two vaults can differ. A value you set applies only to the vault that holds the file.

## What happens to a wrong value

A value that fails its check reads as the key's default, without an error in the app:

- A value of the wrong type (`sidebarWidth: wide`).
- A number below the key's minimum or above its maximum (`sidebarWidth: 9000`). The value is not clamped; the default applies.
- An enum value not in the list (`theme: dark`).
- A list item of the wrong shape. `toolbar`, `tabBar` and `dailyNotes` drop malformed items and keep the rest.

If the YAML itself does not parse, the app keeps the last settings that did, and leaves the file untouched so you can fix it. A setting you change meanwhile, or a folder you hide, is not saved, and a message says so: fix `.settings`, then make the change again. The same goes for a file that is a list, such as after a mistyped `- ` on its first line. When it starts on such a file, every key reads as its default.

## Which changes the app writes for you

Some actions in the app write `.settings` directly, one key at a time:

- Dragging the sidebar, tab rail or PDF bookmarks panel edge writes `appearance.sidebarWidth`, `appearance.tabRailWidth` or `appearance.pdfBookmarksWidth`; each edge snaps onto its default within 12px.
- The commands **Move sidebar to other side**, **Move tab rail to other side** and **Toggle status bar** write the `layout` keys.
- Setting a folder icon from the file tree writes `folderIcons`.
- Giving a sheet, a drawing or a code file a theme of its own writes `fileThemes`. A note or base keeps its theme in its own `theme` property.

## Where do I change X?

| I want to | Go to |
|---|---|
| Pick one of the six themes, or a font over the theme's own | [Themes and fonts](themes.md) |
| Show one file in another theme | [Give one file its own theme](themes.md#give-one-file-its-own-theme) |
| Override one colour, size or radius | [Design tokens](tokens.md) |
| Move the sidebar or tab rail, hide the status bar | [Shell layout](layout.md) |
| Change the bottom bar | [Status bar and home page](status-bar.md) |
| Rebind a shortcut | [Keybindings](keybindings.md) |
| Rearrange the toolbar or tab bar buttons | [Toolbar and commands](toolbar-commands.md) |
| Look up any key | [Settings reference](reference.md) |
| Make a custom theme | [Custom themes guide](../guides/custom-themes.md) |

## Change settings from the shell

The `bismuth` CLI reads and writes `.settings` without the app running:

```bash
bismuth settings get appearance.theme --vault ~/vault
bismuth settings set appearance.theme paper --vault ~/vault
bismuth settings schema --vault ~/vault --pretty
```

`settings get` with no key prints every setting, defaults included; with a dotted key path it prints that one value. `settings set` takes a dotted key path and a value parsed as JSON, falling back to a plain string. It merges that one key into the file. The [CLI reference](../cli/reference.md) lists the options.

## Where does a key that you type into `.settings` go?

A key goes to `~/.bismuth/keys/` on this computer, readable by you alone, and `.settings` says only that it is set. This holds for `localModel.apiKey` and for the `apiKey` of each server in `chat.opencodeServers`.

```yaml
localModel:
  enabled: true
  url: http://192.168.1.20:1234
  apiKey: (set and kept on this computer)
```

Type or paste the key in place of that text, and leave the file alone for a few seconds: Bismuth then moves it and puts the text back. It moves a key a few seconds after it opens the vault too. Delete the text to stop sending a key.

A key belongs to the address in the `url` beside it.

- When you change the `url` in Bismuth or with `bismuth settings set` in your own terminal, the key goes along.
- When an agent, a script or another editor changes it, nothing is sent to the changed address until you type the key again. Put the old `url` back and the key is used as before.

A key is forgotten a month after `.settings` last names it, so a line that you comment out, or a server that you remove, can come back until then.

The key stays on this computer. In a vault that you sync or copy, type it once on each. A key that was in the file before stays in the vault's older [snapshots](../overview/storage.md#how-do-vault-snapshots-work), so replace it at the server if others can read those.

A key stays in the file, and works from there, when it cannot be written to `~/.bismuth/keys/`, or when two servers with the same `url` have different keys, or when another setting takes its value from it (a YAML alias).

## How it works

The schema in `core/src/schema/settingsSchema.ts` (`SETTINGS_SCHEMA`) is the single source of truth. Every leaf has a type, a default, a description and, for numbers, bounds. These are derived from it, so none is a second copy:

- `DEFAULTS`, the plain nested object the app store seeds from.
- The flat list `settingsIndex` builds (`core/src/schema/settingsIndex.ts`), which the find bar, the autocomplete and `bismuth settings find` all search. The plain words come from `SETTING_ABOUT` and `SETTING_ALSO` (`core/src/schema/settingsAbout.ts`); a test fails on a setting without them.
- The `keybindings` section, one `keybind` field per `KEYBINDING_CATALOG` entry.
- The `appearance.tokens` fields, one per `DESIGN_TOKENS` entry.
- The `toolbar.command` enum, from `COMMAND_IDS`.
- Autocomplete (`app/src/editor/settingsComplete.ts`) and lint (`app/src/editor/yamlSchema.ts`).

`app/src/settings.parity.test.ts` fails when a schema leaf has no default or no description, or when the `Settings` type in `app/src/settings.ts` disagrees with the schema.

### The backend

- `reconcileSettings(vault)` in `core/src/settings.ts` runs when core starts, when `.settings` is saved from the editor, and before every programmatic write.
  It writes the seed when the file is absent, applies the key renames and moves listed in the code, and deletes the keys on its retired list. It never adds a key.
  A move whose destination section holds a scalar (`appearance: 5`) replaces it with a section holding the moved key, and logs a warning naming the section and the value it dropped. A destination that holds a list leaves the whole file untouched.
  It leaves a file with YAML errors, or a top-level value that is not a map, untouched, and writes only when something changed.
- `setSettingInFile(vault, path, value)` is the one backend write path. It reconciles, sets one path in the parsed YAML document, and writes the result, so comments, order and unknown keys survive. Each write holds the `.settings` note lock (`holdNote`), so writes from the app, the CLI and the daemon take turns. `POST /set-setting` calls it. Like the folder and chat visibility writers, it goes through `editableSettings`, which throws `SETTINGS_BROKEN` (409) and leaves the file as it is when the file cannot take a key.
- `stowKeys` in `core/src/settingsKeys.ts` moves each key out of the parsed file: in a write to a section that holds one, and in `stowKeysInFile`, which the server runs a few seconds after it starts and after `.settings` changes, and which replaces the text of the key alone. Reading `.settings` never moves a key, since the editor reads the file before each save while you type. It stores the key first, so a stop in between leaves it in both places. `withKeys` puts the kept keys in place for a reader that sends them, `carryKeys` files one for the new address too when the person changes it, going by what the address was before a run of their saves, and `settleKeys` takes over the keys of a moved vault and forgets the old ones when the server starts. `KEYED_ENTRIES` in `core/src/settingsKeyPlaces.ts` lists where a key can stand; a test holds it to the entries marked `secret` in the schema.
- `serializeSettingsFromText` in `core/src/settingsSerialize.ts` builds the `GET /settings` response: it clones `DEFAULTS`, then overlays each valid value from the file.
  It applies the checks in [What happens to a wrong value](#what-happens-to-a-wrong-value), drops `properties`, `schemas` and `folderSchemas` (served by `GET /schema` and `GET /property-schemas`), and folds the settings that alias tokens into `appearance.tokens`.
- A top-level scalar key (`homePage`) is taken whole when its type matches. A top-level list such as `statusBar` is overlaid per index onto the default list; the status bar itself re-reads the raw file, so only `settings get` shows the overlaid list.

The settings routes (`GET /settings`, `GET /schema`, `GET /config`, `POST /set-setting`) are listed in the [HTTP reference](../api/http-reference.md).

### The app

`app/src/settings.ts` seeds a Solid store synchronously from a `localStorage` copy of the last response (`bismuth-settings-cache-v1`), so the right theme and fonts paint on the first frame. It then fetches `GET /settings`, and again whenever an SSE event lists `.settings`.

A 600 ms debounced effect diffs the store against its last snapshot (`diffLeaves` in `app/src/settingsDiff.ts`) and sends one `POST /set-setting` per changed leaf. When some could not be saved, one toast gives the reason (`app/src/saveSettings.ts`). Persistence starts after the first fetch, so the seed never overwrites your file.

`app/src/settingsCssVars.ts` projects settings and the resolved theme onto `:root` custom properties. `app/src/Terminal.tsx` reads the terminal's font size and row height back from the projected `--code-font-size` and `--prose-row`. The 2D/3D graph toggle is a per-window `localStorage` flag, never a setting.

### Add a setting

1. Add the entry to `SETTINGS_SCHEMA`, with a default equal to the current behaviour and a description. A new top-level section also goes in the key lists of `core/test/schema/settingsSchema.test.ts`.
2. Add the matching field to the `Settings` type in `app/src/settings.ts`.
3. Wire the consumer: a CSS value goes in `settingsToCssVars`, app logic reads `settings.<section>.<key>`, and backend logic reads `loadAppConfig(vault)`.

Existing files need no migration; the key reads as its default until set.

In the editor, `settingsFind.tsx` hands the find bar a `FindGuide`: the bar asks it first and falls back to its text search. `settingsFindPlan.ts` works out where the matches show, `settingsNudge.ts` what an arrow or the link writes, and `settingsText.ts` turns that into one edit of the text, so comments and order stay. `textSize.ts` resolves the linked sizes for the settings feed and the export.

Source: `app/src/editor/settingsFind.tsx`, `app/src/editor/settingsComplete.ts`, `core/src/schema/settingsText.ts`, `core/src/theme/textSize.ts`, `core/src/settings.ts`, `core/src/settingsKeys.ts`, `core/src/settingsKeyPlaces.ts`, `core/src/settingsSerialize.ts`, `core/src/schema/settingsSchema.ts`, `core/src/schema/types.ts`, `core/src/routes/settings.ts`, `app/src/settings.ts`, `app/src/settingsDiff.ts`, `app/src/saveSettings.ts`, `app/src/settingsCssVars.ts`, `app/src/settings.parity.test.ts`
