# Shell layout

The `layout:` group in `.settings` rearranges the window's big pieces: which edge the sidebar and the vertical tab rail sit on, which sidebar sections show and in what order, whether the status bar is there, and when old tabs close by themselves.
Every key is optional; with none set, the sidebar is on the left, the tab rail on the right, the status bar shows, and no tab closes by itself.

```yaml
layout:
  sidebarSide: left                  # left | right
  tabRailSide: right                 # left | right
  sidebar: [toolbar, files, graph]   # top to bottom; leave an id out to hide that section
  statusBar: true
  closeTabsAfterDays: 0              # 0 = never
```

| Key | Type | Default | Meaning |
|---|---|---|---|
| `sidebarSide` | `left` or `right` | `left` | Window edge the sidebar sits flush against. |
| `tabRailSide` | `left` or `right` | `right` | Window edge the tab rail sits flush against. |
| `sidebar` | list of `toolbar`, `files`, `graph` | `[toolbar, files, graph]` | Sidebar sections from top to bottom: `toolbar` is the sidebar toolbar, `files` the file tree and `graph` the mini graph. Order and presence both count. Without `files`, a new note or base is made at the vault root and opens, and a new folder is made there. |
| `statusBar` | boolean | `true` | `false` removes the bottom bar, and the editor and sidebar then reach the window's bottom edge. |
| `closeTabsAfterDays` | number, 0 to 365 | `0` | Closes a tab once you have not looked at it for this many days. `0` never closes one. See [old tabs](#close-old-tabs-by-themselves). |

## Change the layout without editing the file

Three palette commands flip these keys and write `.settings`: **Move sidebar to other side**, **Move tab rail to other side** and **Toggle status bar**. Each takes effect at once. They have no shortcuts; run them from the command palette or put them on a [toolbar button](toolbar-commands.md).

## Show and hide the sidebar and the tab rail

Each panel has a button at the right end of its own toolbar, and the button goes away with its panel (the rail's once the pointer has left it).

| Panel | Hide it | Bring it back |
|---|---|---|
| sidebar | Press its button, `Alt+S`, or its edge line. | Press the small arrow at the middle of the window's edge, or `Alt+S`. |
| tab rail | Press its button, `Alt+Shift+S`, or its edge line. The rail goes back to a column of icons, and on the right edge the pressed button stays under the pointer until you move off the rail, so a second press undoes the first. | Point at the icons and the rail widens over the note. Press its button to keep it open beside the note, or press `Alt+Shift+S`. |

The commands **Toggle sidebar** and **Toggle tab rail** do the same. The rail's button is lit while the rail is kept open.

An unpinned rail stays wide while the pointer is on it, or while you rename a tab in it. Whether each panel is open is remembered for the window's next start, on this computer, not in `.settings`.

- Without `toolbar` in the `sidebar:` list, the sidebar has no button. The edge line and `Alt+S` hide it.
- When both panels share an edge, a hidden sidebar's arrow shows only while the pointer is on the sidebar's edge, so it never covers a tab.

## When both panels share an edge

The two side keys are independent. When both name the same edge, the sidebar is outermost and the tab rail sits between it and the editor: `sidebar | rail | editor` on the left, `editor | rail | sidebar` on the right. The tab rail's hover flyout opens over the editor and never covers the sidebar.

## Choose and order sidebar sections

- An id the schema does not know is rejected by lint and dropped when read. A repeated id keeps its first occurrence. A value that is not a list gives the default order.
- An empty list `[]` gives an empty sidebar column, which can still be toggled and resized. It is not an error.
- Leaving `graph` out removes the docked mini graph. While a note is open, the graph then waits out of sight instead of floating over nothing. The full graph tab, the graph opened as the [home page](status-bar.md#home-page) and the Cmd+O switcher backdrop are unaffected.

## Close old tabs by themselves

Set `closeTabsAfterDays: 3` and a tab you have not looked at for 3 days closes. A tab counts as looked at until the moment you leave it, and the days pass while the app is closed too. A part of a day works: `0.5` is 12 hours.

These tabs stay, however old:

- the tab on screen, and a pinned tab
- a terminal
- a chat that is replying, has agents or background commands running, or holds a message you have not sent, and a private chat, which would be erased
- a note whose last typing is not saved yet, the inbox with an unsent reply, a PDF with a merge under way, and the feedback page during an interview

A split stays when any of its panes does. A tab that stays because it is pinned or at work gets its full time again once that ends.

A message says what closed. Its **undo** brings the tabs back to their places, where they count as looked at again. Later, **Reopen closed tab** (`Mod+Shift+T`) brings them back one at a time. A finished chat comes back on the same conversation.

Bismuth looks for old tabs once a minute, and closes them only while its window is showing, and each window tidies its own tabs. After you change the number, it waits a full minute before closing anything.

## Widths and the top strip

Widths are not part of `layout:`. The sidebar, mini graph and tab rail sizes are `appearance.sidebarWidth`, `appearance.sidebarGraphHeight` and `appearance.tabRailWidth` in the [settings reference](reference.md#appearance); dragging a panel's edge writes them.
The top strip is fixed and cannot be moved or hidden. On macOS it leaves room on the left for the window buttons; in fullscreen, where macOS hides them, the wordmark moves to the left edge.

## How it works

`app/src/shell/PanelToggle.tsx` is the button in both toolbars, and `app/src/shell/EdgeHandle.tsx` draws the edge line and its arrow, which stays out while its `reveal` is set. `App.tsx` holds whether each panel is open. `app/src/shell/TabRail.module.css` says what holds an unpinned rail open: the pointer, or a focused rename field. A focused button does not, because the graph takes no focus and the rail would stay open over it.
`core/src/shellLayout.ts` holds the pure helpers: `SIDEBAR_SECTIONS` (the section ids, also the default order), `normalizeSidebarSections` (unknown ids dropped, first occurrence wins, non-list gives the default), and `otherSide`.
The schema in `core/src/schema/settingsSchema.ts` derives the `sidebar` item enum from `SIDEBAR_SECTIONS`. The three palette commands flip the keys through the settings store in `app/src/App.tsx`.
`app/src/tabTidy.ts` holds the rule for old tabs (`createTabSeen`, `tabsToClose`), `app/src/app/useTabTidy.ts` runs it on a timer, and `app/src/app/tabHolds.ts` says which panes hold work. When each tab was last on screen is saved with the window's tab layout, as `seenAt`.
`app/src/windowFullscreen.ts` re-reads the window's fullscreen state on every resize, `createWindowFullscreen` in `app/src/app/useWindowFullscreen.ts` exposes it as a signal (macOS in the Tauri app only), and `app/src/shell/TopStrip.tsx` drops its traffic-light inset while it is set.

Source: `core/src/shellLayout.ts`, `app/src/shell/PanelToggle.tsx`, `app/src/shell/EdgeHandle.tsx`, `app/src/shell/TabRail.tsx`, `core/src/schema/settingsSchema.ts`, `app/src/App.tsx`, `app/src/shell/GraphFloater.tsx`, `app/src/shell/TopStrip.tsx`, `app/src/tabTidy.ts`, `app/src/app/useTabTidy.ts`, `app/src/app/tabHolds.ts`, `app/src/windowFullscreen.ts`, `app/src/app/useWindowFullscreen.ts`
