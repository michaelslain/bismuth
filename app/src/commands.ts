// app/src/commands.ts
// Binds the pure command catalog (core/src/commands.ts) to live actions that
// close over App state. Both the command palette and the sidebar toolbar consume
// the returned map: the catalog says what each command is, the binding says what
// it does. App passes its handlers in once.
import { COMMAND_CATALOG } from '../../core/src/commands'
import type { ModCommandContribution } from '../../core/src/mods/types'
import type { DailyNoteConfig } from '../../core/src/dailyNote'
import { addCommentInLastEditor } from './editor/comments'
import { dictating, toggleDictation } from './voice/dictation'

/** Graph view mode, which brain the graph shows: 2nd=vault notes, 3rd=memory, both=vault+memory.
 *  The daemon's cron/process supervision view is the crons and services pages. LOCAL is not a mode: it
 *  is a separate on/off lens that narrows whichever mode is showing to the open note's
 *  neighbourhood (App's `graphLocal` signal, `toggleGraphLocal` below). */
export type GraphMode = '2nd' | '3rd' | 'both'

export interface CommandHandlers {
    openSettings: () => void
    openTerminal: () => void
    openSearch: () => void
    newNote: () => void
    newFolder: () => void
    newBase: () => void
    /** Open the vault's broken-and-lonely-notes base. Optional: a surface without one skips the command. */
    openLinkProblems?: () => void | Promise<void>
    newSpreadsheet: () => void
    newDrawing: () => void | Promise<void>
    importAnki: () => void
    // The "+" create chooser. Receives the triggering click (when run from a toolbar
    // button) so the menu can anchor under that button; falls back to a fixed spot
    // when invoked without an event (e.g. from the command palette).
    openCreateMenu: (e?: MouseEvent) => void
    // True while the create chooser is open; the toolbar draws its `+` as an on toggle then.
    createMenuOpen?: () => boolean
    openGraph: () => void
    /** Flip the graph's LOCAL lens (the open note's neighbourhood over the current mode). */
    toggleGraphLocal: () => void
    /** True while the LOCAL lens is on; a toolbar `graph-local` button draws as an on toggle. */
    graphLocalOn?: () => boolean
    // Open one of the daemon's lists as its own tab.
    openInbox: () => void
    openCrons: () => void
    openServices: () => void
    openDaemonLog: () => void
    // Open the note that holds the daemon's name and personality.
    editDaemonIdentity: () => void
    openFeedback: () => void
    // Open the mods page (`::mods`) as its own tab.
    openMods: () => void
    // Open the templates page (`::templates`) as its own tab.
    openTemplates: () => void
    // Open the templates page on its notes tab.
    newNoteFromTemplate: () => void
    // Run one mod command by its full `mod:<mod>:<id>`; a mod that is off runs nothing.
    runModCommand: (id: string) => void
    setMode: (mode: GraphMode) => void
    openDailyNote: (id: string) => void
    equalizePanes: () => void
    // Pane arrangement verbs, wired to the same splitPane/closeFocusedPane/focusNeighbor logic the
    // keybinding path uses (App.tsx). REQUIRED (not optional): these were briefly optional while
    // App.tsx's wiring was pending, which let the catalog list all seven as runnable via app control
    // while every one of them actually failed with "unknown command" — an agent told a capability
    // exists and then handed a failure. Required means bindCommands's one call site (App.tsx) won't
    // typecheck if a pane handler is ever dropped again.
    splitPaneRight: () => void
    splitPaneDown: () => void
    closeFocusedPane: () => void
    focusPaneLeft: () => void
    focusPaneRight: () => void
    focusPaneUp: () => void
    focusPaneDown: () => void
    toggleSidebar: () => void
    toggleTabRail: () => void
    moveSidebarSide: () => void
    moveTabRailSide: () => void
    toggleStatusBar: () => void
    toggleTransparentMode: () => void
    togglePdfDarkMode: () => void
    // Tab lifecycle + per-pane navigation history.
    newTab: () => void
    /** Make the focused pane's file or page what a new tab opens (`homePage`). */
    setHomePage: () => void
    /** Clear `homePage`: a new tab opens the graph. */
    resetHomePage: () => void
    /** Take the setting under the caret of the focused `.settings` pane out of the file. */
    resetSetting: () => void
    /** Ask which theme the focused pane's file shows in. */
    pickFileTheme: () => void
    closeActiveTab: () => void
    reopenClosedTab: () => void
    historyBack: () => void
    historyForward: () => void
    // File-menu commands. "Open folder" opens a chosen folder as its own brain in a
    // new window (a sibling backend); "New window" reopens the current folder in a new
    // window; export/print act on the active file.
    openFolder: () => void | Promise<void>
    newWindow: () => void | Promise<void>
    exportActive: () => void
    // Estimate how AI-generated the active page reads (local, offline) and toast the score.
    detectAiActive: () => void | Promise<void>
    // Open the modal to pick which device owns the daemon.
    openDaemonOwner: () => void
    // Open the panel to install/repair (adopt) the daemon.
    openDaemonSetup: () => void
    // Re-register the daemon's launchd/systemd service (POST /daemon/update, idempotent +
    // adopt-only — it does NOT pull a newer daemon; the binary updates WITH the app) — toasts
    // progress. Distinct from openDaemonSetup only in label; both call the same runSetup().
    updateDaemon: () => void | Promise<void>
    // Open the panel to install the bismuth CLI + MCP machine-wide.
    openBismuthInstall: () => void
    // Open the panel to download opencode and run it on free models (no account).
    openFreeAgentSetup: () => void
    // Manually update the Bismuth app (same pipeline as the UpdateBanner button) — for when
    // the banner was dismissed or missed. No-op-with-toast when already up to date / in dev.
    updateApp: () => void | Promise<void>
    // Cancel the running app update (the banner's and the progress toast's `cancel`).
    cancelAppUpdate: () => void
    switchToRelease: () => void
    // Open the modal to view/remove the user's custom spellcheck dictionary words.
    openEditDictionary: () => void
    // Permanently remove completed/cancelled tasks — from the active note, or all notes.
    archiveTasks: () => void | Promise<void>
    archiveAllTasks: () => void | Promise<void>
    // Open the "Connect Google Calendar" panel (OAuth connect/disconnect/status).
    gcalConnect: () => void
    // Pull events from Google Calendar into the configured base (one-way sync).
    gcalSync: () => void | Promise<void>
    // Disconnect Google Calendar (revoke + wipe stored tokens).
    gcalDisconnect: () => void | Promise<void>
    // Open the emoji library (the grid picker) and insert the chosen glyph at the focused editor's
    // caret. The always-visible home for the full library, kept OUT of the `:emoji` completion popup
    // so a real match (`:rocket` → 🚀) is always the top result (#67).
    openEmojiLibrary: () => void | Promise<void>
    // Open a fresh chat session (whichever backend is configured) in its own tab.
    newChat: () => void
    // Open the dialog that saves a web page as a note from its link.
    openSaveWebPage: () => void
    // Open the Cmd+K quick-ask popover at the caret (focused editor) or the focused pane's top.
    // Opening creates no chat session — only a trusted Enter in the popover does.
    quickAsk: () => void
    // Whole-app UI zoom (see app/src/zoom.ts) — step in/out or reset to 100%.
    zoomIn: () => void
    zoomOut: () => void
    zoomReset: () => void
}

export interface BoundCommand {
    id: string
    label: string
    icon: string
    // True for a command whose action only opens a modal and waits on a person to finish it (see
    // core/src/commands.ts's CommandSpec.interactive) — App.tsx's run-command handler reads this to
    // report `{interactive:true, note:…}` instead of implying the underlying task itself completed.
    interactive?: boolean
    // Most actions ignore the event; the create-menu command uses it to anchor its chooser to the
    // button that was clicked (see CommandHandlers.openCreateMenu). May return a value and/or be
    // async — App.tsx's run-command handler awaits it before reporting `ok:true` so an agent can't
    // observe success before the action has actually resolved (detect-ai, gcal-sync, archive-tasks…).
    // Other callers (palette, toolbar) fire-and-forget and ignore the return value.
    action: (e?: MouseEvent) => unknown
    // Present only on a command that is a toggle (or a menu trigger): the toolbar draws it
    // `selected` while this returns true and `unselected` otherwise. Absent = a plain action.
    isOn?: () => boolean
}

/** Map each catalog command id to a runnable {id,label,icon,action}. */
export function bindCommands(
    h: CommandHandlers,
    dailyNotes: DailyNoteConfig[] = [],
    modCommands: ModCommandContribution[] = [],
): Map<string, BoundCommand> {
    // Value type allows `undefined` so a catalog id with no entry below is skipped defensively by
    // the loop's `if (!action) continue` (e.g. a new COMMAND_CATALOG id landing before its binding).
    const actions: Record<string, ((e?: MouseEvent) => unknown) | undefined> = {
        // "New tab" opens the home page (`homePage`, the graph by default); "Open graph view"
        // focuses an existing graph tab if one is open (else opens one).
        'new-tab': h.newTab,
        'set-home-page': h.setHomePage,
        'reset-home-page': h.resetHomePage,
        'reset-setting': h.resetSetting,
        'file-theme': h.pickFileTheme,
        'close-tab': h.closeActiveTab,
        'reopen-tab': h.reopenClosedTab,
        'history-back': h.historyBack,
        'history-forward': h.historyForward,
        'open-graph': h.openGraph,
        'open-inbox': h.openInbox,
        'open-crons': h.openCrons,
        'open-services': h.openServices,
        'open-daemon-log': h.openDaemonLog,
        'edit-daemon-identity': h.editDaemonIdentity,
        'give-feedback': h.openFeedback,
        'open-mods': h.openMods,
        'open-templates': h.openTemplates,
        'open-folder': h.openFolder,
        'new-window': h.newWindow,
        'create-menu': h.openCreateMenu,
        'new-note': h.newNote,
        'new-note-from-template': h.newNoteFromTemplate,
        'new-folder': h.newFolder,
        'new-base': h.newBase,
        'link-problems': h.openLinkProblems,
        'new-spreadsheet': h.newSpreadsheet,
        'new-drawing': h.newDrawing,
        'new-chat': h.newChat,
        'quick-ask': h.quickAsk,
        'import-anki': h.importAnki,
        export: h.exportActive,
        'archive-tasks': h.archiveTasks,
        'archive-all-tasks': h.archiveAllTasks,
        'detect-ai': h.detectAiActive,
        'emoji-library': h.openEmojiLibrary,
        terminal: h.openTerminal,
        search: h.openSearch,
        settings: h.openSettings,
        'graph-2nd': () => h.setMode('2nd'),
        'graph-3rd': () => h.setMode('3rd'),
        'graph-both': () => h.setMode('both'),
        'graph-local': h.toggleGraphLocal,
        'equalize-panes': h.equalizePanes,
        'split-right': h.splitPaneRight,
        'split-down': h.splitPaneDown,
        'close-pane': h.closeFocusedPane,
        'focus-pane-left': h.focusPaneLeft,
        'focus-pane-right': h.focusPaneRight,
        'focus-pane-up': h.focusPaneUp,
        'focus-pane-down': h.focusPaneDown,
        'toggle-sidebar': h.toggleSidebar,
        'toggle-tab-rail': h.toggleTabRail,
        'move-sidebar-side': h.moveSidebarSide,
        'move-tab-rail-side': h.moveTabRailSide,
        'toggle-status-bar': h.toggleStatusBar,
        'toggle-transparent-mode': h.toggleTransparentMode,
        'toggle-pdf-dark-mode': h.togglePdfDarkMode,
        'daemon-owner': h.openDaemonOwner,
        'daemon-setup': h.openDaemonSetup,
        'daemon-update': h.updateDaemon,
        'bismuth-install': h.openBismuthInstall,
        'free-agent-setup': h.openFreeAgentSetup,
        'update-app': h.updateApp,
        'cancel-update': h.cancelAppUpdate,
        'switch-to-release': h.switchToRelease,
        'edit-dictionary': h.openEditDictionary,
        'save-web-page': h.openSaveWebPage,
        'gcal-connect': h.gcalConnect,
        'gcal-sync': h.gcalSync,
        'gcal-disconnect': h.gcalDisconnect,
        'zoom-in': h.zoomIn,
        'zoom-out': h.zoomOut,
        'zoom-reset': h.zoomReset,
        // Acts on the last focused note editor itself (editor/comments.ts), so App passes nothing.
        'add-comment': addCommentInLastEditor,
        dictate: () => void toggleDictation(),
    }
    const map = new Map<string, BoundCommand>()
    for (const spec of COMMAND_CATALOG) {
        const action = actions[spec.id]
        if (!action) continue // catalog entry without a binding — skip defensively
        map.set(spec.id, {
            id: spec.id,
            label: spec.id === 'dictate' && dictating() ? 'Stop dictation' : spec.label,
            icon: spec.icon,
            interactive: spec.interactive,
            action,
            isOn:
                spec.id === 'create-menu'
                    ? h.createMenuOpen
                    : spec.id === 'graph-local'
                      ? h.graphLocalOn
                      : spec.id === 'dictate'
                        ? dictating
                        : undefined,
        })
    }
    // Dynamic, user-defined daily-note commands. NOT in the static catalog; the toolbar
    // references them by id (daily-note:<id>) and the palette lists them.
    for (const dn of dailyNotes) {
        if (!dn.id) continue
        const id = `daily-note:${dn.id}`
        map.set(id, {
            id,
            label: `Create Daily Note: ${dn.label || dn.id}`,
            icon: dn.icon || 'Calendar',
            action: () => h.openDailyNote(dn.id),
        })
    }
    // Commands the `on` mods declare. Published by the mod runtime, so a mod that is off or
    // crashed has no entry and its id resolves to nothing, like any unknown id.
    for (const mc of modCommands) {
        map.set(mc.id, {
            id: mc.id,
            label: mc.label,
            icon: mc.icon,
            action: () => h.runModCommand(mc.id),
        })
    }
    return map
}

/**
 * Resolve a toolbar button's command reference to its ordered list of BoundCommands.
 * Precedence: a non-empty `commands` list wins; otherwise fall back to the single
 * `command`. Ids that don't resolve (unknown/unbound) are silently dropped, so the
 * returned list is the resolvable subset in declared order. Returns [] when nothing
 * resolves — the caller renders that as a disabled button.
 */
export function resolveButtonCommands(
    btn: { command?: string; commands?: string[] },
    map: Map<string, BoundCommand>,
): BoundCommand[] {
    const ids =
        btn.commands && btn.commands.length > 0
            ? btn.commands
            : btn.command
              ? [btn.command]
              : []
    return ids
        .map(id => map.get(id))
        .filter((c): c is BoundCommand => c !== undefined)
}
