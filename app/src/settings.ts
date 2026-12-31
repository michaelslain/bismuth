// app/src/settings.ts
// The single source of user-configurable settings. Defaults equal today's
// hardcoded values, so a fresh install behaves exactly as before. The store is
// seeded SYNCHRONOUSLY from DEFAULTS (no white-screen on first paint), then
// hydrated from the vault's settings.yaml via GET /settings and persisted back
// by PATCHing only the keys that changed (POST /set-setting), so the backend can
// merge each change in place without clobbering comments, the property registry,
// or unknown keys. DEFAULTS is imported from the spine
// (core/src/schema/settingsSchema.ts) so the synchronous seed can never drift
// from the file the backend writes (single source of truth).
import { createStore, reconcile } from 'solid-js/store'
import { createEffect, createRoot, createSignal, type Accessor } from 'solid-js'
import { parse, stringify } from 'yaml'
import { api } from './api'
import { readCache, writeCache } from './viewCache'
import { diffLeaves, snapshotSettings } from './settingsDiff'
import saveChanges from './saveSettings'
import { forCommand, settingWriters } from './outsideCommand'
import { SETTINGS_FILE } from './tabIds'
import {
    DEFAULTS,
    type AppSettings as SpineSettings,
} from '../../core/src/schema/settingsSchema'
import type { KeybindingId } from '../../core/src/keybindings'
import { isSettingsPath } from '../../core/src/changeClassifier'
import { isThemePath } from '../../core/src/theme/customTheme'
import { THEMES, DEFAULT_THEME } from './themes'
import type { ChatPreset } from './chat/chatPresets'

// The structural shape the frontend store consumes. Mirrors the spine's
// SETTINGS_SCHEMA leaf-by-leaf (the spine's derived AppSettings is loosely typed
// as Record<string, unknown>; this precise interface keeps the ~5 consumers —
// App.tsx / Editor.tsx / GraphView.tsx / Terminal.tsx — typed). DEFAULTS below
// is the spine object cast to this shape, so there is still ONE DEFAULTS.
export interface Settings {
    appearance: {
        tokens: Record<string, string> // design-token overrides present in .settings (legacy keys folded in)
        // Centralized theme tokens (the 5 groups everything derives from).
        // Bismuth color theme name — selects all colors; see app/src/themes.ts. The app
        // is dark-only. There are no per-color override keys in the initial release.
        theme: string
        icon: string // app logo mark name (app/scripts/logoMarks.ts MARK_NAMES)
        uiFont: string // key into FONT_STACKS, MONO_FONTS only — chrome + in-note mono constructs
        proseFont: string // key into FONT_STACKS, PROSE_FONTS — note prose + chat message bodies
        textSize: number // percent
        editorFontSize: number // px
        sidebarWidth: number // px
        sidebarGraphHeight: number // px
        tabRailWidth: number // px
        pdfBookmarksWidth: number // px
        uiFontSize: number // px
        monoScale: number // optical-size multiplier for Monaspace (mono UI/code)
        iconSize: number // px
        cursorWidth: number // px — the one text cursor, everywhere
        cursorGlideMs: number // ms
        cursorBlinkSeconds: number // s
        transparentMode: boolean // the desktop shows through the window (desktop app)
        transparency: number // percent let through
        transparencyBlur: number // px
        pdfDarkMode: boolean // default PDF dark mode; each PDF's sidecar `dark` flag wins
    }
    graph: {
        spin: boolean
        showFps: boolean // show the FPS counter on the graph
        spinSpeed: number // radians/frame
        // viewMode (2D/3D) is intentionally NOT here — it's a transient per-window UI toggle
        // (localStorage) in GraphView.tsx, not a persisted setting. See settingsSchema.ts.
        showGraphLabels: boolean // master toggle for in-scene labels
        graphLabelHubCount: number // number of top-degree nodes that always get a label (0..30)
        mapDefaultZoom: number // default zoom for the Bases map view
        refreshDebounceMs: number // ms before rebuilding the graph after edits
        backgroundNoise: boolean // faint ASCII noise texture under the graph field; off by default
        gradient: boolean // phosphor glow + edge vignette behind the graph field; off by default
        exclude: string[] // note names (bare) or paths left out of the graph; display-only
        clusterNames: 'computed' | 'ai' // how clusters are named; ai names come from the chat provider
    }
    editor: {
        livePreview: boolean
        lineNumbers: boolean
        lineWrapping: boolean
        spellcheck: boolean // spell check notes and prose fields (Harper)
        grammarCheck: boolean // grammar + style check in the same places (Harper); off by default
        aiLines: boolean // underline the lines ai wrote
        findAsksAi: boolean // Enter on a find with no match asks ai a question about the note or previewed file; off by default

        noteEmbed: 'heading' | 'line' | 'box' | 'plain' // how a note shown inside another one is set off
        autoSaveDelay: number // ms of idle before save
        lineHeight: number // editor prose line height, as a multiplier of --row-h (18px), not the font size
        mathMacros: string // LaTeX \newcommand preamble applied to all math (Obsidian preamble.sty parity)
        wrapSelection: boolean // type a wrap char around a selection to surround it
        wrapSelectionChars: string[] // which chars wrap the selection when typed
    }
    vault: {
        backupOnSave: boolean // gate the git snapshot taken on every save
    }
    attachments: {
        folder: string // where new pasted/dropped attachments are saved
        onDrop: 'copy' | 'reference' // external drag behavior (⌥-drop always references)
        naming: string // filename template for pasted clipboard images
    }
    calendar: {
        defaultView: 'auto' | 'month' | 'week' | '3day' | 'day'
        weekStartsOnMonday: boolean
        militaryTime: boolean
        monthCellMinHeight: number // px
        timeGutterWidth: number // px
        defaultCategoryColor: string // hex
    }
    googleCalendar: {
        // LEGACY (now per-calendar): the linkage lives on each calendar base's frontmatter
        // (googleCalendarSync / googleCalendarId). These three are kept only as a migration
        // fallback for the single base the old global mapping named.
        enabled: boolean // legacy global on/off (migration fallback)
        calendarId: string // legacy global calendar id (migration fallback)
        basePath: string // legacy global 'which base' pointer (migration fallback)
        // Connection-level, shared by every synced calendar:
        conflictPolicy: 'lastWriteWins' | 'googleWins' | 'bismuthWins'
        syncIntervalMinutes: number // auto-sync cadence
        timeZone: string // IANA tz for naive events ("" = system)
    }
    ui: {
        paletteTopOffset: string // 'auto' (the middle) or a length in px, vh or %, e.g. "12vh"
        paneDividerWidth: number // px — the divider's GRAB width; its line is always the 1px border
        cardGridMinWidth: number // px
        kanbanColumnMinWidth: number // px
        kanbanColumnMaxWidth: number // px
        mapMinHeight: number // px
        tableMinColWidth: number // px
    }
    layout: {
        sidebarSide: 'left' | 'right' // window edge the sidebar sits on
        tabRailSide: 'left' | 'right' // window edge the tab rail sits on
        sidebar: Array<'toolbar' | 'files' | 'graph'> // sections top → bottom; an omitted id is hidden
        statusBar: boolean // show the bottom status bar
        closeTabsAfterDays: number // close a tab not looked at for this many days; 0 = never
    }
    server: {
        fileWatchDebounceMs: number // backend: coalesce file changes (ms)
        sseHeartbeatMs: number // backend: live-update keepalive interval (ms)
    }
    agents: {
        fullAuto: boolean // agents do anything without asking the person; counts only where they turned it on (core/src/fullAuto.ts)
        lockSettings: boolean // no agent may change a setting; only the person turns it off (core/src/settingsGuard.ts)
    }
    daemon: {
        enabled: boolean // master switch: per-vault daemon (background runtime + memory injection + 3rd-brain)
        // the daemon's NAME lives in .daemon/identity.md frontmatter, not in settings
        inboxRetentionDays: number // days a resolved daemon-inbox page stays listed before GC
        keepLogs: boolean // keep the daemon's activity log forever + archive each daemon session transcript into .daemon/logs/sessions (off: 30-day activity log)
        notifications: boolean // desktop notification per new inbox page + per notify:true cron run (off by default: none for this vault)
        openNewPages: boolean // open a new inbox page in the app as soon as it arrives (off by default: it waits in the inbox)
        saveSessions: boolean // learn from chats: each dream reads what is new in the chats held in this vault and keeps the facts (off by default)
        backend: string // which agent CLI runs this vault's brain: "claude" (default) | "codex" — a REQUEST; in a vault that hides notes, a run that cannot be held to them goes to claude
        inheritUserMcp: boolean // daemon sessions also get the machine's own user-scope MCP servers + plugins (off: bismuth only)
        email: {
            enabled: boolean // bridge the daemon inbox to email: pages mailed out, replies press buttons (account in ~/.bismuth/email.json)
            address: string // address whose fresh mail becomes a new inbox page ('' = replies only)
        }
        recall: {
            enabled: boolean // master switch for every automatic memory injection (prompt, mid-turn, session start, subagent); needs daemon.enabled
            midTurn: boolean // one recall per agent tool batch
            files: boolean // also inject matching vault notes, PDFs and described images (needs embeddings.enabled)
            chats: boolean // also inject pointers to matching past chats (needs embeddings.enabled)
            docs: boolean // also inject pointers to matching Bismuth docs pages (needs embeddings.enabled)
        }
    }
    embeddings: {
        enabled: boolean // embedding search for memory recall + vault-note search: loads a ~35MB model into a helper on first use, unloaded after 10 min idle; off = keyword-only
        describeImages: boolean // ai writes each new or changed image's description into its companion note (one request per image)
    }
    app: {
        openAtLogin: boolean // macOS opens the Bismuth window at login (off = only the daemon starts)
        menuBarIcon: boolean // the daemon's crystal in the menu bar / system tray (menuBar/)
    }
    jot: {
        note: string // the note Bismuth Jots adds each thought to: a name, a wikilink or a path
        dateTime: boolean // save the date and time with each jot
        separateNotes: boolean // each jot is its own note in `folder`, not a bullet in `note`
        folder: string // vault folder for jots saved as their own notes
    }
    update: {
        autoUpdate: boolean // apply updates by itself; the effective value is the backend's (GET /update/status `auto`)
    }
    chat: {
        provider: string // default provider for NEW chats: "claude" | "opencode"
        presets: ChatPreset[] // saved provider + model + effort combos (chat/chatPresets.ts)
        mutedMcpServers: string[] // MCP servers the header's down warning ignores (chat/mcpWarning.ts)
        updateNotice: boolean // say at the model word when the chat's ai tool is outdated (chat/providerNotice.ts)
        quickAskPlacement: 'corner' | 'center' | 'caret' // where Mod+K's quick ask opens (quickAsk/quickAskLogic.ts)
        opencodeServers: { id: string; name: string; url: string; apiKey: string }[] // local model servers saved from the provider manager
    }
    transcription: {
        auto: boolean // the reader transcribes every page with no text on its own
        engine: string // "auto" | "on-device" | "marker" | "ai"
        math: string // "ask" | "careful" | "fast" | "ai": what auto does with a page that looks like math
        provider: string // agent backend for ai transcription: "auto" follows chat.provider
        model: string // "" = the backend's own default model
    }
    pdfMerge: {
        method: string // "algorithm" | "ai": what matches the pages when a newer pdf is merged in
        provider: string // agent backend for the ai method: "auto" follows chat.provider
        model: string // "" = the backend's own default model
    }
    voice: {
        language: string // "auto" or a two-letter code: the language you dictate in
    }
    reader: {
        textScale: number // text mode's type size, a multiple of the page width's own size
    }
    localModel: {
        // Run chats on a local OpenAI/Anthropic-compatible server (LM Studio, Ollama…) through the
        // existing connectors — see core/src/agentBackends/localModel.ts.
        enabled: boolean
        url: string // base URL without /v1, e.g. http://localhost:1234 (LM Studio), :11434 (Ollama)
        model: string // "" = the first model the server lists
        apiKey: string // bearer token; most local servers ignore it
    }
    mcp: {
        // Additional agent CLIs (besides Claude Code, which always auto-registers) to also register
        // Bismuth's MCP server with, e.g. ["codex", "gemini"] — see core/src/agentBackends/mcpRegistrars.ts.
        // Empty by default; trigger registration via `bismuth install --mcp <cli>` (or `--mcp all`).
        registerWith: string[]
    }
    codex: {
        // Opt-in: let Bismuth write/refresh a managed block in this vault's AGENTS.md with a persona/
        // memory note for the Codex CLI (no system-prompt flag exists; AGENTS.md is its own channel).
        writeAgentsMd: boolean
        // Opt-in: let Bismuth write a project-scoped .codex/hooks.json (+ script) so Codex sessions
        // report into the in-app agents graph, mirroring Claude Code's relay plugin.
        installRelayHooks: boolean
    }
    srs: {
        desiredRetention: number
    }
    templates: {
        folder: string // vault folder containing template .md files
        newNote: string // vault path to a template .md pre-filling brand-new notes; "" = none
    }
    clip: {
        folder: string // vault folder for saved web pages; "" = the vault root
        images: 'link' | 'download' // a saved page's pictures: left on the web, or saved into attachments
    }
    // Global keyboard shortcuts, keyed by action id (core/src/keybindings.ts).
    // Each value is a combo like "Mod+P" (Mod = Cmd on macOS / Ctrl elsewhere);
    // comma-separate alternatives ("Mod+`, Mod+J"). App.tsx matches events
    // against these (app/src/keybindings.ts), never a hardcoded combo. The key
    // set is DERIVED from KEYBINDING_CATALOG (core/src/keybindings.ts) via
    // KeybindingId — never hand-listed here again. Hand-listing this once already
    // let the catalog grow past it silently, papered over by a cast in
    // editor/settingsKeymap.ts; adding an id is a KEYBINDING_CATALOG-only change now
    // and this type follows automatically.
    keybindings: Record<KeybindingId, string>
    toolbar: Array<{
        command?: string
        commands?: string[]
        icon: string
        tooltip?: string
    }>
    tabBar: Array<{
        command?: string
        commands?: string[]
        icon: string
        tooltip?: string
    }>
    statusBar: Array<Record<string, unknown>> // the bottom bar's items (core/src/statusBarItems.ts)
    fileThemes: Record<string, string> // a file with no properties -> the theme it shows in (fileTheme.ts)
    mods: Record<string, boolean> // mod id -> on; an absent id is off (core/src/mods)
    homePage: string // note a new tab / first launch opens; '' = the knowledge graph
    dailyNotes: Array<{
        id: string
        label: string
        icon: string
        folder: string
        fileName: string
        template: string
    }>
}

// Alias so anything importing the canonical `AppSettings` name from the app gets
// the precise shape (the spine's own AppSettings is the loose derived type).
export type AppSettings = Settings

// Re-export the spine's DEFAULTS as the single source of truth. It is structurally
// a superset (it also carries the empty `properties` registry, which the frontend
// ignores); cast to Settings for the precise consumer-facing type.
const SETTINGS_DEFAULTS = DEFAULTS as unknown as Settings
export { SETTINGS_DEFAULTS as DEFAULTS }
// Local alias used throughout this module.
const _DEFAULTS: Settings = SETTINGS_DEFAULTS
void (DEFAULTS satisfies SpineSettings)

// `uiFont`'s and `proseFont`'s valid families live in ONE list, shared with the schema and the token
// registry (core/src/theme/fontFamilies.ts).
import { MONO_FONTS } from '../../core/src/theme/fontFamilies'
export { HEADING_FONTS, MONO_FONTS, PROSE_FONTS } from '../../core/src/theme/fontFamilies'

// Font choices → full CSS font stacks. The serifs are the proportional faces for note prose +
// chat bodies; the mono faces cover both `uiFont` (chrome + in-note mono) and, as an
// alternative, `proseFont` (an all-mono editor). Each stack leads with the EXACT family its
// @font-face declares — 'Libron' for the vendored face in global.css, else what its
// @fontsource package declares — 'Lora Variable' for @fontsource-variable/lora, NOT 'Lora' (that
// resolves nothing and falls silently through to Georgia; see tokens.css's own warning on the
// same trap with CMU).
const mono = (family: string) => `'${family}', ui-monospace, monospace`
export const FONT_STACKS: Record<string, string> = {
    Libron: "'Libron', Georgia, serif",
    'Brygada 1918': "'Brygada 1918', Georgia, serif",
    Besley: "'Besley', Georgia, serif",
    // Playpen draws the signs and Greek the hand lacks
    'Shantell Sans': "'Shantell Sans', 'Playpen Sans', ui-rounded, sans-serif",
    'IBM Plex Serif': "'IBM Plex Serif', Georgia, serif",
    Lora: "'Lora Variable', Lora, Georgia, serif",
    'Share Tech Mono': mono('Share Tech Mono'),
    ...Object.fromEntries(MONO_FONTS.map(f => [f, mono(f)])),
}

// Optical-size compensation per prose face → --prose-scale (see its comment in global.css's
// tokens section). A serif and the mono chrome at the same NOMINAL px do not read at the same
// size, so prose is set at editorFontSize × this, the face's x-height parity with Monaspace
// Xenon. Measured, never guessed — the ratio differs per face:
//   Libron         0.97 — ink x-height 531 vs mono 517 at a 1000px em (canvas, the real files)
//   IBM Plex Serif 1.00 — ink x-height 516 vs mono 517 at a 1000px em (canvas, the real files)
//   Lora           1.04 — x-height 50.00 vs mono 51.75 at a 100px em (in-browser)
//   Brygada 1918, Besley 0.97: their @font-face scales them to Libron's x-height
//   Shantell Sans  1.00: a hand, drawn at its own size
// A face absent here (a mono, as an all-mono prose choice) keeps 0.96: as wide as the interface.
export const PROSE_SCALES: Record<string, number> = {
    Libron: 0.97,
    'Brygada 1918': 0.97,
    Besley: 0.97,
    'Shantell Sans': 1,
    'IBM Plex Serif': 1,
    Lora: 1.04,
}
export const DEFAULT_PROSE_SCALE = 0.96

// Monospace size inside prose, per prose face → --code-scale (code size / prose size; see
// --code-font-size in global.css's tokens section). Measured as rendered pixels — ink x-height and
// pangram ink of Monaspace Xenon against the face at its own prose size — never guessed:
//   Libron         0.95 — one size for fences, the terminal and mono inside a sentence. Xenon at
//                         13.5px (1.03) matched x-height (7.1 vs 7.1px) and ink, right for a fence
//                         but oversized inline, where Monaspace runs ~29% wider; 0.89 read small in
//                         a fence. Picked by eye between the two.
//   IBM Plex Serif 0.89 — ink parity: code/prose pangram ink 1.10 at 1.00, 1.00 at 0.89
//   Lora           0.89 — ink parity: Xenon at 12.5px puts down 733 ink against Lora's 743 at 14.04
//   Brygada 1918, Besley 0.95, as Libron, whose size they share; Shantell Sans 0.92
// A face absent here (a mono, as an all-mono prose choice) keeps 1: notes and code are one size.
export const CODE_SCALES: Record<string, number> = {
    Libron: 0.95,
    'Brygada 1918': 0.95,
    Besley: 0.95,
    'Shantell Sans': 0.92,
    'IBM Plex Serif': 0.89,
    Lora: 0.89,
}
export const DEFAULT_CODE_SCALE = 1

// The fallback accent palette. Categories (graph nodes/clusters/tags, drawing ink
// swatches, terminal ANSI) normally derive from the selected theme's accentPalette
// (resolveTheme in themes.ts); this is only used when that ramp is absent/empty.
// Single-sourced from themes.ts's default theme so the values can't drift.
export const DEFAULT_ACCENT_PALETTE = THEMES[DEFAULT_THEME].accentPalette

/**
 * Merge an already-parsed object over DEFAULTS using a per-key `typeof`-checked
 * merge. Pure and DOM-free. Only known keys whose stored type matches the default
 * type are taken; anything missing, malformed, or unexpected falls back to the
 * default. This is the single funnel for both localStorage blobs and server JSON,
 * so a corrupt settings.yaml degrades to defaults instead of poisoning the store.
 */
export function mergeServerSettings(parsed: unknown): Settings {
    const out = structuredClone(_DEFAULTS) as unknown as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return out as unknown as Settings
    const p = parsed as Record<string, unknown>

    for (const section of Object.keys(out)) {
        const stored = p[section]
        // Top-level scalar settings (e.g. `homePage`): take the stored value when its type matches.
        if (typeof out[section] !== 'object') {
            if (typeof stored === typeof out[section]) out[section] = stored
            continue
        }
        if (!stored || typeof stored !== 'object') continue
        // Top-level list settings (e.g. `toolbar`) are whole-leaf values, not nested
        // sections: replace wholesale when the server sends an array (honoring an
        // explicit empty list), keep the default otherwise. Without this, the
        // section-merge below would index-overlay the array against the default's
        // elements and corrupt any list whose length differs from the default.
        if (Array.isArray(out[section])) {
            if (Array.isArray(stored)) out[section] = stored
            continue
        }
        // a map of the person's own keys, taken as stored
        if (section === 'fileThemes') {
            out[section] = stored
            continue
        }
        const target = out[section]
        if (!target || typeof target !== 'object') continue
        const tgt = target as Record<string, unknown>
        for (const key of Object.keys(tgt)) {
            const storedValue = (stored as Record<string, unknown>)[key]
            const def = tgt[key]
            // A nested section with fixed keys (daemon.recall) merges per key, so a file that
            // sets one of them keeps the other defaults. Empty-default maps (appearance.tokens)
            // are whole-leaf values and are taken as stored.
            if (
                def &&
                typeof def === 'object' &&
                !Array.isArray(def) &&
                Object.keys(def).length > 0
            ) {
                if (storedValue && typeof storedValue === 'object') {
                    const d = def as Record<string, unknown>
                    for (const k of Object.keys(d)) {
                        const v = (storedValue as Record<string, unknown>)[k]
                        if (typeof v === typeof d[k]) d[k] = v
                    }
                }
                continue
            }
            if (typeof storedValue === typeof tgt[key]) tgt[key] = storedValue
        }
    }
    return out as unknown as Settings
}

/**
 * Merge a stored JSON *string* (localStorage) over DEFAULTS. Delegates to
 * `mergeServerSettings` after JSON.parse so both paths share one merge.
 */
export function loadSettings(raw: string | null): Settings {
    if (!raw) return structuredClone(_DEFAULTS)
    try {
        return mergeServerSettings(JSON.parse(raw))
    } catch {
        return structuredClone(_DEFAULTS)
    }
}

// localStorage key for the last hydrated settings, used to seed the store on the next
// launch so the real theme/fonts/sizes paint on the FIRST frame instead of flashing
// DEFAULTS until GET /settings resolves. Reconciled to server truth on hydrate.
const SETTINGS_CACHE_KEY = 'bismuth-settings-cache-v1'

// --- Synchronous seed: never empty at first paint (consumers deref two levels deep with
// no optional chaining, so the store must always be fully shaped). Seeded from the last
// hydrated settings (localStorage) when present — mergeServerSettings(undefined) falls back
// to DEFAULTS, so a cold cache behaves exactly as before. ---
const [settings, setSettings] = createStore<Settings>(
    mergeServerSettings(readCache(SETTINGS_CACHE_KEY)),
)

const LEGACY_KEY = 'three-brains.settings'

/**
 * Decide the one-time first-launch import. If a legacy localStorage blob exists
 * AND the server's settings.yaml is still bare defaults, return the merged
 * settings to seed the file from. Otherwise return null (nothing to import).
 * Pure + testable.
 */
export function firstLaunchImport(
    legacyRaw: string | null,
    serverData: unknown,
): Settings | null {
    if (!legacyRaw) return null
    const server = mergeServerSettings(serverData)
    const isBareDefaults = JSON.stringify(server) === JSON.stringify(_DEFAULTS)
    if (!isBareDefaults) return null
    const imported = loadSettings(legacyRaw)
    if (JSON.stringify(imported) === JSON.stringify(_DEFAULTS)) return null
    return imported
}

// The store state we believe is on disk. The persister diffs the live store against
// it to PATCH only changed leaves; the SSE handler resets it after applying server
// data so our own write-echoes don't bounce back as redundant re-hydrates.
let lastSnapshot: Record<string, unknown> = structuredClone(
    _DEFAULTS,
) as unknown as Record<string, unknown>
let persistTimer: ReturnType<typeof setTimeout> | undefined
let hydrated = false
// Reactive twin of `hydrated`, for consumers (App.tsx's view-layout effect, mode init) that need
// to WAIT for the real settings before acting on them instead of running once against the
// synchronous DEFAULTS/localStorage seed.
const [hydratedSignal, setHydratedSignal] = createSignal(false)
export const settingsHydrated: Accessor<boolean> = hydratedSignal
/** Stories only: they have no server to load settings from, so they say the defaults are the settings. */
export const markSettingsHydrated = (): void => void setHydratedSignal(true)

// What this vault's `.settings` file itself holds. GET /settings lays it over the defaults, so that
// feed cannot say which keys were saved.
const [savedSettings, setSavedSettings] = createSignal<Record<string, unknown>>()

/** Whether this vault's `.settings` holds the key at `path`, at its default or not. Undefined until
 *  the file was read. */
export function isSettingSaved(path: string[]): boolean | undefined {
    let node: unknown = savedSettings()
    if (node === undefined) return undefined
    for (const key of path) {
        if (!node || typeof node !== 'object' || !(key in node)) return false
        node = (node as Record<string, unknown>)[key]
    }
    return true
}

/** A file that cannot be read, or is half typed, keeps what was read last. */
async function readSavedSettings(): Promise<void> {
    try {
        const data: unknown = parse(await api.read(SETTINGS_FILE))
        setSavedSettings(data && typeof data === 'object' ? (data as Record<string, unknown>) : {})
    } catch {
        /* isSettingSaved keeps its last answer */
    }
}

/** Show a change to `fileThemes` that core writes to `.settings` itself (a pick, a move), without this
 *  store saving it a second time. An undefined entry goes away. */
export function showFileThemes(changes: Record<string, string | undefined>): void {
    setSettings('fileThemes', changes as Record<string, string>)
    lastSnapshot.fileThemes = { ...settings.fileThemes }
}

async function hydrateFromServer(): Promise<void> {
    let data: Record<string, unknown>
    try {
        data = await api.settings()
    } catch {
        return // backend unreachable — keep the synchronous defaults seed
    }

    // First-launch: import legacy localStorage into settings.yaml once. The server is
    // bare defaults at this point (firstLaunchImport guards on that), so a one-time
    // whole-file write loses no comments/unknowns; reconcile shapes it on next open.
    const legacy =
        typeof localStorage !== 'undefined'
            ? localStorage.getItem(LEGACY_KEY)
            : null
    const imported = firstLaunchImport(legacy, data)
    if (imported) {
        try {
            await api.write(SETTINGS_FILE, stringify(imported))
            if (typeof localStorage !== 'undefined')
                localStorage.removeItem(LEGACY_KEY)
        } catch {
            /* leave legacy in place; retry next launch */
        }
        void readSavedSettings()
        setSettings(reconcile(imported))
        lastSnapshot = structuredClone(imported) as unknown as Record<
            string,
            unknown
        >
        hydrated = true
        setHydratedSignal(true)
        return
    }

    void readSavedSettings()
    const merged = mergeServerSettings(data)
    setSettings(reconcile(merged))
    lastSnapshot = structuredClone(merged) as unknown as Record<string, unknown>
    hydrated = true
    setHydratedSignal(true)
}

if (typeof window !== 'undefined') {
    // Skip the live settings sync (EventSource + GET /settings + persist) during the
    // first-run intro / `?intro=1` preview: there's no backend yet, so it would only spam
    // failed fetches + a "connection lost" toast behind the takeover. The synchronous
    // DEFAULTS seed (createStore above) is all the intro needs to render + re-theme.
    const introMode =
        (window as unknown as { __BISMUTH_FIRST_RUN__?: boolean })
            .__BISMUTH_FIRST_RUN__ === true ||
        new URLSearchParams(window.location.search).has('intro')
    // Dynamic import so pure `bun test` runs never load serverVersion.ts, which
    // instantiates an EventSource at module scope (undefined outside the browser).
    if (!introMode)
        void import('./serverVersion').then(({ lastChange }) => {
            createRoot(() => {
                // 1. Hydrate once on boot.
                void hydrateFromServer()

                // 2. Re-hydrate when the SSE stream reports a `.settings` change. If the
                //    merged server state already equals the live store it's our own write
                //    echoing back (or a no-op) — skip to avoid clobbering an in-flight edit.
                createEffect(() => {
                    const change = lastChange()
                    if (change.version <= 0) return
                    // Match the `.settings` file (and the legacy `settings.yaml` / interim `.settings/settings.yaml`
                    // during the migration window) via the shared predicate — the watcher reports the
                    // vault-relative path verbatim. Custom theme files too: core clamps a missing/invalid theme name to ink.
                    if (!change.paths.some(p => isSettingsPath(p) || isThemePath(p))) return
                    void (async () => {
                        let data: Record<string, unknown>
                        try {
                            data = await api.settings()
                        } catch {
                            return
                        }
                        // before the early return: a saved default changes the file, not the store
                        void readSavedSettings()
                        const merged = mergeServerSettings(data)
                        if (JSON.stringify(merged) === JSON.stringify(settings))
                            return // our echo / no-op
                        setSettings(reconcile(merged))
                        lastSnapshot = structuredClone(
                            merged,
                        ) as unknown as Record<string, unknown>
                    })()
                })

                // 3. Persist on change: optimistic in-memory apply already happened via
                //    setSettings callers; debounce, then PATCH only the leaves that changed
                //    since lastSnapshot. Skip until the first hydrate completes so we don't
                //    persist the synchronous defaults seed over the user's file.
                const writers = settingWriters()
                createEffect(() => {
                    writers.changed(snapshotSettings(settings)) // tracks all fields
                    if (!hydrated) return
                    clearTimeout(persistTimer)
                    persistTimer = setTimeout(() => {
                        const current = snapshotSettings(
                            settings,
                        ) as unknown as Record<string, unknown>
                        const changes = diffLeaves(lastSnapshot, current)
                        lastSnapshot = current
                        for (const its of writers.take(changes))
                            void forCommand(its.id, () => saveChanges(its.changes, api.setSetting))
                    }, 600)
                })

                // 4. Mirror the live settings into localStorage so the next launch can seed the
                //    store (and the inline theme script in index.html) before GET /settings lands.
                //    Tracks every field; runs on the seed, on hydrate, and on each user edit.
                createEffect(() => {
                    writeCache(SETTINGS_CACHE_KEY, settings)
                })
            })
        })
}

export { settings, setSettings }
