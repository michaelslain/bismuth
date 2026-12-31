// core/src/schema/settingsSchema.ts
// The fixed, documented schema for the vault `settings.yaml` file. Every key
// mirrors a current app setting (app/src/settings.ts DEFAULTS) plus its old
// SettingsPage slider bounds, so the first-launch writer can author a fully
// commented file and the same engine validates it. DEFAULTS is the plain nested
// object the frontend store seeds from synchronously (no white-screen on boot).
import type { Schema, SchemaEntry, PropertyType } from './types'
import { COMMAND_IDS } from '../commands'
import { HOME_PAGES } from '../homePages'
import { KEYBINDING_CATALOG } from '../keybindings'
import { SIDEBAR_SECTIONS } from '../shellLayout'
import {
    DEFAULT_STATUS_BAR,
    STATUS_BUILTINS,
    STATUS_QUERY_SOURCES,
    STATUS_TONES,
} from '../statusBarItems'
import {
    CATEGORY_SWATCHES,
    THEME_NAMES as THEME_NAME_TUPLE,
} from '../theme/tokens'
import { MERGE_METHODS } from '../pdfMergePlan'
import { MONO_FONTS, PROSE_FONTS, THEME_FONT } from '../theme/fontFamilies'
import { DESIGN_TOKENS } from '../theme/designTokens'
import {
    BACKEND_IDS,
    BACKEND_LIST,
    AUTO_ORDER,
    AUTO_PROVIDER,
    DEFAULT_BACKEND,
} from '../agentBackends/catalog'

// Which backends can run a vault's daemon brain at all — derived from the catalog (today: just
// "claude" and "codex"), so this enum never drifts from BackendCapabilities.daemon. Note this is
// NOT the security gate: resolveDaemonBackend (daemon/src/daemon/session.ts) still refuses any
// non-Claude backend for a vault with hidden notes regardless of what's picked here — this enum
// only bounds the settings UI to backends that HAVE a daemon implementation at all.
const DAEMON_BACKEND_IDS = BACKEND_LIST.filter(b => b.capabilities.daemon).map(
    b => b.id,
)

// The theme enum is sourced directly from the color source of truth
// (core/src/theme/tokens.ts) — no hand-maintained copy to drift from THEMES.
const THEME_NAMES = [...THEME_NAME_TUPLE]
const ICON_NAMES = [
    'crystal-lit',
    'crystal',
    'node-b',
    'square-funnel',
    'nested-diamonds',
    'pinwheel',
    'node-crystal',
    'lattice',
    'diamond-bloom',
    'node-diamond',
    'octagon-bloom',
    'spin-cross',
    'tri-bloom',
    'radial-graph',
    'node-rings',
]
// CALENDAR_DEFAULT_VIEWS must stay in sync with `DefaultView` in app/src/calendar/types.ts
// ('auto' plus every `ViewType`). If ViewType changes, update here.
const CALENDAR_DEFAULT_VIEWS = ['auto', 'month', 'week', '3day', 'day']
// The chat-provider enum is sourced from the agent-backend catalog
// (core/src/agentBackends/catalog.ts) — the same source the router, the frontend picker and the
// capability gating read, so adding a backend never needs a schema edit. catalog.ts is import-free
// by design, so pulling it in here keeps this module bundle-safe for the app.
const CHAT_PROVIDER_IDS = [AUTO_PROVIDER, ...BACKEND_IDS]
const CHAT_PROVIDER_DOC =
    `Default chat provider for NEW chat tabs: "auto" (the default) runs the first agent installed on this machine, in this order: ${AUTO_ORDER.join(', ')}; ` +
    `or name one: ${BACKEND_LIST.map(b => `"${b.id}" runs ${b.label}`).join(', ')}. ` +
    'A named provider is never swapped for another. Each chat can still pick its own provider in the header.'

const enumType = (values: string[]): PropertyType => ({ kind: 'enum', values })
const object = (fields: Schema): SchemaEntry => ({
    type: { kind: 'object', fields },
})

// The `keybindings` section: one string-typed key per global action, derived from
// the KEYBINDING_CATALOG (single source of truth for ids + default combos). A
// nested object (not a list), so the per-key merge — autocomplete, lint, the
// parity test, and POST /set-setting — all work without any special-casing.
const keybindingFields: Schema = {}
for (const k of KEYBINDING_CATALOG) {
    keybindingFields[k.id] = { type: 'keybind', default: k.default, doc: k.doc }
}

// `appearance.tokens`: one field per registered design token, derived from DESIGN_TOKENS (the one
// registry). No per-field defaults — the file is sparse and an absent key is the token's registry
// default (global.css). Validation + completion read each field's `token` kind.
const tokenFields: Schema = {}
for (const def of DESIGN_TOKENS) {
    tokenFields[def.key] = {
        type: { kind: 'token', token: def.key },
        doc: def.doc,
    }
}

export const SETTINGS_SCHEMA: Schema = {
    appearance: object({
        tokens: {
            type: { kind: 'object', fields: tokenFields },
            default: {},
            doc: 'Design-token overrides: token-name: value, e.g. sp-3: 10px. Only tokens you set are stored; an absent token is its default. Ctrl-Space lists every token.',
        },
        // Bismuth color theme — selects EVERY color in the app + graph (background,
        // surfaces, border, text, muted, accent, and the graph node palette). The theme
        // is the single source of color; app/src/themes.ts holds the token values that
        // settingsCssVars.ts projects to CSS vars. Ink and cathode are dark; paper and
        // riso are light.
        theme: {
            type: enumType(THEME_NAMES),
            default: 'ink',
            doc: 'Bismuth color theme: ink (default) // paper // cathode // riso // blueprint // chalkboard, or the name of a custom theme in .themes/<name>.yaml.',
        },
        // Per-vault app logo mark: the favicon and the macOS dock icon. Every mark is drawn by
        // app/scripts/logoMarks.ts.
        icon: {
            type: enumType(ICON_NAMES),
            default: 'crystal-lit',
            doc: 'App logo mark: crystal-lit // crystal // node-b // square-funnel // nested-diamonds // pinwheel // node-crystal // lattice // diamond-bloom // node-diamond // octagon-bloom // spin-cross // tri-bloom // radial-graph // node-rings.',
        },
        uiFont: {
            type: enumType([THEME_FONT, ...MONO_FONTS]),
            default: THEME_FONT,
            doc: 'UI + MONO font: theme (the font the theme brings) or a mono face by name, used for all chrome (rail, tabs, buttons, menus, calendar chips) AND for the mono constructs inside a note: code blocks, inline code, frontmatter, math and in-note tags. Config buffers (.settings, *.yaml) render entirely in it.',
        },
        proseFont: {
            type: enumType([THEME_FONT, ...PROSE_FONTS]),
            default: THEME_FONT,
            doc: "PROSE font: theme (the font the theme brings) or a face by name, for everything that is the user's own writing: note body text, note headings, note tables, chat message bodies and the chat composer. Set it to a mono face for an all-mono editor.",
        },
        // Every text size at once. A size with no line of its own in `.settings` follows it
        // (core/src/theme/textSize.ts); one with a line keeps its own number.
        textSize: {
            type: 'number',
            default: 100,
            min: 70,
            max: 200,
            doc: 'Every text size together, in percent. editorFontSize and uiFontSize follow it while they have no line of their own in this file.',
        },
        editorFontSize: {
            type: 'number',
            default: 13.5,
            min: 11,
            max: 28,
            doc: "Note prose font size (px). 13.5 is the design system's own prose size (--fs-body-lg, app/src/global.css) — prose is the one thing that is NOT at the 11.5px --fs-ui chrome size, because chrome is scanned and prose is read. The 18px row unit (--row-h) is unchanged, so a line of prose still lands on the same grid as a tree row or a tab.",
        },
        sidebarWidth: {
            type: 'number',
            default: 266,
            min: 200,
            max: 600,
            doc: "Left sidebar width (px) — the ASCII design's 266px vault rail (tokens/spacing.css). Set by dragging the sidebar's edge, which snaps onto this default within 12px.",
        },
        sidebarGraphHeight: {
            type: 'number',
            default: 305,
            min: 200,
            max: 500,
            doc: 'Height of the mini graph panel in the sidebar (px).',
        },
        tabRailWidth: {
            type: 'number',
            default: 232,
            min: 160,
            max: 480,
            doc: "Right tab rail's open width (px) — hovered or pinned; collapsed it is always the 46px icon column. Set by dragging the rail's edge, which snaps onto this default within 12px.",
        },
        pdfBookmarksWidth: {
            type: 'number',
            default: 260,
            min: 180,
            max: 520,
            doc: "Width (px) of a PDF preview's bookmarks + outline column. Set by dragging the column's edge, which snaps onto this default within 12px; a narrow pane caps it at 60% of the preview.",
        },
        uiFontSize: {
            type: 'number',
            default: 11.5,
            min: 11,
            max: 16,
            doc: "Base UI font size — sidebar, tabs, menus (px). It sets --fs-ui, the workhorse chrome size, and the ASCII grid's cell width follows it (6.3px at the 11.5 default).",
        },
        monoScale: {
            type: 'number',
            default: 1,
            min: 0.6,
            max: 1,
            doc: 'Optical-size factor for Monaspace (the mono UI/code font). The serif-vs-mono optical correction is legacy — the all-mono UI needs none; 1 = no correction.',
        },
        iconSize: {
            type: 'number',
            default: 12,
            min: 11,
            max: 20,
            doc: 'Icon size (px) for EVERY icon in the app — toolbars, file-tree rows, menus, buttons, chips. One size, no per-surface overrides. Default 12: an icon needs a little more room than the 11.5px --fs-ui label text beside it.',
        },
        cursorWidth: {
            type: 'number',
            default: 2,
            min: 1,
            max: 4,
            doc: 'Text cursor bar width (px) — the ONE cursor every editor, field and terminal draws.',
        },
        cursorGlideMs: {
            type: 'number',
            default: 70,
            min: 20,
            max: 200,
            doc: 'Text cursor glide between positions (ms), in every editor, field and terminal.',
        },
        cursorBlinkSeconds: {
            type: 'number',
            default: 1.2,
            min: 0.6,
            max: 2,
            doc: 'Text cursor blink cycle (seconds), shared by every cursor in the app.',
        },
        transparentMode: {
            type: 'boolean',
            default: false,
            doc: 'Transparent mode: the desktop shows through the window, blurred, while text, cards and pictures stay solid. In the desktop app: a browser has no window to clear, and on Linux the desktop needs a compositor. Full screen is always solid. Also toggled by the "Toggle transparent mode" command.',
        },
        transparency: {
            type: 'number',
            default: 15,
            min: 5,
            max: 60,
            doc: 'How much of the desktop transparent mode lets through, in percent. Text is recoloured to stay readable over any desktop at the default; the higher this is, the more a bright desktop under a dark theme, or a dark one under a light theme, costs in contrast.',
        },
        transparencyBlur: {
            type: 'number',
            default: 20,
            min: 0,
            max: 60,
            doc: 'How blurred the desktop is behind the window in transparent mode (px). 0 leaves it sharp. The number counts on macOS: Windows 11 (22H2 or later) blurs by one strength of its own at any value above 0, older versions not at all, and on Linux your desktop decides the blur, whatever this says.',
        },
        pdfDarkMode: {
            type: 'boolean',
            default: false,
            doc: 'Default PDF dark mode, for a PDF you have not set yourself: pages render inverted (invert 100%, hue-rotate 180deg), so a white page turns dark while colours keep their hue. The moon button in the PDF bar sets one PDF and remembers it in that PDF\'s .draw sidecar. Also toggled by the "Toggle PDF dark mode default" command.',
        },
    }),
    graph: object({
        spin: {
            type: 'boolean',
            default: true,
            doc: 'Idle rotation of the graph.',
        },
        showFps: {
            type: 'boolean',
            default: false,
            doc: 'Show the frame-rate (FPS) counter on the graph.',
        },
        spinSpeed: {
            type: 'number',
            default: 0.0015,
            min: 0,
            max: 0.01,
            doc: 'Idle spin speed (radians/frame).',
        },
        // NOTE: the graph 2D/3D dimension is intentionally NOT a setting. It's a transient,
        // per-window UI toggle (localStorage-backed) in app/src/GraphView.tsx, so switching it
        // never rewrites settings.yaml (which used to reload an open settings buffer and scroll
        // it to the top).
        showGraphLabels: {
            type: 'boolean',
            default: true,
            doc: 'Master toggle for in-scene labels.',
        },
        graphLabelHubCount: {
            type: 'number',
            default: 10,
            min: 0,
            max: 30,
            doc: 'Top-degree nodes that always get a label.',
        },
        mapDefaultZoom: {
            type: 'number',
            default: 2,
            min: 1,
            max: 18,
            doc: "Default zoom for the Bases map view when it can't fit markers.",
        },
        refreshDebounceMs: {
            type: 'number',
            default: 300,
            min: 100,
            max: 1000,
            doc: 'Delay before rebuilding the graph after an edit burst (ms).',
        },
        backgroundNoise: {
            type: 'boolean',
            default: false,
            doc: 'The faint ASCII noise texture under the graph field. Off by default.',
        },
        gradient: {
            type: 'boolean',
            default: false,
            doc: 'The phosphor glow behind dense regions of the graph and the darkened vignette at its edges. Off by default (a flat ground).',
        },
        exclude: {
            type: { kind: 'list', item: 'string' },
            default: [],
            doc: 'Notes left out of the graph in every mode: a bare name (user-profile) hides every note with that name, a path (folder/Note) only that one, a folder path ending in / (journal/) every note under it. The file tree and tab menus toggle an entry with Hide from Graph / Show in Graph. A hidden note keeps its links, search, recall and backlinks; the graph only drops its node and every edge touching it.',
        },
        clusterNames: {
            type: enumType(['computed', 'ai']),
            default: 'computed',
            doc: 'How the graph names its clusters. computed: from each cluster\'s own tags, linked notes and folders, at once and offline. ai: the chat provider names each cluster in the background (notes hidden from ai are never sent); each name is kept until the cluster\'s notes change, and the computed name shows until it is ready.',
        },
    }),
    editor: object({
        livePreview: {
            type: 'boolean',
            default: true,
            doc: 'Render markdown inline as you type.',
        },
        lineNumbers: {
            type: 'boolean',
            default: false,
            doc: 'Show line numbers.',
        },
        lineWrapping: {
            type: 'boolean',
            default: true,
            doc: 'Wrap long lines.',
        },
        spellcheck: {
            type: 'boolean',
            default: true,
            doc: 'Spell check notes and the other fields that hold prose (Harper). A note\'s own `spellcheck:` frontmatter key overrides this for that note.',
        },
        aiLines: {
            type: 'boolean',
            default: true,
            doc: 'Underline the lines of a note that ai wrote, in the iridescent colours of bismuth. Right-click a line to clear it, or the whole note. Off hides the underlines and still remembers which lines are ai\'s.',
        },
        findAsksAi: {
            type: 'boolean',
            default: false,
            doc: "In the find bar (Mod+F), Enter on a query with no literal match asks it as a question about the note, or about the code or text file a preview shows: its text goes to the agent chat.provider picks, and the answer shows under the bar. Off is the default: the bar reads No results and nothing is sent. The first-run intro's privacy slide turns it on unless you switch it off there. A note hidden from ai is never sent.",
        },
        grammarCheck: {
            type: 'boolean',
            default: false,
            doc: 'Grammar + style check in notes and the other fields that hold prose (Harper). Independent of spellcheck; off by default.',
        },
        noteEmbed: {
            type: enumType(['heading', 'line', 'box', 'plain']),
            default: 'line',
            doc: 'How a note, part of a note or base shown inside a note (![[Name]]) is set off: line = its name on a thin line; heading = its name as a heading of the page; box = a dashed box around it; plain = nothing, its name shows under the pointer.',
        },
        autoSaveDelay: {
            type: 'number',
            default: 800,
            min: 200,
            max: 3000,
            doc: 'Milliseconds of idle before saving.',
        },
        lineHeight: {
            type: 'number',
            // 1.25 -> 22.5px at the 18px row unit. Prose is Libron (--prose-font) at
            // 13.5 * --prose-scale 0.97 = 13.1px, so 22.5px of leading is a 1.72 ratio — open,
            // which suits a reading face drawn for e-readers (IBM Plex Serif, the previous
            // default, sat at 13.5px, a 1.67 ratio; Lora before it at 14.04px, 1.60). The old default of 1.5 (27px) was tuned for the CMU Serif
            // measurement before that (--prose-scale 1.28, ~17.28px prose).
            // Still a RATIONAL multiple of the row unit, deliberately: 1.25 means four prose
            // lines span exactly five 18px rows, so the "prose lands on the app's grid"
            // property this token exists to protect survives — it is now a 4:5 relationship
            // instead of 1:1, rather than an arbitrary one.
            default: 1.25,
            min: 0.8,
            max: 1.8,
            doc: "Editor prose line height, as a multiplier of the app's row unit (--row-h, 18px — app/src/global.css :root), NOT of the font size. Default 1.25 -> 22.5px. Prose is Libron (--prose-font) at 13.1px (13.5 * --prose-scale 0.97), where 22.5px of leading is a 1.72 ratio, an open measure that suits a reading face. Still a rational multiple of the row unit, so four prose lines span exactly five tree rows.",
        },
        mathMacros: {
            type: 'string',
            default: '',
            doc: 'LaTeX preamble of \\newcommand / \\def definitions applied to ALL math (KaTeX), mirroring Obsidian\'s preamble.sty. Example: "\\newcommand{\\R}{\\mathbb{R}} \\newcommand{\\norm}[1]{\\left\\lVert #1 \\right\\rVert}". Definitions are available in every $...$ and $$...$$ across the vault.',
        },
        wrapSelection: {
            type: 'boolean',
            default: true,
            doc: 'With text selected, type a wrapping character to surround the selection instead of replacing it (e.g. select a word, press * → *word*).',
        },
        wrapSelectionChars: {
            type: { kind: 'list', item: 'string' },
            default: ['*', '_', '~', '`'],
            doc: "Characters that wrap the current selection when typed (each surrounds it with itself; ( [ { < pair to ) ] } >). Brackets and quotes ( [ { ' \" $ already wrap via auto-close, so they're omitted here by default.",
        },
    }),
    vault: object({
        backupOnSave: {
            type: 'boolean',
            default: true,
            doc: 'Take a git snapshot after every save.',
        },
    }),
    // Where pasted/dropped attachments (images, PDFs, audio, video) are saved, and what
    // happens when you drag a file in from outside the vault. Embeds always RESOLVE by
    // filename (like wikilinks), so `folder` only sets where NEW files land — moving an
    // attachment later never breaks its `![[name]]` embed.
    attachments: object({
        folder: {
            type: 'string',
            default: 'attachments',
            doc: 'Folder for new pasted/dropped attachments (relative to the vault root). Created automatically if missing; "" = vault root, "." = the current note\'s folder.',
        },
        onDrop: {
            type: enumType(['copy', 'reference']),
            default: 'copy',
            doc: "Dragging a file in from outside the vault: copy it into the attachment folder (default, keeps the vault self-contained), or reference it in place (⌥-drop always references). Pasted clipboard images always copy in. Note: reference-in-place is best-effort in the browser build (the referenced file isn't in the vault, so the embed only resolves on desktop).",
        },
        naming: {
            type: 'string',
            default: 'Pasted image {timestamp}',
            doc: 'Filename for pasted clipboard images (the extension is added automatically). {timestamp} → a sortable date-time stamp; name collisions get a numeric suffix.',
        },
    }),
    calendar: object({
        // defaultView enum is coupled to DefaultView in app/src/calendar/types.ts.
        defaultView: {
            type: enumType(CALENDAR_DEFAULT_VIEWS),
            default: 'auto',
            doc: 'Grid a calendar opens on. auto picks day, 3 day or week from the calendar\'s width when it opens; a grid name always opens on that grid.',
        },
        weekStartsOnMonday: {
            type: 'boolean',
            default: true,
            doc: 'Start the week on Monday.',
        },
        militaryTime: {
            type: 'boolean',
            default: false,
            doc: 'Use 24-hour time.',
        },
        monthCellMinHeight: {
            type: 'number',
            default: 80,
            min: 50,
            max: 160,
            doc: 'Minimum height of a day cell in month view (px).',
        },
        timeGutterWidth: {
            type: 'number',
            default: 50,
            min: 40,
            max: 80,
            doc: 'Width of the hour-label gutter in week/day views (px).',
        },
        defaultCategoryColor: {
            type: 'string',
            default: CATEGORY_SWATCHES.blue,
            doc: 'Default color for a newly created event category (hex).',
        },
    }),
    // Two-way Google Calendar sync — CONNECTION-LEVEL config shared by every synced calendar.
    // NON-SECRET operational config only — the OAuth client credentials + tokens live OUTSIDE
    // the vault (~/.bismuth/gcal), never in settings.yaml or git. Connect via the "Connect
    // Google Calendar…" command; the single OAuth scope is calendar.events (read+write events
    // only; no Gmail/Drive/contacts access). WHICH calendar base syncs with WHICH Google
    // calendar is now PER-CALENDAR: each calendar base declares `googleCalendarSync` +
    // `googleCalendarId` in its own frontmatter (set from the calendar's settings panel), so a
    // vault can have several calendars each synced with a different Google calendar. The
    // `enabled`/`calendarId`/`basePath` keys below are LEGACY — kept only so an existing single
    // mapping keeps working and migrates onto its base's per-calendar keys.
    googleCalendar: object({
        enabled: {
            type: 'boolean',
            default: false,
            doc: "LEGACY (now per-calendar): the old global on/off switch. Still honored as a migration fallback for the base named by `basePath` — new calendars use each base's own `googleCalendarSync` frontmatter key.",
        },
        calendarId: {
            type: 'string',
            default: 'primary',
            doc: 'LEGACY (now per-calendar): the old global Google calendar id. Still honored for the base named by `basePath`; new calendars set `googleCalendarId` in their own frontmatter.',
        },
        basePath: {
            type: 'string',
            default: '',
            doc: "LEGACY (now per-calendar): the old global 'which calendar base to sync'. Kept as a migration pointer; new setups enable sync per calendar in that calendar's settings instead.",
        },
        conflictPolicy: {
            type: enumType(['lastWriteWins', 'googleWins', 'bismuthWins']),
            default: 'lastWriteWins',
            doc: 'How to resolve an event changed on BOTH sides since the last sync: lastWriteWins (newest edit wins) // googleWins // bismuthWins. Applies to every synced calendar.',
        },
        syncIntervalMinutes: {
            type: 'number',
            default: 15,
            min: 1,
            max: 1440,
            doc: 'Auto-sync cadence in minutes for every synced calendar (manual sync is always available).',
        },
        timeZone: {
            type: 'string',
            default: '',
            doc: 'IANA timezone applied to naive (untimed) events when pushing to Google (blank = system timezone).',
        },
    }),
    ui: object({
        // Vertical tab rail: hide the horizontal top strip and show the open tabs as a narrow
        // icon rail on the RIGHT edge of the app, which expands to reveal full names on hover.
        // Off = the classic horizontal tab bar. Toggled via the `.has-rail` layout class in App.tsx.
        paletteTopOffset: {
            type: 'string',
            default: 'auto',
            doc: 'How far down the window the command palette and the pickers built like it open: a length in px, vh or % of its height (12vh, 80px), at most 40vh. auto = the middle of the window.',
        },
        paneDividerWidth: {
            type: 'number',
            default: 5,
            min: 3,
            max: 12,
            doc: 'Grab width of the divider between split panes (px). The visible line is always the 1px app border; this is the invisible strip around it you can drag.',
        },
        cardGridMinWidth: {
            type: 'number',
            default: 220,
            min: 150,
            max: 360,
            doc: 'Minimum card width in the Bases cards view (px).',
        },
        kanbanColumnMinWidth: {
            type: 'number',
            default: 248,
            min: 180,
            max: 360,
            doc: 'Minimum Bases kanban column width (px).',
        },
        kanbanColumnMaxWidth: {
            type: 'number',
            default: 288,
            min: 220,
            max: 420,
            doc: 'Maximum Bases kanban column width (px).',
        },
        mapMinHeight: {
            type: 'number',
            default: 480,
            min: 300,
            max: 800,
            doc: 'Minimum height of the Bases map view (px).',
        },
        tableMinColWidth: {
            type: 'number',
            default: 60,
            min: 30,
            max: 150,
            doc: 'Minimum column width when resizing a Bases table (px).',
        },
    }),
    layout: object({
        sidebarSide: {
            type: enumType(['left', 'right']),
            default: 'left',
            doc: 'Which window edge the sidebar sits on. When the tab rail is on the same side, the sidebar is outermost and the rail sits between it and the editor.',
        },
        tabRailSide: {
            type: enumType(['left', 'right']),
            default: 'right',
            doc: 'Which window edge the vertical tab rail sits on. When the sidebar is on the same side, the rail sits between the sidebar and the editor.',
        },
        sidebar: {
            type: { kind: 'list', item: enumType([...SIDEBAR_SECTIONS]) },
            default: ['toolbar', 'files', 'graph'],
            doc: 'The sidebar sections from top to bottom (toolbar, files, graph); leave an id out to hide that section. Leaving out graph removes the docked mini graph while a note is open.',
        },
        statusBar: {
            type: 'boolean',
            default: true,
            doc: 'Show the status bar along the bottom edge of the window.',
        },
        closeTabsAfterDays: {
            type: 'number',
            default: 0,
            min: 0,
            max: 365,
            doc: 'Close a tab once you have not looked at it for this many days. 0 (the default) never closes one. A pinned tab, a terminal, a chat that is replying and a tab with unsaved text always stay. A message says what closed, with undo, and "Reopen closed tab" brings them back too.',
        },
    }),
    server: object({
        fileWatchDebounceMs: {
            type: 'number',
            default: 250,
            min: 50,
            max: 2000,
            doc: 'Coalesce rapid file changes for this long before rebuilding caches (ms).',
        },
        sseHeartbeatMs: {
            type: 'number',
            default: 5000,
            min: 1000,
            max: 30000,
            doc: 'Keepalive ping interval for the live-update stream (ms).',
        },
    }),
    // What holds for every agent at work in the vault: chats, terminals and the daemon (core/src/fullAuto.ts).
    agents: object({
        fullAuto: {
            type: 'boolean',
            default: false,
            doc: 'Let agents do anything without asking you. Off (the default): an agent asks first when a `bismuth` command of its would write outside the vault, or add, turn on, turn off or delete a background process, on a card in its chat or a page in the inbox. On: nothing asks and nothing waits. Notes hidden from AI stay hidden. Only you can turn it on, here in Bismuth or with `bismuth settings set`, and it counts on the computer where you did: an agent that writes it into the file changes nothing.',
        },
        lockSettings: {
            type: 'boolean',
            default: false,
            doc: 'Stop agents from changing your settings. Off (the default): a chat or the daemon can change any setting when you ask, except one that would show it what you hid. On: only you can. No agent can turn it off.',
        },
    }),
    // Daemon supervision. Bismuth reads/writes the daemon's shared state
    // files (device list + owner-device selection) under its home dir. The owner
    // device is the single source of truth in owner.json — NOT a setting here.
    daemon: object({
        enabled: {
            type: 'boolean',
            default: false,
            doc: "Master switch for this vault's daemon — the per-vault assistant that runs crons/processes in the background, injects this vault's memory into its Claude sessions, and shows the 3rd-brain graph mode + the daemon's own page. Off = dormant: state is preserved on disk and the .daemon folder is hidden. Set automatically from the first-run intro; toggle anytime. The daemon's NAME lives in its identity file (.daemon/identity.md frontmatter), not here.",
        },
        inboxRetentionDays: {
            type: 'number',
            default: 7,
            min: 1,
            max: 90,
            doc: "How long a resolved daemon-inbox page (sent/discarded/failed) stays listed before it's garbage-collected (days). GC runs opportunistically whenever the inbox is read — no separate cron or ticker.",
        },
        keepLogs: {
            type: 'boolean',
            default: false,
            doc: "Keep every daemon log for good, for debugging and improving the daemon. On: the activity log (.daemon/logs/activity-*.jsonl) is never pruned, and after every turn each Claude daemon session's full transcript is copied to .daemon/logs/sessions/<session id>.jsonl, where Claude Code's own 30-day cleanup cannot reach it. Off is the default: activity older than 30 days is deleted and transcripts live only in ~/.claude/projects.",
        },
        notifications: {
            type: 'boolean',
            default: false,
            doc: "Show a desktop notification when the daemon files an inbox page, and for crons marked `notify: true`. On macOS it shows Bismuth's name and icon once the installed app has launched; allow Bismuth in System Settings → Notifications. Off is the default: the daemon posts no desktop notifications for this vault; the inbox in the app is unchanged.",
        },
        openNewPages: {
            type: 'boolean',
            default: false,
            doc: 'Open a new inbox page in the app as soon as it arrives. Each page opens itself once, in its own tab, and only the newest when several arrive together; while you are typing or drawing it waits for you to pause. Off is the default: a new page waits in the inbox until you open it.',
        },
        saveSessions: {
            type: 'boolean',
            default: false,
            doc: 'Learn from chats while they happen: each run of the hourly dream reads what is new in the Claude Code chats held in this vault, in the app or in a terminal, and keeps the facts as memory notes. The text goes to the AI the daemon runs on and counts toward its usage limit. Private chats, chats hidden from the daemon, chats that hold a hidden note and chats held with a local model are left out. What was said while this was off is never read. Off is the default.',
        },
        backend: {
            type: enumType(DAEMON_BACKEND_IDS),
            default: DEFAULT_BACKEND,
            doc: 'Which agent CLI runs this vault\'s daemon brain (unattended, resumable, headless): "claude" (default) or "codex". This is a REQUEST, not a guarantee: in a vault with a hidden or chat-only note, "codex" runs only when its sandbox passes the check at the start of the run, and otherwise that run goes to Claude and says why.',
        },
        inheritUserMcp: {
            type: 'boolean',
            default: false,
            doc: "Let this vault's daemon sessions use the MCP servers and plugins installed for your own `claude` CLI (user scope: ~/.claude.json servers + ~/.claude/settings.json plugins), on top of the always-present vault-targeted `bismuth` server. Off by default because a cron runs UNATTENDED with permissions bypassed and no confirmation prompt — turning this on hands it every tool those servers expose. Project- and local-scope settings are never loaded regardless: the session's cwd is the vault root, so a `.mcp.json` sitting in your notes would otherwise auto-execute.",
        },
        email: object({
            enabled: {
                type: 'boolean',
                default: false,
                doc: "Bridge this vault's daemon inbox to email: each new inbox page is emailed to you, a reply whose first line names a button presses it (lines under it replace the draft first), and the result is mailed back in the same thread. Needs the mail account in ~/.bismuth/email.json (bismuth daemon email init) and daemon.enabled. Only the owner device sends and reads mail.",
            },
            address: {
                type: 'string',
                default: '',
                doc: 'The address that turns a fresh email into a new inbox page for this vault, e.g. you+bismuth@gmail.com. Only mail from the account owner (the `to` address in ~/.bismuth/email.json) counts, and the page still waits for your reply or click before the daemon acts on it. Empty: only replies to inbox-page emails are read.',
            },
        }),
        recall: object({
            enabled: {
                type: 'boolean',
                default: false,
                doc: "Master switch for every AUTOMATIC memory injection into agent sessions — the prompt-time recall, mid-turn recall, session-start memory and subagent memory. Off is the default: agents only see memory they ask for through the remember/recall/forget tools. Requires daemon.enabled (the 3rd brain is off without it). Cost when on: a small keyword lookup per prompt; the heavier cost is the mid-turn switch below.",
            },
            midTurn: {
                type: 'boolean',
                default: false,
                doc: 'Run one memory recall per agent tool batch (between tool calls, inside a long turn), not only when you send a prompt. Cost: one extra lookup for each batch of tool calls an agent makes, so a long agentic turn does that many extra recalls. Off is the default: memory is recalled at the prompt only. Has no effect when recall.enabled is off.',
            },
            files: {
                type: 'boolean',
                default: true,
                doc: 'Also inject the vault notes, PDFs and described images that match a prompt or a subagent task by meaning, under a "# Vault files" heading. Needs recall.enabled and embeddings.enabled; files hidden from the session stay out.',
            },
            chats: {
                type: 'boolean',
                default: true,
                doc: 'Also inject one-line pointers to past chats in this vault that match a prompt or a subagent task by meaning, under a "# Past chats" heading. Needs recall.enabled and embeddings.enabled; the current chat and chats hidden from the session stay out.',
            },
            docs: {
                type: 'boolean',
                default: true,
                doc: 'Also inject one-line pointers to the Bismuth documentation pages that match a prompt or a subagent task by meaning, under a "# Bismuth docs" heading. Needs recall.enabled and embeddings.enabled.',
            },
        }),
    }),
    // Meaning-based (embedding) search, for memory recall and vault-note search alike. Top level
    // because it is not a daemon feature: the vault's own note search reads it too.
    embeddings: object({
        enabled: {
            type: 'boolean',
            default: false,
            doc: 'Use embedding (meaning-based) search in memory recall and in vault-note search. Cost: on first use core starts a separate helper process holding a ~35MB embedding model (about 260-280MB of RAM while it runs, exits after 10 minutes idle, which returns all of that memory); the first pass over a large vault takes minutes of CPU while it embeds. Off = keyword-only recall and search, and the helper is never started.',
        },
        describeImages: {
            type: 'boolean',
            default: false,
            doc: "Have Claude (Haiku, through your own claude login), or your local model when localModel is on, write a description of each new or changed vault image into the image's companion note, so the image is found by semantic search and by recall. Cost: one short Claude request per image added or changed; images hidden from the daemon are never sent. Needs embeddings.enabled.",
        },
    }),
    // Transcription of images and PDFs: the reader's text mode, books and `bismuth transcribe`
    // (core/src/transcribe.ts).
    transcription: object({
        auto: {
            type: 'boolean',
            default: true,
            doc: 'The reader transcribes every page that has no text, on its own, as soon as a book opens or gains pages, or a file opens in text mode (off = only when you press the transcribe button).',
        },
        engine: {
            type: enumType(['auto', 'on-device', 'marker', 'ai']),
            default: 'auto',
            doc: 'Which transcriber reads a page: "on-device" (macOS text recognition, free and fast, garbles math), "marker" (Marker on this machine, slower, writes math as LaTeX), "ai" (one turn on an agent backend that reads images), or "auto" (the default: on-device first, then math pages are re-read with marker as transcription.math says, and other pages it reads poorly with ai).',
        },
        math: {
            type: enumType(['ask', 'careful', 'fast', 'ai']),
            default: 'ask',
            doc: 'What auto does with a page that looks like math: "ask" (the default: the reader asks; the CLI and agents read it carefully), "careful" (re-read it with marker, or ai where marker is missing; about 15 s a page), "ai" (re-read it with ai, one turn a page), or "fast" (keep the on-device text).',
        },
        provider: {
            type: enumType(CHAT_PROVIDER_IDS),
            default: AUTO_PROVIDER,
            doc: 'Agent backend that runs ai transcription: "auto" (the default) follows chat.provider; or name one backend. The backend must be installed and read images.',
        },
        model: {
            type: 'string',
            default: '',
            doc: "Model the ai transcriber asks the backend for. Empty (the default) uses the backend's own default model.",
        },
    }),
    // Merging a newer version of a PDF in: the page sorter's `merge a new version` and
    // `bismuth pdf merge` (core/src/pdfMerge.ts).
    pdfMerge: object({
        method: {
            type: enumType([...MERGE_METHODS]),
            default: 'algorithm',
            doc: 'What matches the pages when a newer version of a PDF is merged in: "algorithm" (the default: compares how the ink of the pages lines up, on this machine), or "ai" (an agent backend reads the pages of both versions, which also finds pages that moved or were left out; it sends the page images to that backend). This is the default: the `merge by` row of a PDF\'s display panel gives that PDF its own, and `bismuth pdf merge --method` picks one for a single run.',
        },
        provider: {
            type: enumType(CHAT_PROVIDER_IDS),
            default: AUTO_PROVIDER,
            doc: 'Agent backend that matches pages when the method is "ai": "auto" (the default) follows chat.provider; or name one backend. The backend must be installed and read images.',
        },
        model: {
            type: 'string',
            default: '',
            doc: "Model the ai page matcher asks the backend for. Empty (the default) uses the backend's own default model.",
        },
    }),
    // Dictation: speech typed into a note, turned into words on this machine (core/src/voice/).
    voice: object({
        language: {
            type: 'string',
            default: 'auto',
            doc: 'Language you dictate in: "auto" (the default: the speech model listens to each phrase and picks) or a two-letter code such as "en", "es" or "de". A code is more accurate, above all for short phrases. An unknown code makes dictation fail with a message naming it.',
        },
    }),
    // The reader: books, and images and PDFs opened in text mode (app/src/bases/BookView.tsx).
    reader: object({
        textScale: {
            type: 'number',
            default: 1,
            min: 0.8,
            max: 1.75,
            doc: "Text mode's type size, as a multiple of the size the page's width picks (1). The display panel's `A-` and `A+` step it; the pages reflow to it.",
        },
    }),
    // Bismuth-app self-update. The bundled app can git-pull + rebuild + swap itself
    // (see core/src/selfUpdate.ts); by default that's manual via the update banner.
    app: object({
        openAtLogin: {
            type: 'boolean',
            default: false,
            doc: 'Open the Bismuth window when you log in to your Mac. Off (the default): logging in starts only the background daemon. A login item belongs to the machine, so the vault whose setting changed last decides. macOS only; turning Bismuth off in System Settings → Login Items wins over this setting.',
        },
        menuBarIcon: {
            type: 'boolean',
            default: true,
            doc: "Show the daemon's crystal in the menu bar (macOS) or the system tray (Windows, Linux). Clicking it opens a small panel to jot a thought. On macOS, closing the window then keeps Bismuth running behind the icon; Cmd+Q quits. Off removes the icon, and closing the last window quits.",
        },
    }),
    jot: object({
        note: {
            type: { kind: 'path', only: 'file' },
            default: 'Inbox',
            doc: 'The note Bismuth Jots adds each thought to, as a name, a wikilink or a path. Each thought becomes a bullet at its end; the note is created when missing. Not used while `separateNotes` is on.',
        },
        dateTime: {
            type: 'boolean',
            default: true,
            doc: 'Bismuth Jots saves the date and time with each jot: at the start of its bullet, or as the `created` property of its own note. Off saves the words alone. Jots already saved stay as they are.',
        },
        separateNotes: {
            type: 'boolean',
            default: false,
            doc: 'Bismuth Jots saves each jot as its own note in `folder`, named after its first line, instead of a bullet in `note`.',
        },
        folder: {
            type: { kind: 'path', only: 'dir' },
            default: 'Jots',
            doc: 'Vault folder where Bismuth Jots puts the notes while `separateNotes` is on. It is created when missing; empty saves them at the vault root.',
        },
    }),
    update: object({
        autoUpdate: {
            type: 'boolean',
            default: true,
            doc: 'Apply an available Bismuth update by itself, then relaunch after a few seconds of notice in the update banner, which has a cancel (off = update from the banner). Left out, a downloaded copy updates by itself and a build from source does not; set it to decide either way.',
        },
    }),
    chat: object({
        // Derived from the agent-backend catalog — no hand-maintained copy to drift from BACKEND_IDS.
        provider: {
            type: enumType(CHAT_PROVIDER_IDS),
            default: AUTO_PROVIDER,
            doc: CHAT_PROVIDER_DOC,
        },
        // Saved provider + model + effort combinations, picked from the chat's model dialog
        // (app/src/chat/ChatPresetList.tsx, above the connectors) — the dialog's `+ save` appends one, its `x`
        // removes one. Pure list rules: app/src/chat/chatPresets.ts.
        presets: {
            type: {
                kind: 'list',
                item: {
                    kind: 'object',
                    fields: {
                        name: {
                            type: 'string',
                            doc: 'What the preset is called in the model dialog.',
                        },
                        provider: {
                            type: enumType(CHAT_PROVIDER_IDS),
                            doc: 'Which chat connector the preset runs on.',
                        },
                        model: {
                            type: 'string',
                            doc: "The model id as the connector reports it. Empty = the connector's own default.",
                        },
                        effort: {
                            type: 'string',
                            doc: "Reasoning effort (low, medium, high, xhigh, max — whatever the model supports). Empty = the model's own default.",
                        },
                    },
                },
            },
            default: [],
            doc: 'Saved provider + model + effort combinations for chat and the daemon chat, applied from the model dialog. Picking one on another connector starts a new conversation, as switching connector always does.',
        },
        // Where the Mod+K quick ask opens (app/src/quickAsk/quickAskLogic.ts windowPlacement /
        // popoverPlacement).
        quickAskPlacement: {
            type: enumType(['corner', 'center', 'caret']),
            default: 'corner',
            doc: 'Where the quick ask (Mod+K) opens: "corner" (the default) attached to the bottom-right corner of the window, on the status bar, growing upward; "center" where the command palette opens; "caret" beside the text cursor in a note, or at the top of any other pane.',
        },
        // Written by the chat header's MCP warning panel (`never show again`, app/src/chat/McpDownPanel.tsx);
        // pure rules in app/src/chat/mcpWarning.ts.
        mutedMcpServers: {
            type: { kind: 'list', item: 'string' },
            default: [],
            doc: "MCP server names the chat's `N mcp servers down` warning ignores. The warning panel's `never show again` adds every server that is down at the time; a server not listed here still raises the warning when it goes down. Remove a name to be warned about it again.",
        },
        // The notice at the model word (app/src/chat/ProviderUpdateNotice.tsx) and its check
        // (app/src/chat/providerNotice.ts).
        updateNotice: {
            type: 'boolean',
            default: true,
            doc: "Say beside the chat's model word when the ai tool the chat runs on (Claude Code, Codex, opencode…) is outdated. To know, a chat asks the npm registry, or GitHub for Goose and Hermes, for the newest version when it opens, at most every six hours, sending only the tool's name. Off = only the model dialog asks, while it is open.",
        },
        opencodeServers: {
            type: {
                kind: 'list',
                item: {
                    kind: 'object',
                    fields: {
                        id: {
                            type: 'string',
                            doc: 'The provider id Bismuth gives the server (`local-<name>`), minted on connect.',
                        },
                        name: {
                            type: 'string',
                            doc: 'What the server is called in the chat (LM Studio, Ollama…), taken from the route that answered.',
                        },
                        url: {
                            type: 'string',
                            doc: 'The server address, for example http://192.168.1.20:1234.',
                        },
                        apiKey: {
                            type: 'string',
                            secret: true,
                            doc: 'Bearer token for the server. Empty for the many local servers that ignore one.',
                        },
                    },
                },
            },
            default: [],
            doc: "Local model servers saved from the chat's provider manager, added to opencode chats as providers (never written to opencode's own config). `connect` in the manager adds one, the row's `[x]` removes it.",
        },
    }),
    // Open models through the EXISTING chat connectors (core/src/agentBackends/localModel.ts): any
    // OpenAI/Anthropic-compatible local server — LM Studio, Ollama, llama.cpp, vLLM. Applied at spawn
    // time through env/argv only, so the user's own CLI configs are never edited and only Bismuth's
    // chats go local. Which backends honor it is the catalog's `localModel` capability.
    localModel: object({
        enabled: {
            type: 'boolean',
            default: false,
            doc: "Run chats and the ai features on a local model server instead of each CLI's own account. Applies to Claude Code, Codex, opencode and Goose (other backends run as normal) from the next chat or turn. Never edits those CLIs' own config files.",
        },
        url: {
            type: 'string',
            default: 'http://localhost:1234',
            doc: "Base URL of the local model server, without /v1 — LM Studio is http://localhost:1234, Ollama is http://localhost:11434. Claude Code needs the server's Anthropic /v1/messages (LM Studio 0.4.1+, Ollama 0.14+); Codex needs /v1/responses (LM Studio 0.3.29+, Ollama 0.13.3+); opencode and Goose use /v1/chat/completions.",
        },
        model: {
            type: 'string',
            default: '',
            doc: 'Model id to run, as the server lists it at /v1/models (e.g. "qwen/qwen3-coder-30b" or "gpt-oss:20b"). Empty = the first model the server lists. Pick a model that supports tool calling, with a 25k+ context window.',
        },
        apiKey: {
            type: 'string',
            secret: true,
            default: '',
            doc: 'Sent as a bearer token when set. Most local servers ignore it; LM Studio needs it only when its server authentication is on.',
        },
    }),
    // Multi-CLI MCP registration (core/src/agentBackends/mcpRegistrars.ts): which OTHER agent CLIs,
    // besides Claude Code (which always auto-registers on boot via bismuthInstall.ts), also get
    // Bismuth's stdio MCP server (docs + bismuth CLI + memory tools) written into their own global
    // config. Deliberately opt-in and empty by default — writing into a user's Codex/Cline/OpenClaw/
    // Gemini/Qwen/Copilot/Amp/Droid/Crush/Goose config uninvited is intrusive in a way `claude mcp
    // add` isn't for a Claude-first app. Register via `bismuth install --mcp <cli>` (or `--mcp
    // all`); this setting just records the user's chosen set for a future UI toggle to read/write.
    mcp: object({
        registerWith: {
            type: { kind: 'list', item: 'string' },
            default: [],
            doc: 'Additional agent CLIs (besides Claude Code, which always auto-registers) to register Bismuth\'s MCP server with, e.g. ["codex", "gemini"] — so those CLIs get Bismuth\'s docs/CLI/memory tools. Registrar ids: codex, cline, openclaw, gemini, qwen, copilot, amp, droid, crush, goose. Listing a CLI here IS the opt-in: registration runs on the next app start (and on demand via `bismuth install --mcp <cli>` / `--mcp all`). Empty by default, so Bismuth never writes into another CLI\'s config uninvited. Registration is idempotent and never clobbers an entry it didn\'t write.',
        },
    }),
    // OpenAI Codex-specific opt-ins (core/src/agentBackends/agentsMd.ts + codexHooks.ts). Codex has no
    // system-prompt flag and no PATH-shim hook mechanism — AGENTS.md and a project-scoped
    // .codex/hooks.json are its OWN designed channels for memory + session telemetry (the daemon's
    // persona travels separately, via `developer_instructions`), but both mean
    // writing into files the user may hand-edit, so — same precedent as mcp.registerWith — both
    // default off and are opt-in.
    codex: object({
        writeAgentsMd: {
            type: 'boolean',
            default: false,
            doc: "Let Bismuth write/refresh a managed block in this vault's AGENTS.md with a short persona/memory note for the Codex CLI (`codex exec` has no system-prompt flag — AGENTS.md is Codex's own designed channel for this, and Cursor/Amp/Droid share the same convention). Optional: the daemon's persona reaches a Codex brain regardless, through `developer_instructions`. The block is delimited by markers and never touches surrounding prose; off by default because writing into a file you may hand-edit is opt-in.",
        },
        installRelayHooks: {
            type: 'boolean',
            default: false,
            doc: "Let Bismuth write a project-scoped .codex/hooks.json (+ its small reporting script) into this vault so a Codex session run in a Bismuth terminal tab or chat reports its lifecycle into Bismuth's in-process relay registry — the same role Claude Code's relay plugin plays. Off by default: writing into the vault is opt-in.",
        },
    }),
    srs: object({
        desiredRetention: {
            type: 'number',
            default: 0.9,
            min: 0.7,
            max: 0.97,
            doc: 'The chance of recall a card comes back at. Higher means shorter intervals and more reviews.',
        },
    }),
    templates: object({
        folder: {
            type: { kind: 'path', only: 'dir' },
            default: 'Templates',
            doc: 'Vault folder holding template .md files. Option+T inserts one at the cursor.',
        },
        // Mirrors dailyNotes[].template: a `path`/`scope:"templates"` pointer to a template .md,
        // expanded via the same {{...}} engine (core/src/templates.ts) and applied by
        // core/src/newNoteTemplate.ts. Empty (the default) = no template — a brand-new note is
        // created empty exactly as before this setting existed.
        newNote: {
            type: { kind: 'path', scope: 'templates' },
            default: '',
            doc: 'Vault path to a template .md used to pre-fill a brand-new note (the New Note command and the file-tree "New File" action). Empty = no template (plain empty note).',
        },
    }),
    clip: object({
        folder: {
            type: { kind: 'path', only: 'dir' },
            default: 'clippings',
            doc: 'Vault folder where saved web pages go. Empty saves them at the vault root.',
        },
        images: {
            type: enumType(['link', 'download']),
            default: 'link',
            doc: "A saved web page's pictures: link leaves them on the web, so they need a connection and go when the site removes them; download saves each into the attachments folder, so the note keeps them.",
        },
    }),
    // The vault-wide property registry. Free-form `{name: typeString}`, validated
    // leniently by registry.loadRegistry — seeded empty on first launch.
    properties: {
        type: { kind: 'object', fields: {} },
        doc: 'Vault property registry: map each frontmatter key to a type.',
    },
    // Named property schemas. Free-form `{name: {key: typeString}}`, each value parsed like
    // `properties:` by core/src/schema/namedSchemas.ts loadSchemaSet.
    schemas: {
        type: { kind: 'object', fields: {} },
        doc: 'Named property schemas: map a schema name to a property→type map. Bind one to a folder with folderSchemas, or to a note with `schema: <name>` in its frontmatter.',
    },
    // Per-folder schema bindings. Free-form `{folderPath: name | [names]}`; every note under the
    // folder (at any depth) follows the named schemas.
    folderSchemas: {
        type: { kind: 'object', fields: {} },
        doc: 'Per-folder property schemas: map a folder path to a schema name (or a list). Every note under the folder follows it.',
    },
    // Per-folder icons. Free-form `{folderPath: iconName}` (folders have no
    // frontmatter), seeded empty and written via POST /folder-icon.
    folderIcons: {
        type: { kind: 'object', fields: {} },
        doc: 'Per-folder icons: map a folder path to a Phosphor icon name or emoji.',
    },
    // Themes of files that hold no properties (a sheet, a drawing, a code file). Free-form
    // `{path: themeName}`, seeded empty and written via POST /file-theme.
    fileThemes: {
        type: { kind: 'object', fields: {} },
        doc: 'Themes of files with no properties, such as sheets and drawings: map a file path to a built-in or custom theme name. That file shows in it, and the rest of the app keeps appearance.theme. A note or base has a theme property instead.',
    },
    // Per-folder visibility (folders have no frontmatter). Free-form
    // `{folderPath: "chat-only"|"hidden"}`, seeded empty and written via
    // POST /folder-visibility. Nearest-ancestor-wins; see core/src/visibility.ts.
    folderVisibility: {
        type: { kind: 'object', fields: {} },
        doc: 'Per-folder AI visibility: map a folder path to "chat-only" or "hidden" (restricts the daemon + in-app chat, not you).',
    },
    // Per-chat visibility (a chat log has no frontmatter). Free-form `{sessionId: level}` plus a
    // `default` key every chat without its own level inherits, written via POST /chat/visibility.
    // See memory/src/chatVisibility.ts.
    chatVisibility: {
        type: { kind: 'object', fields: {} },
        doc: 'Per-chat AI visibility: map a past chat\'s session id to "all", "chat-only" or "hidden"; the "default" key sets the level of every chat without its own (restricts the daemon + in-app chat, not you).',
    },
    // Which personal mods (.mods/<id>/) are switched on: `{modId: boolean}`. An absent id is off;
    // an id naming no mod is ignored. See core/src/mods/.
    mods: {
        type: { kind: 'object', fields: {}, values: 'boolean' },
        default: {},
        doc: 'Which mods are switched on: map a mod id to true or false. A mod not listed is off.',
    },
    // Sidebar header bar buttons, in order. Each runs a command-palette command.
    // Seeded with the three built-ins so a fresh install is unchanged.
    toolbar: {
        type: {
            kind: 'list',
            item: {
                kind: 'object',
                fields: {
                    command: {
                        type: {
                            kind: 'enum',
                            values: COMMAND_IDS,
                            allowPrefixes: ['daily-note:', 'mod:'],
                        },
                        doc: 'Which command this button runs (a catalog id, daily-note:<id> or mod:<mod>:<command>). Use command: OR commands:, not both.',
                    },
                    commands: {
                        type: {
                            kind: 'list',
                            item: {
                                kind: 'enum',
                                values: COMMAND_IDS,
                                allowPrefixes: ['daily-note:', 'mod:'],
                            },
                        },
                        doc: 'Fallback list of commands (alternative to command: field): the button runs the first one that resolves. Use command: OR commands:, not both.',
                    },
                    icon: {
                        type: 'icon',
                        doc: 'Phosphor icon name (e.g. "FilePlus") or an emoji shown on the button.',
                    },
                    tooltip: {
                        type: 'string',
                        doc: "Optional hover text (defaults to the command's label).",
                    },
                },
            },
        },
        default: [
            { command: 'create-menu', icon: 'Plus' },
            { command: 'search', icon: 'Search' },
            // The daemon inbox lives here by default (hidden while the daemon is off; carries a
            // due-count badge — see App.tsx's toolbar render). Removable/movable like any button.
            { command: 'open-inbox', icon: 'Inbox' },
        ],
        doc: 'Buttons in the sidebar header bar, in order. Each runs a command-palette command.',
    },
    // The TAB-BAR action buttons (right of the tab strip) — same item shape and rendering as
    // `toolbar`, so both bars are configured the same way. Defaults match what used to be
    // hardcoded (new tab + terminal) plus a new chat between them.
    tabBar: {
        type: {
            kind: 'list',
            item: {
                kind: 'object',
                fields: {
                    command: {
                        type: {
                            kind: 'enum',
                            values: COMMAND_IDS,
                            allowPrefixes: ['daily-note:', 'mod:'],
                        },
                        doc: 'Which command this button runs (a catalog id, daily-note:<id> or mod:<mod>:<command>). Use command: OR commands:, not both.',
                    },
                    commands: {
                        type: {
                            kind: 'list',
                            item: {
                                kind: 'enum',
                                values: COMMAND_IDS,
                                allowPrefixes: ['daily-note:', 'mod:'],
                            },
                        },
                        doc: 'Fallback list of commands (alternative to command: field): the button runs the first one that resolves. Use command: OR commands:, not both.',
                    },
                    icon: {
                        type: 'icon',
                        doc: 'Phosphor icon name (e.g. "FilePlus") or an emoji shown on the button.',
                    },
                    tooltip: {
                        type: 'string',
                        doc: "Optional hover text (defaults to the command's label).",
                    },
                },
            },
        },
        default: [
            { command: 'new-tab', icon: 'SquarePlus' },
            { command: 'new-chat', icon: 'MessageSquare' },
            { command: 'terminal', icon: 'SquareTerminal' },
        ],
        doc: 'Buttons in the tab rail toolbar, in order. Same shape as `toolbar`.',
    },
    statusBar: {
        type: {
            kind: 'list',
            item: {
                kind: 'object',
                fields: {
                    builtin: {
                        type: enumType([...STATUS_BUILTINS]),
                        doc: 'A built-in readout: location (focused file path), connection (shown only while disconnected), running (what the app is doing in the background), inbox, daemon. Use ONE of builtin:, text:, query:, run:.',
                    },
                    text: {
                        type: 'string',
                        doc: 'Text with {tokens}: {files} {notes} {folders} {tags} {tasks.open} {tasks.done} {tasks.due} {tasks.overdue} {date}, plus {count} with query: and {output} with run:. e.g. "files: {files}".',
                    },
                    query: {
                        type: {
                            kind: 'object',
                            fields: {
                                source: {
                                    type: enumType([...STATUS_QUERY_SOURCES]),
                                    doc: 'notes, files (every file the sidebar lists: notes, images, PDFs, drawings, sheets, bases), tasks, or base.',
                                },
                                ref: {
                                    type: 'string',
                                    doc: 'A base as "[[Name]]" — the base to count (source: base), or the base whose notes to scope to (notes/files/tasks).',
                                },
                                where: {
                                    type: 'string',
                                    doc: 'A Bases filter expression, e.g. status == "reading" or due <= today().',
                                },
                            },
                        },
                        doc: 'Count rows from the vault; the number is {count} (shown alone when text: is omitted).',
                    },
                    run: {
                        type: 'string',
                        doc: 'A shell command, run in the vault folder; its first output line is {output}. Runs only after you click [ allow ] in the bar, once per command per machine.',
                    },
                    every: {
                        type: 'number',
                        min: 5,
                        doc: 'Seconds between re-runs of run: (default 60).',
                    },
                    align: {
                        type: enumType(['left', 'right']),
                        doc: 'Which end of the bar (default right; location/connection default left).',
                    },
                    tone: {
                        type: enumType([...STATUS_TONES]),
                        doc: 'Text colour.',
                    },
                    command: {
                        type: {
                            kind: 'enum',
                            values: COMMAND_IDS,
                            allowPrefixes: ['daily-note:', 'mod:'],
                        },
                        doc: 'A command to run when the segment is clicked.',
                    },
                    show: {
                        type: 'boolean',
                        doc: 'false leaves the item out of the bar (default true). The running readout shows unless an item turns it off this way.',
                    },
                    tooltip: { type: 'string', doc: 'Hover text.' },
                    icon: {
                        type: 'icon',
                        doc: 'Phosphor icon name or emoji shown before the text.',
                    },
                },
            },
        },
        default: DEFAULT_STATUS_BAR,
        doc: 'The bottom status bar, in order. Each item is a built-in readout, a {token} template, a query count, or a shell command. See docs/settings/status-bar.md.',
    },
    homePage: {
        type: { kind: 'path', only: 'file', pages: HOME_PAGES },
        default: '',
        doc: 'What a new tab (Cmd+T), first launch and closing the last tab open: a file, or a page by name (graph, inbox, crons, services, daemon-log, templates, mods, feedback). Empty = the knowledge graph.',
    },
    // Daily-note types. Each registers a `daily-note:<id>` command (see core/commands)
    // that you reference from `toolbar` to get a button. Pressing it opens today's note
    // for that type, creating it from `template` the first time. Top-level list, read
    // via readDailyNotesFrom (mirrors toolbar/folderIcons).
    dailyNotes: {
        type: {
            kind: 'list',
            item: {
                kind: 'object',
                fields: {
                    id: {
                        type: 'string',
                        doc: 'Stable id; forms the command id daily-note:<id>.',
                    },
                    label: {
                        type: 'string',
                        doc: 'Command-palette label and default button tooltip.',
                    },
                    icon: {
                        type: 'icon',
                        doc: 'Phosphor icon name (e.g. "BookOpen") or an emoji.',
                    },
                    folder: {
                        type: { kind: 'path', only: 'dir' },
                        doc: 'Vault folder for entries ("" = vault root).',
                    },
                    fileName: {
                        type: 'string',
                        doc: 'Filename via {{...}} tokens, no .md. e.g. {{date}} journal.',
                    },
                    template: {
                        type: { kind: 'path', scope: 'templates' },
                        doc: 'Vault path to a template .md to pre-fill the note (optional).',
                    },
                },
            },
        },
        default: [
            {
                id: 'journal',
                label: 'Journal',
                icon: 'BookOpen',
                folder: 'Journal',
                fileName: '{{date}} journal',
                template: 'Templates/Journal.md',
            },
        ],
        doc: 'Daily-note types. Each adds a daily-note:<id> command you can put on the toolbar.',
    },
    // Global keyboard shortcuts — placed LAST so it sits at the end of a fresh
    // settings.yaml. One key per app-level action; the value is a `keybind` combo
    // string (e.g. "Mod+P" — Mod = Cmd on macOS / Ctrl elsewhere). Comma-separate
    // alternatives ("Mod+`, Mod+J"). The `keybind` type drives the smart, order-free
    // shortcut autocomplete + "record shortcut" option (app/src/editor/settingsComplete).
    // Defaults equal the previously hardcoded combos; fields derive from KEYBINDING_CATALOG.
    keybindings: object(keybindingFields),
}

/** Recursively materialize the `default` of every leaf into a plain nested object. */
function deriveDefaults(schema: Schema): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(schema)) {
        if (typeof entry.type === 'object' && entry.type.kind === 'object') {
            out[key] = deriveDefaults(entry.type.fields)
        } else if (entry.default !== undefined) {
            out[key] = entry.default
        }
    }
    return out
}

// AppSettings is the structural shape the frontend store consumes; deriving it
// from the schema keeps it in lockstep with the documented defaults.
export type AppSettings = ReturnType<typeof deriveDefaults>

export const DEFAULTS: AppSettings = deriveDefaults(SETTINGS_SCHEMA)
