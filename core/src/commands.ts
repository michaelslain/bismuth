// core/src/commands.ts
// The command catalog: pure metadata for every command the palette exposes.
// Lives in core (no frontend imports) so the settings schema can derive the
// `toolbar.command` enum from it, and the frontend can bind each id to an
// action (see app/src/commands.ts). Single source of truth for command ids.
import { parseModCommandId } from './mods/types'

export interface CommandSpec {
    /** Stable id referenced by `.settings`'s `toolbar` entries and the palette. */
    id: string
    /** Human label shown in the palette and as a button's default tooltip. */
    label: string
    /** Default Phosphor icon name (the palette icon; toolbar buttons may override). */
    icon: string
    /**
     * True for a command whose action only OPENS A MODAL and then waits on a person to finish it
     * (a connect/setup/install dialog, or a picker like the emoji library / create menu) — it never
     * completes the underlying task by itself. Still runnable via app control BY DESIGN: an agent
     * opening the dialog to show a user how is the intended behaviour. What changes is the
     * `run-command` reply (App.tsx's `runCommand` handler) — it reports `interactive: true` plus a
     * `note` explaining that a person needs to finish it, instead of implying the task itself is done.
     */
    interactive?: boolean
}

export const COMMAND_CATALOG: CommandSpec[] = [
    { id: 'new-tab', label: 'New tab', icon: 'Plus' },
    { id: 'close-tab', label: 'Close tab', icon: 'X' },
    { id: 'reopen-tab', label: 'Reopen closed tab', icon: 'RotateCcw' },
    { id: 'history-back', label: 'Back', icon: 'ArrowLeft' },
    { id: 'history-forward', label: 'Forward', icon: 'ArrowRight' },
    { id: 'open-graph', label: 'Open graph view', icon: 'Share2' },
    { id: 'set-home-page', label: 'Use as new tab page', icon: 'SquarePlus' },
    { id: 'reset-home-page', label: 'Reset new tab page', icon: 'RotateCcw' },
    { id: 'open-mods', label: 'Open mods', icon: 'Wrench' },
    { id: 'open-templates', label: 'Open templates', icon: 'Layers' },
    { id: 'open-inbox', label: 'Open inbox', icon: 'Inbox' },
    { id: 'open-crons', label: 'Open crons', icon: 'Repeat' },
    { id: 'open-services', label: 'Open services', icon: 'Server' },
    { id: 'open-daemon-log', label: 'Open daemon log', icon: 'List' },
    { id: 'edit-daemon-identity', label: 'Edit daemon identity', icon: 'Bot' },
    { id: 'give-feedback', label: 'Give feedback…', icon: 'Megaphone' },
    { id: 'open-folder', label: 'Open folder…', icon: 'FolderOpen' },
    { id: 'new-window', label: 'New window', icon: 'AppWindow' },
    {
        id: 'create-menu',
        label: 'Create new…',
        icon: 'Plus',
        interactive: true,
    },
    { id: 'new-note', label: 'New note', icon: 'FilePlus' },
    { id: 'new-note-from-template', label: 'New note from a template', icon: 'ClipboardList' },
    { id: 'new-folder', label: 'New folder', icon: 'FolderPlus' },
    { id: 'new-base', label: 'New base', icon: 'Database' },
    { id: 'link-problems', label: 'broken and lonely notes', icon: 'Link' },
    { id: 'new-spreadsheet', label: 'New spreadsheet', icon: 'Table' },
    { id: 'new-drawing', label: 'New drawing', icon: 'PenTool' },
    { id: 'new-chat', label: 'New chat', icon: 'MessageSquare' },
    {
        id: 'import-anki',
        label: 'Import from Anki…',
        icon: 'Layers',
        interactive: true,
    },
    {
        id: 'save-web-page',
        label: 'Save web page…',
        icon: 'Globe',
        interactive: true,
    },
    { id: 'export', label: 'Export current file…', icon: 'Download' },
    {
        id: 'file-theme',
        label: 'Theme for this file…',
        icon: 'Palette',
        interactive: true,
    },
    {
        id: 'archive-tasks',
        label: 'Archive completed tasks (this note)',
        icon: 'Archive',
    },
    {
        id: 'archive-all-tasks',
        label: 'Archive completed tasks (all notes)',
        icon: 'ArchiveX',
    },
    { id: 'detect-ai', label: 'Detect AI text', icon: 'Bot' },
    // Opens the full emoji library (the grid picker) and inserts the pick at the caret. This is the
    // ALWAYS-VISIBLE home for the library — the `:emoji` completion popup deliberately no longer
    // carries an "Open emoji gallery" row (it buried / outranked real matches like `:rocket`, #67).
    {
        id: 'emoji-library',
        label: 'Emoji library…',
        icon: 'Smile',
        interactive: true,
    },
    { id: 'terminal', label: 'Open Terminal', icon: 'SquareTerminal' },
    { id: 'search', label: 'Search', icon: 'Search' },
    { id: 'settings', label: 'Open Settings', icon: 'Settings' },
    {
        id: 'edit-dictionary',
        label: 'Edit custom dictionary…',
        icon: 'BookOpen',
        interactive: true,
    },
    { id: 'graph-2nd', label: 'Graph: 2nd Brain (vault)', icon: 'Notebook' },
    { id: 'graph-3rd', label: 'Graph: 3rd Brain (memory)', icon: 'Brain' },
    { id: 'graph-both', label: 'Graph: Both Brains', icon: 'Network' },
    { id: 'graph-local', label: 'Graph: Local (open note)', icon: 'Pin' },
    { id: 'equalize-panes', label: 'Equalize panes', icon: 'Columns3' },
    { id: 'split-right', label: 'Split right', icon: 'PanelRight' },
    { id: 'split-down', label: 'Split down', icon: 'PanelBottom' },
    { id: 'close-pane', label: 'Close pane', icon: 'SquareX' },
    { id: 'focus-pane-left', label: 'Focus pane left', icon: 'ArrowLeft' },
    { id: 'focus-pane-right', label: 'Focus pane right', icon: 'ArrowRight' },
    { id: 'focus-pane-up', label: 'Focus pane up', icon: 'ArrowUp' },
    { id: 'focus-pane-down', label: 'Focus pane down', icon: 'ArrowDown' },
    { id: 'toggle-sidebar', label: 'Toggle sidebar', icon: 'PanelLeft' },
    { id: 'toggle-tab-rail', label: 'Toggle tab rail', icon: 'PanelRight' },
    { id: 'move-sidebar-side', label: 'Move sidebar to other side', icon: 'Columns2' },
    { id: 'move-tab-rail-side', label: 'Move tab rail to other side', icon: 'Columns2' },
    { id: 'toggle-status-bar', label: 'Toggle status bar', icon: 'PanelBottom' },
    { id: 'toggle-transparent-mode', label: 'Toggle transparent mode', icon: 'Blend' },
    { id: 'toggle-pdf-dark-mode', label: 'Toggle PDF dark mode default', icon: 'Moon' },
    {
        id: 'daemon-owner',
        label: 'Set daemon owner device…',
        icon: 'Server',
        interactive: true,
    },
    {
        id: 'daemon-setup',
        label: 'Set up daemon…',
        icon: 'Download',
        interactive: true,
    },
    { id: 'daemon-update', label: 'Update daemon…', icon: 'RefreshCw' },
    {
        id: 'bismuth-install',
        label: 'Install Bismuth CLI + MCP…',
        icon: 'Download',
        interactive: true,
    },
    {
        id: 'free-agent-setup',
        label: 'Set up free agent…',
        icon: 'Download',
        interactive: true,
    },
    { id: 'update-app', label: 'Update Bismuth…', icon: 'RefreshCw' },
    { id: 'cancel-update', label: 'Cancel Bismuth update', icon: 'X' },
    { id: 'switch-to-release', label: 'Switch to release updates…', icon: 'Download' },
    {
        id: 'gcal-connect',
        label: 'Connect Google Calendar…',
        icon: 'Calendar',
        interactive: true,
    },
    { id: 'gcal-sync', label: 'Sync Google Calendar', icon: 'RefreshCw' },
    {
        id: 'gcal-disconnect',
        label: 'Disconnect Google Calendar',
        icon: 'CalendarX',
    },
    { id: 'zoom-in', label: 'Zoom In', icon: 'ZoomIn' },
    { id: 'zoom-out', label: 'Zoom Out', icon: 'ZoomOut' },
    { id: 'zoom-reset', label: 'Reset Zoom', icon: 'RotateCcw' },
    // Opens a comment card on the focused note's selection (or caret); a person writes the comment.
    {
        id: 'add-comment',
        label: 'Add comment',
        icon: 'MessageSquare',
        interactive: true,
    },
    // Takes a line out of `.settings`, which holds what agents may read: only a person may run it (UI_CONTROL_BLOCKLIST).
    { id: 'reset-setting', label: 'Reset setting to its default', icon: 'RotateCcw' },
    // Turns on the microphone, so only a person may run it (UI_CONTROL_BLOCKLIST).
    { id: 'dictate', label: 'Start dictation', icon: 'Mic', interactive: true },
    {
        id: 'quick-ask',
        label: 'Ask the daemon…',
        icon: 'MessageSquare',
        interactive: true,
    },
]

/** All command ids, in catalog order. */
export const COMMAND_IDS: string[] = COMMAND_CATALOG.map(c => c.id)

/**
 * Commands that MUST NOT be fired via the app-control channel (`bismuth app run …` → POST
 * /ui/command → run-command). Two classes: heavyweight/system verbs an unattended CLI or daemon
 * caller shouldn't trigger blindly (spawning a window/backend, updating the app/daemon), and
 * opening a chat — a live, RECURSIVE agent session, a materially different trust boundary
 * than opening a note. `dictate` is refused too: only a person turns on the microphone; so is `reset-setting`, which edits
 * `.settings`, where what agents may read is set. Enforced authoritatively by the POST /ui/command route AND mirrored in the
 * frontend dispatch (app/src/uiControlClient.ts) as defense in depth. Auditable + reversible: one
 * list. (Opening a chat TAB is additionally blocked by open-tab rejecting a `::chat:` content.)
 */
export const UI_CONTROL_BLOCKLIST: string[] = [
    'new-window',
    'open-folder',
    'update-app',
    'switch-to-release',
    'cancel-update',
    'daemon-update',
    'new-chat',
    'quick-ask',
    'dictate',
    'reset-setting',
]

/** True if a command id may be run via app control (in the catalog and not blocklisted). */
export function isUiControlAllowed(id: string): boolean {
    if (parseModCommandId(id)) return true
    return COMMAND_IDS.includes(id) && !UI_CONTROL_BLOCKLIST.includes(id)
}

/** The command ids `bismuth app run` accepts — the catalog minus the blocklist. */
export function uiControlAllowedIds(): string[] {
    return COMMAND_IDS.filter(id => !UI_CONTROL_BLOCKLIST.includes(id))
}

/** Label for a command id, or undefined if the id is unknown. */
export function commandLabel(id: string): string | undefined {
    return COMMAND_CATALOG.find(c => c.id === id)?.label
}
