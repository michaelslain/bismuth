// app/src/App.tsx
import {
    batch,
    createSignal,
    onMount,
    onCleanup,
    For,
    Index,
    untrack,
    createMemo,
    createEffect,
    on,
    Show,
    Suspense,
    lazy,
} from 'solid-js'
import {
    api,
    apiBase,
    cacheScope,
    injectedVaultPath,
    summarizeSync,
} from './api'
import {
    readCache,
    writeCache,
    readRaw,
    writeRaw,
    scopedKey,
} from './viewCache'
import { vaultTree } from './treeStore'
import { dedupeInflight } from './inflight'
import { decideGraphRefresh } from './graphRefreshGate'
import { FileTree } from './FileTree'
// Lazy: GraphView pulls in the renderer and, through core/src/layout.ts, d3-force-3d (its own
// chunk), so defer it off the entry bundle even though the graph is the home tab. <Suspense> keeps
// boot smooth. (It no longer pulls three.js — nothing under app/src has imported `three` since the
// pre-Canvas2D renderer; task 25 deleted both the package and vite.config.ts's chunk rule for it.)
const GraphView = lazy(() =>
    import('./GraphView').then(m => ({ default: m.GraphView })),
)
import { CommandPalette } from './palette/CommandPalette'
import { SwitcherBar } from './palette/SwitcherBar'
import { afterClose, afterToggle, type AppModal } from './appModal'
import { switcherMatchNodeIds } from './palette/switcherMatches'
import { TemplatePalette } from './palette/TemplatePalette'
import { keybindingForCommand } from './commandKeybindings'
import { bindCommands, resolveButtonCommands, type GraphMode } from './commands'
import { BASE_VIEW_KINDS } from './baseViews'
import { settings, setSettings, settingsHydrated } from './settings'
import { customThemesLoaded } from './customThemes'
import { showDoctorToast } from './doctorToast'
import { settingsToCssVars, setCssVars } from './settingsCssVars'
import { matchesKeybinding, toMenuAccelerator } from './keybindings'
import { initZoom, zoomIn, zoomOut, zoomReset } from './zoom'
import {
    lastChange,
    currentConnectionState,
    serverVersion,
} from './serverVersion'
import { serverErrorText } from './serverError'
import { debounce } from './debounce'
import TooltipHost from './ui/TooltipHost'
import { ToastHost, pushToast, dismissToast, updateToast, pushFailureToast } from './ui/ToastHost'
import { copyText } from './ui/copyText'
import {
    applyUpdateAndRelaunch,
    cancelUpdate,
    showUpdateToast,
    updateRun,
} from './updateCheck'
import GalleryHost from './ui/gallery/GalleryHost'
import { FolderPrompt } from './FolderPrompt'
import { DaemonOwnerModal } from './daemon/DaemonOwnerModal'
import { DaemonSetupModal } from './daemon/DaemonSetupModal'
import { BismuthInstallModal } from './BismuthInstallModal'
import FreeAgentSetupModal from './chat/FreeAgentSetupModal'
import { setAgentStatus } from './chat/agentAvailability'
import { GcalConnectModal } from './GcalConnectModal'
import StatusTrustDialog from './shell/StatusTrustDialog'
import { EditDictionaryModal } from './EditDictionaryModal'
import { UpdateBanner } from './UpdateBanner'
import {
    refreshDaemonPages,
    anyWorking,
    dueCount,
} from './daemon/daemonInboxApi'
import {
    daemonSnapshot,
    daemonSnapshotLoaded,
    refreshDaemonSnapshot,
} from './daemon/daemonSnapshotStore'
import { daemonState } from './daemon/daemonPageModel'
import { openAppWindow, pickFolder, rememberLastVault } from './appWindow'
import { resolveWindowId, tabsStorageKey } from './windowId'
import { pushClosedSession, popClosedSession } from './closedSession'
import { chatColor, setChatColor, CHAT_COLOR_SWATCHES } from './chat/chatColors'
import { setPendingAnchor } from './pendingAnchor'
import { installNativeDrop, uninstallNativeDrop } from './nativeDrop'
import { isReloadNavigation } from './navType'
import { installAppMenu } from './nativeAppMenu'
// Lazy: xterm.js + its CSS only load when a terminal tab first opens.
const TerminalTab = lazy(() =>
    import('./Terminal').then(m => ({ default: m.TerminalTab })),
)
import { selectDisplayGraph } from './graph/displayGraph'
import { viewCacheStructureSig } from './graph/graphStability'
import type { GraphData } from '../../core/src/graph'
import { binaryForCompanion } from '../../core/src/fileKinds'
import { normalizeSidebarSections, otherSide } from '../../core/src/shellLayout'
import type { NoteCandidate } from './editor/wikilink'
import {
    memorySlugFromNodeId,
    type MemoryCandidate,
} from '../../core/src/memoryRef'
import {
    TERMINAL_PREFIX,
    GRAPH_TAB,
    DAEMON_TAB,
    isChatSurface,
    DAEMON_CHAT_ID,
    FEEDBACK_TAB,
    EXPORT_PREFIX,
    EMPTY_PANE,
    CHAT_PREFIX,
    SETTINGS_FILE,
    contentLabel,
    contentIcon,
    isSentinel,
    setChatLabelProvider,
    setChatIconProvider,
} from './tabIds'
import { tabRailVisible } from './tabRailVisibility'
import { daemonName, refreshDaemonIdentity } from './daemon/daemonIdentityLogic'
import { chatTitle } from './chat/chatTitles'
import { chatName, setChatName } from './chat/chatNames'
import {
    pushClosed,
    remapClosed,
    reopenPane,
    type ClosedEntry,
} from './closedStack'
import { chatOrigin, chatOriginIcon } from './chat/chatOrigin'
import { isExportable } from './export/formats'
import { createBootGate } from './bootGate'
import { homeContent, retargetSeed } from './homePage'
import { createStatusBarFeed } from './shell/statusBarFeed'
import { publishEditorTabs } from './chat/chatContext'
import { startAppSelectionTracking } from './chat/appSelection'
import { EditorView } from '@codemirror/view'
import QuickAskHost from './quickAsk/QuickAskHost'
import {
    openQuickAsk,
    quickAskChatId,
    quickAskOpen,
} from './quickAsk/quickAskState'
import { notePathFacet } from './editor/tableState'
import { paneContextLabel } from './chat/paneContextLabel'
import {
    connectUiControl,
    type UiControlHandle,
    type UiTabsSnapshot,
} from './uiControlClient'
import { UI_CONTROL_BLOCKLIST } from '../../core/src/commands'
import { setButtonRuntime } from './buttons/buttonRuntime'
import { appButtonRuntime } from './buttons/appButtonRuntime'
import {
    findScroller,
    targetTop,
    position as scrollPosition,
} from './paneScroll'
import {
    type Tab,
    type PaneNode,
    type Dir,
    type Rect,
    makeTab,
    splitLeaf,
    closeLeaf,
    equalize,
    focusNeighbor,
    setContent,
    fillLeaf,
    setRatio,
    leaves,
    leafCount,
    legacyContentId,
    pruneMissing,
    movePane,
    reorderTabs,
    splitLeafWithNode,
    leafPlace,
    replaceLeafWithNode,
    replacePaneWithPane,
    detachLeafToTab,
    insertTabAt,
    serializeTabs,
    deserializeTabs,
    resolveFocus,
    sortPinned,
    setTabPinned,
    splitColdLaunch,
    decideOpen,
    isNewTab,
    findNewTab,
    hasRestorableContent,
    tabNotePath,
    tabBarLabel,
    tabBarIcon,
} from './panes'
import { PaneTree } from './PaneTree'
import type { EmptyPaneAction } from './emptyPaneActions'
import { WindowControls } from './shell/WindowControls'
import { TopStrip } from './shell/TopStrip'
import { trackFullscreen } from './windowFullscreen'
import { StatusBar } from './shell/StatusBar'
import { CommandButton } from './shell/CommandButton'
import { Sidebar } from './shell/Sidebar'
import { DragGhost } from './shell/DragGhost'
import { createRailDragPreview } from './shell/railDragPreview'
import { GraphFloater } from './shell/GraphFloater'
import { PaneOverlay } from './shell/PaneOverlay'
import {
    daemonChatArmed,
    disarmDaemonChat,
    armDaemonChatForDrop,
    resumeDaemonChat,
    clearDaemonChatResume,
} from './daemon/daemonChatArm'
import { stayArmed } from './daemon/daemonChatArming'
import {
    retainChatSessions,
    deliverChatDrop,
    sendChatWhenReady,
} from './chat/chatSessions'
import {
    feedbackInterviewChatId,
    endFeedbackInterview,
} from './feedback/feedbackInterviewState'
import { TabRail } from './shell/TabRail'
import { TabRailRow } from './shell/TabRailRow'
import { AppFrame } from './shell/AppFrame'
import { EditorPane } from './shell/EditorPane'
import EdgeHandle from './shell/EdgeHandle'
import { dragWidth, type EdgeWidthKey } from './edgeResize'
import {
    createViewDrag,
    type DragDescriptor,
    type DropTarget,
    type DropPoint,
} from './dnd/viewDrag'
import type { Zone as DropZone } from './dnd/geometry'
import {
    descriptorMovePath,
    descriptorNotePath,
    descriptorEmbedPath,
    descriptorChatRefPath,
    chatIdForContent,
    isLinkablePath,
    isEditorReferenceDrop,
    isChatReferenceDrop,
    wikilinkFor,
    embedFor,
} from './dnd/noteRef'
import { insertTextAtCoords, insertIntoFocusedEditor } from './editorRegistry'
import { ContextMenu, type MenuItem, type QuickAction } from './ui/ContextMenu'
import { withPaneItems } from './paneMenuExtras'
import { isTauri } from './platform'
import { plural } from './plural'
import './global.css'
import ChatColorDot from './chat/ChatColorDot'
import { migrationPollDelays } from './migrationPoll'
import { isMacPlatform } from './platform'
import { THEME_VARS_KEY } from './storageKeys'
import {
    restoreFirstRunHandoff,
    runFirstRunHandoff,
} from './intro/firstRunHandoff'
import { detectAiActive as detectAi } from './ai/detectAiActive'
import { recordError } from './recordError'

// Tabs persist per-window. localStorage is shared across all same-origin windows (browser
// windows and the desktop app's WebviewWindows alike), so a single global key made every
// window mirror — and then clobber — the others' tabs. Key the layout by this window's id
// instead: the primary window ("main") keeps the historical key, so an existing saved
// layout still loads; opened windows carry a distinct id via `?w=`. See windowId.ts.
const TABS_STORAGE_KEY = tabsStorageKey(resolveWindowId())
const SIDEBAR_STORAGE_KEY = 'bismuth-sidebar-visible-v1'
// The right tab rail's pinned-open state, persisted the same way the sidebar's is. Not a
// `.settings` key: this is a per-window layout preference the user flips with a shortcut, the
// same category as the sidebar toggle above and the graph's 2D/3D flag, and none of those
// belong in a file the user hand-edits. The KEYBINDING is still a settings key (and so
// remappable) — see core/src/keybindings.ts's `toggle-tab-rail`.
const TAB_RAIL_PINNED_STORAGE_KEY = 'bismuth-tab-rail-pinned-v1'
// Bump this whenever core/src/layout-cache.ts's CACHE_VERSION changes in a way that moves
// positions: this cache seeds the graph() signal directly from localStorage on boot (below),
// and AsciiGraphRenderer early-returns on an unchanged structural signature
// (graphStability.ts, which deliberately excludes positions) — so a stale-but-structurally-
// identical cached layout silently survives a server-side CACHE_VERSION bump until the NEXT
// launch. Bumping this key forces one cold boot (no instant-paint) that repaints with the
// new positions immediately instead of self-healing a launch late.
const GRAPH_CACHE_KEY = 'bismuth-graph-cache-v2'
// Max width of the floating drag-ghost. A pane header spans the whole pane, which
// looked oversized as a ghost; cap it to a tab-like chip.
const GHOST_MAX_W = 200

// Top strip / platform titlebar (bismuth-design/ascii/README.md "Screens -> App shell"). macOS gets a
// transparent Overlay titlebar (native traffic lights float over the strip, see lib.rs
// build_main_window) — no typed window controls there. Windows/Linux run fully undecorated
// (decorations(false)) and get typed `[-] [+] [x]` controls wired to the Tauri window API. A
// static check (not a signal): the platform never changes mid-session.
const IS_MAC_PLATFORM = isMacPlatform()

async function winMinimize(): Promise<void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().minimize()
}
async function winToggleMaximize(): Promise<void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().toggleMaximize()
}
// Native fullscreen hides the macOS traffic lights, so the top strip drops their gutter (TopStrip).
async function watchFullscreen(set: (v: boolean) => void): Promise<() => void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return trackFullscreen(getCurrentWindow(), set)
}
async function winClose(): Promise<void> {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().close()
}

export default function App() {
    // Boot splash gate (see bootGate.ts): gates on the APP SHELL's first painted frame (tree/tabs,
    // drawn from local/cached state), not the knowledge graph's — a 2000+-node vault's /graph fetch
    // + layout can take seconds, and there's no reason to keep the whole UI dimmed behind the splash
    // for that long once the shell around it is already fully drawn. The graph (in the graph-floater
    // below) keeps rasterizing in the background after the splash lifts.
    //
    // bootGate's API is unchanged; only the MEANING fed into it changes: `dataReady` is set
    // unconditionally right away (no longer waits on the network fetch — see onMount below) and
    // `graphPainted` is repurposed to mean "the shell has painted", set from a post-mount
    // double-rAF rather than GraphView's onPaint. `hidden` still bypasses the paint wait for a
    // backgrounded launch, and a hard 1500ms `timedOut` backstops the rAF path (also below) —
    // never stranding, same as before, plus index.html's own 12s safety timeout regardless.
    const bootGate = createBootGate({
        graphMounts: true,
        onDismiss: () =>
            (
                window as unknown as { __bismuthBootReady?: () => void }
            ).__bismuthBootReady?.(),
    })

    // Seed from the last good graph so it paints instantly on boot (the renderer already
    // caches node positions in localStorage; this supplies the structure). Reconciles when
    // /graph returns. Persisted WITHOUT the lazy `views` layouts to keep the blob small.
    const [graph, setGraph] = createSignal<GraphData>(
        readCache<GraphData>(scopedKey(GRAPH_CACHE_KEY, cacheScope())) ?? {
            nodes: [],
            edges: [],
        },
    )
    // Default to "both" only when the daemon (3rd brain) is on; otherwise start on "2nd". Seeded
    // synchronously from whatever `settings.daemon.enabled` is at signal-creation time (DEFAULTS on
    // a cold cache, or the last-hydrated localStorage cache) — corrected once GET /settings
    // actually resolves (the hydration effect below), unless the user has already picked a mode of
    // their own by then.
    const [mode, setModeRaw] = createSignal<GraphMode>(
        settings.daemon.enabled ? 'both' : '2nd',
    )
    let modeChosenByUser = false
    const setMode = (m: GraphMode) => {
        modeChosenByUser = true
        setModeRaw(m)
    }
    // The LOCAL lens: narrows whichever mode is showing to the open note's neighbourhood. Separate
    // from `mode` on purpose, so turning it on never unselects the brain the user picked.
    const [graphLocal, setGraphLocal] = createSignal(false)
    const toggleGraphLocal = () => setGraphLocal(!graphLocal())
    let modeHydrationApplied = false
    createEffect(() => {
        if (modeHydrationApplied) return
        if (!settingsHydrated()) return
        modeHydrationApplied = true
        if (!modeChosenByUser)
            setModeRaw(settings.daemon.enabled ? 'both' : '2nd')
    })
    // Per-file frontmatter icon (vault path -> icon name), derived from the shared vault-tree
    // cache (treeStore.ts) rather than its own /tree fetch — the tree is already kept warm there
    // and refetched on every structural SSE change, so a note's tab can mirror its file-tree icon
    // for free instead of App.tsx paying for a second/third fetch of the same data.
    const fileIcons = createMemo<Map<string, string>>(() => {
        const m = new Map<string, string>()
        for (const e of vaultTree())
            if (e.kind !== 'dir' && e.icon) m.set(e.path, e.icon)
        return m
    })

    // Vault path for the status bar's single location readout (issue #10 superseded issue #7's
    // basename-only display: the whole point of this readout is the ABSOLUTE path, since the
    // user may not remember which vault they opened, and the vault tree already shows the
    // relative path). Fetched once from the existing GET /config (already used by the settings
    // page to show how core was launched) — pure presentation of an existing backend signal, no
    // new server state.
    // SEEDED SYNCHRONOUSLY from what the Tauri shell already injected, then refreshed from
    // GET /config. The fetch alone was not enough: it is best-effort and its failure path is
    // silent, so any window where it did not land showed a bare relative path with no vault
    // prefix — which reads as "the vault is the cwd" rather than "we don't know yet", and is
    // exactly how this went unnoticed. Outside the bundled app there is no injected value and the
    // fetch is still the only source, which is correct: dev and the browser build have no shell
    // to inject one.
    const injectedVault = injectedVaultPath()
    const [windowFullscreen, setWindowFullscreen] = createSignal(false)
    onMount(() => {
        if (!isTauri() || !IS_MAC_PLATFORM) return
        const unlisten = watchFullscreen(setWindowFullscreen).catch(e => {
            console.error('fullscreen watch failed', e)
            recordError('fullscreen watch failed', e)
            return () => {}
        })
        onCleanup(() => void unlisten.then(f => f()))
    })
    const [vaultPath, setVaultPath] = createSignal<string>(injectedVault ?? '')
    onMount(() => {
        fetch(`${apiBase()}/config`)
            .then(r => (r.ok ? r.json() : null))
            .then((cfg: { vault?: string } | null) => {
                const v = cfg?.vault
                if (typeof v === 'string') setVaultPath(v)
            })
            .catch(() => {}) // best-effort — the status bar just shows a relative path on failure
    })

    // Chat tab labels: the session's conversation title once one exists (chatTitles, published by
    // ChatView from the backend's `title` frames), else the daemon's identity name when it's
    // enabled — the chat presents AS the daemon. Injected into contentLabel (tabIds stays
    // framework-free; the closure reads signals so labels stay reactive). A manual tab Rename
    // still wins — Leaf.name overrides the auto label upstream of contentLabel. Also (re)fetch
    // the daemon identity whenever the flag flips on.
    setChatLabelProvider(
        content =>
            chatName(content.slice(CHAT_PREFIX.length)) ??
            chatTitle(content.slice(CHAT_PREFIX.length)) ??
            (settings.daemon.enabled ? daemonName() : null),
    )
    // Chat tab ICON: a distinct glyph for a tab bound to a DAEMON session (a cron chat opened from
    // History's daemon scope) vs a chat the user started. Same seam as the label provider above —
    // tabIds stays framework-free, and this closure reads the reactive origin store (published by
    // ChatView from the backend's `session` frame), so the tab bar + pane header icon stay live as a
    // tab's bound session changes.
    setChatIconProvider(content =>
        chatOriginIcon(chatOrigin(content.slice(CHAT_PREFIX.length))),
    )
    createEffect(() => {
        if (settings.daemon.enabled) void refreshDaemonIdentity()
    })

    // Restore persisted tab/pane layout at setup (before any persist effect runs, so we never
    // clobber storage with the initial empty state). The graph/vault list isn't loaded yet, so we
    // keep every leaf here; the bismuth-deleted reconciliation prunes any gone file once edits occur.
    //
    // Reload vs. cold launch: a RELOAD (Cmd+R / dev hot-reload) restores the tabs as they were. A
    // COLD launch — the window/app having been closed and reopened — does NOT auto-restore: the prior
    // session is stashed for Cmd+Shift+T and the window opens fresh on the graph home. That's the
    // "closing a window clears its tabs (but you can reopen them)" behavior. Deciding it HERE, at
    // startup, via the Navigation Timing API is robust: it needs no close-time write (a localStorage
    // clear inside onCloseRequested can be lost if WebKit hasn't flushed it before the process exits)
    // and it works identically in the browser and the Tauri app.
    const reloaded = isReloadNavigation()
    const savedTabs = readRaw(TABS_STORAGE_KEY)
    // Parse the persisted layout ONCE — deserializeTabs re-ids every node, so parsing it twice would
    // mint divergent ids for the same tabs. Reuse this single parse for both the restore + the stash.
    const savedLayout = deserializeTabs(savedTabs, () => true)
    // Reload (Cmd+R / hot-reload) restores every tab as-is. A cold launch (the app/window reopened
    // after being fully closed) auto-restores only PINNED tabs — pins survive a full restart the way
    // they do in Obsidian/VSCode — and stashes the UNPINNED remainder for Cmd+Shift+T, so the prior
    // working set stays one keystroke away without duplicating the pins that just came back.
    let restored: { tabs: Tab[]; activeTabId: string | null }
    if (reloaded) {
        restored = savedLayout
    } else {
        const { restore, stash } = splitColdLaunch(savedLayout)
        if (stash.length > 0 && hasRestorableContent(stash)) {
            pushClosedSession(serializeTabs(stash, savedLayout.activeTabId))
        }
        restored = restore
    }
    // The home tab (`homeContent(settings.homePage)`, the graph by default) is a real tab: there's no
    // separate floating "default view", so when nothing is restored we open with it. The no-empty-state effect keeps this
    // invariant (a graph tab always exists) at runtime.
    const initialTabs =
        restored.tabs.length > 0
            ? restored.tabs
            : [makeTab(homeContent(settings.homePage))]
    const [tabs, setTabs] = createSignal<Tab[]>(initialTabs)
    const [activeTabId, setActiveTabId] = createSignal<string | null>(
        restored.activeTabId ?? initialTabs[0]?.id ?? null,
    )
    // The seed above read settings.homePage from the cross-vault localStorage seed, before GET
    // /settings landed. Once the real settings hydrate, retarget the seeded home tab, but only
    // while it is still exactly as seeded (the user has not navigated it).
    if (restored.tabs.length === 0) {
        const seedId = initialTabs[0].id
        const seedContent = homeContent(settings.homePage)
        createEffect(
            on(
                settingsHydrated,
                hydrated => {
                    if (!hydrated) return
                    const want = homeContent(settings.homePage)
                    setTabs(ts =>
                        ts.map(t => {
                            if (t.id !== seedId || t.root.kind !== 'leaf')
                                return t
                            const next = retargetSeed(
                                t.root.content,
                                seedContent,
                                want,
                            )
                            return next === undefined
                                ? t
                                : { ...t, root: { ...t.root, content: next } }
                        }),
                    )
                },
                { defer: true },
            ),
        )
    }

    const activeTab = createMemo(
        () => tabs().find(t => t.id === activeTabId()) ?? null,
    )
    // True when any tab is open — drives the graph floater's sidebar-vs-main docking.
    const anyTabOpen = createMemo(() => tabs().length > 0)
    // True when the active tab is showing the Knowledge Graph in one of its panes. The sidebar
    // mini-graph hides in this case so the graph never renders twice on screen at once.
    const activeTabShowsGraph = createMemo(() => {
        const t = activeTab()
        return !!t && leaves(t.root).some(l => l.content === GRAPH_TAB)
    })

    // Content id of the currently-focused leaf in the active tab, or null.
    // Drives the terminal overlay's visibility.
    const focusedContent = createMemo<string | null>(() => {
        const t = activeTab()
        if (!t) return null
        return leaves(t.root).find(l => l.id === t.focusId)?.content ?? null
    })

    // Basename (no folder, no extension) of the focused note — used as {{title}} when
    // expanding a template. Empty string when the focused pane isn't a real note
    // (a sentinel like ::graph/terminal, or nothing focused). Note: settings
    // opens by file path (settings.yaml), not a sentinel — there is no ::settings.
    const activeNoteTitle = createMemo<string>(() => {
        const c = focusedContent()
        if (!c || isSentinel(c)) return ''
        return c
            .split('/')
            .pop()!
            .replace(/\.(md|ya?ml)$/, '')
    })

    // Every unique terminal content id open across all tabs/panes — each gets one
    // always-mounted xterm in the overlay. Hidden ones use display:none so their
    // PTY/WebSocket stay alive when the user switches tab or focuses a sibling pane.
    const terminalContents = createMemo<string[]>(() => {
        const ids = new Set<string>()
        for (const t of tabs()) {
            for (const l of leaves(t.root)) {
                if (l.content.startsWith(TERMINAL_PREFIX)) ids.add(l.content)
            }
        }
        return [...ids]
    })

    // Every unique chat content id open across all tabs/panes — each keeps ONE live session in the
    // chat registry (chat/chatSessions.ts), so the backend `claude` session, its WS and transcript
    // survive tab/pane switches while the inline ChatView unmounts and remounts freely. An id leaving
    // this set (a real tab close) disposes its session, whose clean ws.close(1000) → the backend
    // tears the session down.
    const feedbackLeafOpen = createMemo(() =>
        tabs().some(t => leaves(t.root).some(l => l.content === FEEDBACK_TAB)),
    )
    const chatContents = createMemo<string[]>(() => {
        const ids = new Set<string>()
        for (const t of tabs()) {
            for (const l of leaves(t.root)) {
                if (l.content.startsWith(CHAT_PREFIX)) ids.add(l.content)
                // The daemon page carries ONE persistent chat (::chat:daemon) — but only once a
                // trusted user gesture on its composer has ARMED it (daemon/daemonChatArming.ts).
                // Opening the page alone (a click on the inbox badge, or app control's
                // `app open ::daemon`) must not spawn a `claude` session. Armed, it stays retained
                // like a chat tab while any daemon leaf is open. Never while the daemon is off.
                if (
                    l.content === DAEMON_TAB &&
                    stayArmed(daemonChatArmed(), {
                        daemonOpen: true,
                        enabled: settings.daemon.enabled,
                    })
                )
                    ids.add(CHAT_PREFIX + DAEMON_CHAT_ID)
            }
        }
        // The Cmd+K popover's chat while it is open (resumed per note, see quickAskState). On
        // hand-off the new chat tab already holds the same id, so the session is never absent.
        const quickId = quickAskChatId()
        if (quickId) ids.add(CHAT_PREFIX + quickId)
        // The feedback page's interview, once a trusted click started one, while the page is open.
        const feedbackId = feedbackInterviewChatId()
        if (feedbackId && feedbackLeafOpen()) ids.add(CHAT_PREFIX + feedbackId)
        return [...ids]
    })
    createEffect(() =>
        retainChatSessions(
            chatContents().map(c => c.slice(CHAT_PREFIX.length)),
        ),
    )

    // End the feedback interview when the last feedback leaf closes, so a reopened page starts fresh.
    createEffect(() => {
        if (!feedbackLeafOpen()) endFeedbackInterview()
    })

    // Disarm the daemon chat when the last daemon leaf closes (or the daemon turns off), so a
    // reopened page needs a fresh gesture. The armed flag is plain state, never persisted.
    const daemonLeafOpen = createMemo(() =>
        tabs().some(t => leaves(t.root).some(l => l.content === DAEMON_TAB)),
    )
    createEffect(() => {
        const ctx = {
            daemonOpen: daemonLeafOpen(),
            enabled: settings.daemon.enabled,
        }
        if (daemonChatArmed() && !stayArmed(true, ctx)) disarmDaemonChat()
        if (!ctx.daemonOpen) clearDaemonChatResume()
    })

    // Every content id open as a tab or pane, across all tabs — the "you" hub in the knowledge
    // graph links to each of these (whichever resolve to a note in the active brain view). Live:
    // re-derives on any tab/pane open/close/replace, so the hub's edges track the working set.
    const openContents = createMemo<string[]>(() => {
        const ids = new Set<string>()
        for (const t of tabs())
            for (const l of leaves(t.root)) ids.add(l.content)
        return [...ids]
    })

    // Publish the open-file / active-file working set to the chat-context singleton so the visual
    // chat can inject "what the user is looking at" onto its wire payload (never into the visible
    // message). Re-runs on any tab/pane open/close/focus change. Sentinels (graph/search/terminal/
    // chat/…) are dropped — only real note paths are useful context.
    // The "context leaf" is the focused leaf, or — when that is a chat — the most recently focused
    // non-chat leaf of the same tab, so clicking into a chat split beside a note keeps reporting
    // that note. Plain per-tab memory (not reactive): the effect below re-runs on focus changes.
    const lastNonChatLeaf = new Map<string, string>()
    const contextContent = createMemo<string | null>(() => {
        const t = activeTab()
        if (!t) return null
        const all = leaves(t.root)
        const focused = all.find(l => l.id === t.focusId)
        if (!focused) return null
        if (!focused.content.startsWith(CHAT_PREFIX)) {
            lastNonChatLeaf.set(t.id, focused.id)
            return focused.content
        }
        const prev = all.find(l => l.id === lastNonChatLeaf.get(t.id))
        return prev && !prev.content.startsWith(CHAT_PREFIX)
            ? prev.content
            : null
    })
    createEffect(() => {
        const c = contextContent()
        publishEditorTabs({
            openFiles: openContents()
                .filter(c => !isSentinel(c))
                .map(c => ({ path: c, label: contentLabel(c) })),
            activeFile: c && !isSentinel(c) ? c : null,
            activePane: c ? paneContextLabel(c, mode(), graphLocal()) : null,
        })
    })

    // Track the user's selection anywhere in the app (PDF preview, rendered markdown, graph…) for
    // the chat preamble. Ignores selections inside chat surfaces — see chat/appSelection.ts.
    onMount(() => onCleanup(startAppSelectionTracking()))

    // The editor body element — overlay positioning is relative to its rect.
    let editorBodyEl: HTMLDivElement | undefined
    // Pixel rects (relative to editor body) of each terminal's host placeholder in the
    // active tab. Absent → not in active tab → hidden. Recomputed whenever the
    // active tab's tree changes or the body resizes (see effect below).
    const [terminalHostRects, setTerminalHostRects] = createSignal<
        Map<string, Rect>
    >(new Map())
    const measureOverlayHosts = (): void => {
        if (!editorBodyEl) return
        const parent = editorBodyEl.getBoundingClientRect()
        const measure = (attr: string): Map<string, Rect> => {
            const next = new Map<string, Rect>()
            for (const host of editorBodyEl!.querySelectorAll<HTMLElement>(
                `[${attr}]`,
            )) {
                const id = host.getAttribute(attr)
                if (!id) continue
                const r = host.getBoundingClientRect()
                next.set(id, {
                    x: r.left - parent.left,
                    y: r.top - parent.top,
                    w: r.width,
                    h: r.height,
                })
            }
            return next
        }
        setTerminalHostRects(measure('data-terminal-host'))
    }
    // A ResizeObserver bound to the CURRENT active tab's overlay host placeholders. Observing each
    // host DIRECTLY (not just the editor body) catches a host's own box changing without the body
    // resizing — a split-divider drag that resizes one leaf, or the frame-late Suspense mount
    // settling — so a terminal overlay can never be stranded over a stale rect.
    let hostRO: ResizeObserver | undefined
    const observeHosts = (): void => {
        if (!hostRO || !editorBodyEl) return
        hostRO.disconnect()
        for (const host of editorBodyEl.querySelectorAll<HTMLElement>(
            '[data-terminal-host]',
        )) {
            hostRO.observe(host)
        }
    }
    // Re-measure whenever the active tab's tree changes — Solid runs this effect after the
    // render that placed/removed host elements, so getBoundingClientRect is current. Measure in a
    // microtask (hosts are in the DOM by then) and rebind the per-host observer to the new tab's
    // hosts, then measure AGAIN a frame later: the Suspense-lazy Terminal overlay resolves
    // a frame after its host mounts and flex/transition sizes settle post-layout, so a single
    // synchronous measure can latch a pre-settle rect.
    createEffect(() => {
        activeTab() // track
        queueMicrotask(() => {
            measureOverlayHosts()
            observeHosts()
        })
        requestAnimationFrame(measureOverlayHosts)
    })

    const updateActiveTab = (fn: (t: Tab) => Tab) =>
        setTabs(ts => ts.map(t => (t.id === activeTabId() ? fn(t) : t)))

    // Update a tab by id (rename uses this — the renamed tab isn't necessarily active).
    const updateTab = (id: string, fn: (t: Tab) => Tab) =>
        setTabs(ts => ts.map(t => (t.id === id ? fn(t) : t)))

    // Pin/unpin a tab: flips Tab.pinned and re-sorts so pinned tabs lead the strip. The
    // tab keeps its id, so the active/renaming tab stays put through the re-sort.
    const togglePinTab = (id: string) => {
        const pinned = tabs().find(t => t.id === id)?.pinned ?? false
        setTabs(ts => setTabPinned(ts, id, !pinned))
    }

    // Inline tab rename: which tab is being edited (double-click or context-menu "Rename").
    const [renamingTabId, setRenamingTabId] = createSignal<string | null>(null)
    const startRenameTab = (id: string) => {
        setActiveTabId(id)
        setRenamingTabId(id)
    }
    // Commit an edited name: blank/whitespace clears the override (reverts to the auto label).
    const commitRename = (id: string, value: string) => {
        const name = value.trim() || undefined
        updateTab(id, t => ({ ...t, name }))
        setRenamingTabId(null)
    }

    // Per-pane (per-leaf) navigation history. Each leaf id maps to a stack of the
    // contents it has shown + the current index. Session-only (not persisted): leaf
    // ids are reassigned on reload, so a restored pane seeds its history lazily from
    // whatever it's currently showing the first time you navigate it. Cmd+[ / Cmd+]
    // walk the FOCUSED pane's stack. Back/forward call setContent directly (never
    // openFile), so they move through history without re-recording.
    const HISTORY_CAP = 100
    const histories = new Map<string, { stack: string[]; idx: number }>()
    const recordNav = (leafId: string, content: string) => {
        const h = histories.get(leafId)
        if (!h) {
            histories.set(leafId, { stack: [content], idx: 0 })
            return
        }
        if (h.stack[h.idx] === content) return // already current — a focus, not a navigation
        const trimmed = h.stack.slice(0, h.idx + 1)
        trimmed.push(content)
        const overflow = Math.max(0, trimmed.length - HISTORY_CAP)
        h.stack = overflow ? trimmed.slice(overflow) : trimmed
        h.idx = h.stack.length - 1
    }
    // Move the active tab's focused pane through its history by `delta` (−1 back, +1 forward).
    const navigateHistory = (delta: 1 | -1) => {
        const at = activeTab()
        if (!at) return
        const leafId = at.focusId
        const h = histories.get(leafId)
        if (!h) return
        const next = h.idx + delta
        if (next < 0 || next >= h.stack.length) return
        h.idx = next
        updateActiveTab(t => ({
            ...t,
            root: setContent(t.root, leafId, h.stack[next]),
        }))
    }
    // Walk the focused pane's nav history. No on-screen buttons — invoked only via the
    // history-back / history-forward keybindings (Mod+[ / Mod+]) and the command palette
    // (wired through bindCommands below).
    const historyBack = () => navigateHistory(-1)
    const historyForward = () => navigateHistory(1)
    // Left sidebar visibility (Option+S / "Toggle sidebar" command). Persisted.
    const [sidebarVisible, setSidebarVisible] = createSignal(
        readRaw(SIDEBAR_STORAGE_KEY) !== '0',
    )
    createEffect(() =>
        writeRaw(SIDEBAR_STORAGE_KEY, sidebarVisible() ? '1' : '0'),
    )
    const toggleSidebar = () => setSidebarVisible(v => !v)
    // Right tab rail held open (Alt+Shift+S / "Toggle tab rail" command). Persisted. Defaults OFF —
    // the rail's hover-to-expand behaviour is unchanged and still the default way in.
    const [tabRailPinned, setTabRailPinned] = createSignal(
        readRaw(TAB_RAIL_PINNED_STORAGE_KEY) === '1',
    )
    createEffect(() =>
        writeRaw(TAB_RAIL_PINNED_STORAGE_KEY, tabRailPinned() ? '1' : '0'),
    )
    const toggleTabRail = () => setTabRailPinned(v => !v)
    // The shell arrangement (`layout:` in .settings): which window edge each panel sits on, which
    // sidebar sections show and in what order, and whether the status bar shows. Three palette
    // commands flip them through the store; the frame places the cells from these values.
    const sidebarSide = () => settings.layout.sidebarSide
    const tabRailSide = () => settings.layout.tabRailSide
    const statusBarVisible = () => settings.layout.statusBar
    const sidebarSections = createMemo(() =>
        normalizeSidebarSections(settings.layout.sidebar),
    )
    const moveSidebarSide = () =>
        setSettings('layout', 'sidebarSide', otherSide(sidebarSide()))
    const moveTabRailSide = () =>
        setSettings('layout', 'tabRailSide', otherSide(tabRailSide()))
    const toggleStatusBar = () =>
        setSettings('layout', 'statusBar', !statusBarVisible())
    const togglePdfDarkMode = () =>
        setSettings(
            'appearance',
            'pdfDarkMode',
            !settings.appearance.pdfDarkMode,
        )
    // Panel edge drags (shell/EdgeHandle on the sidebar's and the rail's lines). The width is the
    // `.settings` value itself (appearance.sidebarWidth / tabRailWidth), written live as the pointer
    // moves — the settings store debounces the PATCH, so one drag is one write. `edgeResizing` turns
    // the columns' width transitions off so the line tracks the pointer instead of easing after it.
    const [edgeResizing, setEdgeResizing] = createSignal(false)
    let edgeStartWidth = 0
    const startEdgeResize = (key: EdgeWidthKey) => {
        edgeStartWidth = settings.appearance[key]
        setEdgeResizing(true)
    }
    const resizeEdge = (key: EdgeWidthKey, dx: number, grow: 1 | -1) =>
        setSettings('appearance', key, dragWidth(key, edgeStartWidth, dx, grow))
    const endEdgeResize = () => setEdgeResizing(false)
    const equalizePanes = () =>
        updateActiveTab(t => ({ ...t, root: equalize(t.root) }))
    // Cmd+O "switcher mode": instead of a centered modal, the knowledge graph expands to fill
    // the window (the home/new-tab view) and a big search bar (SwitcherBar) sits at the top
    // where the tab strip was. Esc leaves it and restores the prior view. `switcherResultPaths`
    // are the current search results' file paths, mirrored onto the backdrop graph so EVERY
    // matching note lights up (not just the active row).
    const [switcherResultPaths, setSwitcherResultPaths] = createSignal<
        string[]
    >([])
    // ONE app-level modal at a time (appModal.ts) — the switcher, the Cmd+P/Alt+T palettes and
    // every command-opened dialog. Opening one replaces whatever is showing, never stacks on it.
    const [modal, setModal] = createSignal<AppModal | null>(null)
    const setModalTo = (next: AppModal | null) => {
        const prev = modal()
        if (prev === next) return
        if (prev === 'switcher') setSwitcherResultPaths([])
        // Unmount the old one BEFORE mounting the new: ui/Modal's cleanup restores focus to its
        // opener, which would otherwise land after — and steal from — the new one's autofocus.
        if (prev && next) setModal(null)
        setModal(next)
    }
    const openModal = (which: AppModal) => setModalTo(which)
    const closeModal = (which: AppModal) =>
        setModalTo(afterClose(modal(), which))
    const toggleModal = (which: AppModal) =>
        setModalTo(afterToggle(modal(), which))
    const switcherOpen = () => modal() === 'switcher'
    const openSwitcher = () => openModal('switcher')
    const closeSwitcher = () => closeModal('switcher')
    // Graph-node ids (note paths minus ".md") for the current result set; only .md notes are
    // graph nodes, so non-note files (settings/sheet/draw) highlight nothing (switcherMatches.ts).
    const switcherMatchIds = createMemo<string[]>(() =>
        switcherMatchNodeIds(switcherResultPaths()),
    )
    // Right-click pane menu: which leaf and where to anchor the menu, or null.
    const [paneMenu, setPaneMenu] = createSignal<{
        x: number
        y: number
        items: MenuItem[]
    } | null>(null)
    const paneMenuItems = (leafId: string): MenuItem[] => [
        {
            label: 'Split right',
            icon: 'PanelRight',
            onSelect: () => splitPane(leafId, 'row'),
        },
        {
            label: 'Split down',
            icon: 'PanelBottom',
            onSelect: () => splitPane(leafId, 'col'),
        },
        // Equalize is only meaningful with ≥2 panes; on a single leaf it's a no-op, so
        // hide it. This menu (a click) is the reliable trigger — the Mod+Alt+= keybind is
        // eaten by the browser's zoom shortcut while a note editor is focused, which is
        // exactly when you want to equalize.
        ...(activeTab() && leafCount(activeTab()!.root) > 1
            ? [
                  {
                      label: 'Equalize panes',
                      icon: 'Columns3',
                      separatorBefore: true,
                      onSelect: () => equalizePanes(),
                  } as MenuItem,
              ]
            : []),
        {
            label: 'Close pane',
            icon: 'X',
            danger: true,
            separatorBefore: true,
            onSelect: () => closePane(leafId),
        },
    ]
    // The pane leaf currently showing this content id in the active tab. Lets an always-mounted
    // overlay (terminal) re-trigger its underlying pane's right-click menu — the overlay sits on
    // top of the pane-leaf, so the leaf's own onContextMenu never fires.
    const leafIdForContent = (content: string): string | undefined =>
        activeTab()
            ? leaves(activeTab()!.root).find(l => l.content === content)?.id
            : undefined
    // Right-click menu for an editor mark (spelling / grammar / property suggestions),
    // emitted by editor/contextMenu.ts as an 'bismuth-context-menu' event. Rendered with the
    // SAME <ContextMenu> component as the pane menu — one menu style across the app.
    const [editorMenu, setEditorMenu] = createSignal<{
        x: number
        y: number
        items: MenuItem[]
        quickActions?: QuickAction[]
    } | null>(null)
    // The "+" toolbar create-chooser menu (same <ContextMenu> surface as the others).
    const [createMenu, setCreateMenu] = createSignal<{
        x: number
        y: number
        items: MenuItem[]
    } | null>(null)
    onMount(() => {
        const onCtx = (e: Event) => {
            const d = (
                e as CustomEvent<{
                    x: number
                    y: number
                    items: MenuItem[]
                    quickActions?: QuickAction[]
                }>
            ).detail
            setEditorMenu({
                x: d.x,
                y: d.y,
                items: d.items,
                quickActions: d.quickActions,
            })
        }
        window.addEventListener('bismuth-context-menu', onCtx)
        // The editor's emoji rail button can't reach the picker directly (it's a CodeMirror extension),
        // so it dispatches this window event; we run the same picker the command palette does. A table
        // cell passes its own `insert` — its nested editor isn't the focused note view (#67).
        const onEmoji = (e: Event) => {
            const insert = (
                e as CustomEvent<
                    { insert?: (char: string) => boolean } | undefined
                >
            ).detail?.insert
            void runEmojiLibrary(insert)
        }
        window.addEventListener('bismuth-open-emoji-library', onEmoji)
        onCleanup(() => {
            window.removeEventListener('bismuth-context-menu', onCtx)
            window.removeEventListener('bismuth-open-emoji-library', onEmoji)
        })
    })

    // Warm the lazy editor chunk (FileView → Editor → @codemirror/* + harper glue,
    // ~117 KB gz) and the terminal chunk (Terminal → @xterm/*) during idle while the
    // graph home tab is showing, so the FIRST note/terminal open doesn't pay the
    // download+parse on the critical path. Fire-and-forget.
    onMount(() => {
        const warm = () => {
            void import('./FileView')
            void import('./Terminal')
        }
        const ric = (
            globalThis as { requestIdleCallback?: (cb: () => void) => void }
        ).requestIdleCallback
        if (ric) ric(warm)
        else setTimeout(warm, 800)
    })

    // The graph is a single persistent element that morphs between two slots: the
    // sidebar square (when a file/settings tab is active) and the full main pane
    // (when on an empty/new tab). One WebGL context stays alive; we just animate
    // its bounding box between the two slot rectangles.
    let sidebarSlot: HTMLDivElement | undefined
    let mainSlot: HTMLDivElement | undefined
    let floater: HTMLDivElement | undefined

    // Deduped (inflight.ts): a mount fetch and the first structural SSE's debounced
    // scheduleGraphRefresh() can both want a /graph round trip within the same window at boot —
    // sharing one in-flight request instead of firing a second is what brings boot down to a
    // single GET /graph.
    const refreshGraph = dedupeInflight(async () => {
        const g = await api.graph()
        // A graph-dirty SSE event hands us a fresh graph whose lazy `views` layouts are
        // undefined, which would force a redundant /graph/views refetch + relayout in
        // 2nd/3rd brain modes. When the structure is unchanged (only content/positions
        // moved), carry the previous views over so the view-layout effect stays satisfied.
        // If structure changed at all, do NOT carry over — correctness first (the stale
        // layout would strand new/removed nodes).
        const prev = graph()
        const next =
            g.views === undefined &&
            prev.views &&
            viewCacheStructureSig(prev) === viewCacheStructureSig(g)
                ? { ...g, views: prev.views }
                : g
        setGraph(next)
        // A rough layout is shown, never cached: the next boot paints the settled one.
        if (g.layoutPending) return
        writeCache(scopedKey(GRAPH_CACHE_KEY, cacheScope()), {
            nodes: g.nodes,
            edges: g.edges,
        })
    })

    // The backend computes the dedicated 2nd/3rd-brain layouts lazily (GET /graph/views),
    // since "both" mode doesn't need them. When the user switches to a brain mode whose
    // layout isn't loaded yet, fetch it once and merge it in. Throttled so a not-yet-ready
    // layout can't cause a fetch storm; applyView falls back to full-graph positions until
    // the layout lands.
    // Dedupe concurrent fetches with an in-flight guard, but NEVER permanently skip. The old
    // time-throttle could swallow the one fetch needed right after a graph change — e.g. adding a memory
    // note invalidates the cached view layouts, and if a fetch had happened <2s earlier the refetch was
    // dropped, leaving the brain view stuck on the fallback full-graph positions (the off-center
    // "crescent"). The trigger effect re-fires on every graph change, so the in-flight guard alone
    // prevents a fetch storm while still self-healing after each change.
    let viewFetchInFlight = false
    const ensureViewLayouts = async () => {
        if (viewFetchInFlight) return
        viewFetchInFlight = true
        try {
            const views = await api.graphViews()
            setGraph(g => ({ ...g, views }))
        } catch {
            // leave views absent — the graph renders with full-graph positions until the next attempt
        } finally {
            viewFetchInFlight = false
        }
    }

    // The graph is a visualization, not the source of truth — it can update a beat
    // after edits settle. Even with server-side `dirty` gating, a burst of real
    // structural changes can fire several graph-dirty events in quick succession;
    // debouncing collapses them into one rebuild (~100-150ms each) instead of a
    // flicker.
    const scheduleGraphRefresh = debounce(
        () => {
            refreshGraph()
        },
        () => settings.graph.refreshDebounceMs,
        // Ceiling, mirroring the backend's own flushDelayMs: a resetting debounce with no cap
        // is re-armed by every concurrent write (a daemon cron, another pane's autosave), so a
        // rename's structural refresh could be deferred indefinitely rather than merely coalesced.
        { maxWait: () => settings.graph.refreshDebounceMs * 4 },
    )

    // No "you" hub in any mode (see selectDisplayGraph in graph/displayGraph.ts) — it used to be
    // frontend-injected here for 2nd/3rd/both too, but read as noise floating at the origin next
    // to real vault/memory structure.
    const displayGraph = createMemo<GraphData>(() =>
        // `activeId` feeds the local lens only: the focused note's graph id (path minus ".md").
        selectDisplayGraph(mode(), {
            graph: graph(),
            local: graphLocal(),
            activeId: focusedContent()
                ? focusedContent()!.replace(/\.md$/i, '')
                : null,
        }),
    )

    const noteCandidates = createMemo<NoteCandidate[]>(() =>
        graph()
            .nodes.filter(n => n.kind === 'note')
            .map(n => ({ label: n.label, path: n.id, folder: n.folder })),
    )

    const tagCandidates = createMemo<string[]>(() =>
        graph()
            .nodes.filter(n => n.kind === 'tag')
            .map(n => n.label.replace(/^#/, '')),
    )

    // The 3rd brain's notes, powering the `~slug` memory-reference picker (memoryRef.ts) in both the
    // note editor and the chat composer. This is ALSO the feature's daemon gate, for free: memory is
    // only a graph source while `settings.daemon.enabled` is on (server.ts only points at
    // <vault>/.daemon/memory when it is), so with the daemon off there are no `memory` nodes → no
    // candidates → the `~` popup never opens.
    const memoryCandidates = createMemo<MemoryCandidate[]>(() =>
        graph()
            .nodes.filter(n => n.kind === 'memory')
            .map(n => ({ label: n.label, slug: memorySlugFromNodeId(n.id) })),
    )

    // Append a brand-new tab showing `content` and make it active. The "new" branch of
    // decideOpen's decision — i.e. the default outcome of opening a note (see openFile).
    // The "replace" branch: the active tab is a "New tab" (panes.ts isNewTab), so `content` loads
    // into its one pane instead of opening beside it. Recorded as a navigation of that pane, so
    // Back returns to the graph.
    const openInPlace = (tabId: string, leafId: string, content: string) => {
        updateTab(tabId, t => ({
            ...t,
            root: setContent(t.root, leafId, content),
            focusId: leafId,
        }))
        recordNav(leafId, content)
    }
    const openInFreshTab = (content: string) => {
        const tab = makeTab(content)
        setTabs(ts => [...ts, tab])
        setActiveTabId(tab.id)
        recordNav(tab.root.id, content)
    }
    // Open a content id in a NEW tab — always (#56: opening a note must never clobber the tab
    // you're on). If the active tab's focused pane already shows it, do nothing; if it's
    // already open in some tab (this one, in another pane, or a different tab entirely) we
    // focus that tab/pane instead of spawning a duplicate. On a "New tab" it loads in place
    // (decideOpen's "replace"). Otherwise: fresh tab. This is the
    // path for wikilinks, the file tree, the quick switcher, graph-node clicks, search results
    // and daily notes.
    // Companion redirect (binary-files plan, Task 2 + fix 1): a binary's tag-carrying companion
    // note `<file>.md` is an implementation detail, hidden from the tree — opening it from
    // ANYWHERE (a graph node whose id drops the .md, the Cmd+O switcher, a wikilink click, a
    // Bases card click, app-control's openTab) opens the binary's own preview tab instead.
    // Guarded against the orphan rule (plan "Rulings made without asking"): a companion whose
    // binary sibling was deleted outside the app is just a normal note, so the redirect only
    // fires when `vaultTree()` — the same warm /tree cache FileTree/the switcher already read
    // off, no extra fetch — still lists the binary. A non-companion path (including every
    // sentinel tab id — `binaryForCompanion` requires a `.md`-stripped path that is itself an
    // image/pdf) returns unchanged, so this is a safe no-op everywhere else it's applied.
    const resolveCompanionTarget = (path: string): string => {
        const bin = binaryForCompanion(path)
        return bin && vaultTree().some(e => e.kind === 'file' && e.path === bin)
            ? bin
            : path
    }
    const openFile = (path: string) => {
        const target = resolveCompanionTarget(path)
        const decision = decideOpen(tabs(), activeTab(), target)
        switch (decision.kind) {
            case 'noop':
                return
            case 'focus':
                setActiveTabId(decision.tabId)
                updateTab(decision.tabId, t => ({
                    ...t,
                    focusId: decision.leafId,
                }))
                return
            case 'replace':
                openInPlace(decision.tabId, decision.leafId, target)
                return
            case 'new':
                openInFreshTab(target)
                return
        }
    }
    // Open a content id for a TOOL surface (settings/terminal/export/graph/daemon/new-chat).
    // It opens exactly like a file: already shown somewhere → focused, on a "New tab" → in its
    // place, otherwise a new tab, so a tool never replaces a pane of a split either.
    const openTool = openFile
    // New Tab (Cmd+T): a window holds at most one "New tab" (panes.ts isNewTab), so when one is
    // open, Cmd+T focuses it; otherwise a fresh home tab (settings.homePage, else the graph).
    const newTab = () => {
        const existing = findNewTab(tabs())
        if (existing) {
            setActiveTabId(existing.id)
            return
        }
        const content = homeContent(settings.homePage)
        const tab = makeTab(content)
        setTabs(ts => [...ts, tab])
        setActiveTabId(tab.id)
        recordNav(tab.root.id, content)
    }
    const openSettings = () => openTool(SETTINGS_FILE)
    const openTerminal = () => openTool(TERMINAL_PREFIX + crypto.randomUUID())
    // An empty pane's picked action (EmptyPane) fills THAT pane, never the focused one or a new
    // tab: its buttons stop mousedown propagation (so the pane is not focused first), so routing
    // through the focused pane would land in the wrong (previously focused) pane. `file` opens the
    // Cmd+O switcher with this pane as its target (switcherTarget, consumed by openFromSwitcher).
    const [switcherTarget, setSwitcherTarget] = createSignal<{
        tabId: string
        leafId: string
    } | null>(null)
    const fillPane = (tabId: string, leafId: string, content: string) => {
        const next = fillLeaf(tabs(), tabId, leafId, content)
        if (!next) return false
        batch(() => {
            setTabs(next)
            setActiveTabId(tabId)
        })
        recordNav(leafId, content)
        return true
    }
    const fillEmptyLeaf = (leafId: string, action: EmptyPaneAction) => {
        const tabId = activeTabId()
        if (!tabId) return
        if (action === 'file') {
            setSwitcherTarget({ tabId, leafId })
            openSwitcher()
            return
        }
        const prefix = action === 'chat' ? CHAT_PREFIX : TERMINAL_PREFIX
        fillPane(tabId, leafId, prefix + crypto.randomUUID())
    }
    // The switcher's pick: into the empty pane that opened it, else (no target, or that pane closed
    // meanwhile) the ordinary open.
    const openFromSwitcher = (path: string) => {
        const target = switcherTarget()
        setSwitcherTarget(null)
        if (target && fillPane(target.tabId, target.leafId, resolveCompanionTarget(path)))
            return
        openFile(path)
    }
    // A switcher closed without a pick (Escape, a click away) drops its target, so the next open
    // from anywhere else behaves as usual.
    createEffect(() => {
        if (!switcherOpen()) setSwitcherTarget(null)
    })
    // "Search" (sidebar icon / palette command / native menu) opens the SAME Cmd+O switcher
    // takeover — there is no separate ::search tab anymore (#8: "the search tab and the cmd+o
    // should be the same thing. all of it should be how cmd+o works.").
    const openSearch = () => openSwitcher()
    const openExport = (path: string) => openTool(EXPORT_PREFIX + path)
    const newNote = () =>
        window.dispatchEvent(
            new CustomEvent('bismuth-new', { detail: { kind: 'file' } }),
        )
    const newFolder = () =>
        window.dispatchEvent(
            new CustomEvent('bismuth-new', { detail: { kind: 'dir' } }),
        )
    // A new base is a `.base.jsonl` seeded with its config on line 1 (an older base is a `.md`
    // with `type: base` frontmatter) — FileTree.doCreate writes the template, same path as
    // New note (just a different `kind`).
    const newBase = () =>
        window.dispatchEvent(
            new CustomEvent('bismuth-new', { detail: { kind: 'base' } }),
        )
    // Export the current tab: open the export tab for the focused file. Falls back to the
    // active tab's content for single-pane tabs, so "export" acts on whatever you're on.
    // Only real, exportable documents (note/base/sheet/drawing) qualify — sentinels like the
    // graph/calendar/terminal can't be exported, so we nudge instead.
    const exportActive = () => {
        const at = activeTab()
        const fallback = at && at.root.kind === 'leaf' ? at.root.content : null
        const c = focusedContent() ?? fallback
        if (c && !isSentinel(c) && isExportable(c)) {
            openExport(c)
            return
        }
        pushToast('Open a note, base, or sheet to export it')
    }
    // Resolve the active note's path, then hand the detection (toast progress included) to
    // ai/detectAiActive.ts, which stays out of the boot bundle's detector import.
    const detectAiActive = () => {
        const at = activeTab()
        const fallback = at && at.root.kind === 'leaf' ? at.root.content : null
        const c = focusedContent() ?? fallback
        const path = c && !isSentinel(c) && c.endsWith('.md') ? c : null
        return detectAi({
            path,
            read: p => api.read(p),
            pushToast,
            updateToast,
            dismissToast,
        })
    }
    // Emoji library: pop the grid picker (the SAME gallery the icon-field completion uses, sourced to
    // emoji only) and insert the chosen glyph. The always-visible home for the full library — reached
    // from the command palette and from the quick-action RAIL beside any editor / table-cell context
    // menu (#67), instead of a buried "Open emoji gallery" row in the `:emoji` completion popup (which
    // outranked real matches like `:rocket`). Dynamically imported so the icon gallery stay
    // off the entry chunk.
    //
    // `insert` overrides WHERE the glyph lands. Default = the last-focused note editor's caret; a
    // table cell passes its own, since its nested editor never becomes the focused view. Returning
    // false (nothing to insert into) → a toast.
    const runEmojiLibrary = async (insert?: (char: string) => boolean) => {
        const [{ openGallery }, sources] = await Promise.all([
            import('./ui/gallery/galleryStore'),
            import('./ui/gallery/sources'),
        ])
        const char = await openGallery({
            source: sources.emojiSource,
            title: 'Emoji',
        })
        if (!char) return
        const placed = insert
            ? insert(char)
            : insertIntoFocusedEditor(char, char.length)
        if (!placed) pushToast('Open a note to insert an emoji')
    }
    // The palette/command binding. Kept ARG-LESS on purpose: command actions are invoked from click
    // handlers that would otherwise pass a MouseEvent straight into `insert`.
    const openEmojiLibrary = () => {
        void runEmojiLibrary()
    }
    // New window: reopen the CURRENT folder/backend in a new window, pinned to this
    // window's backend via ?api= (so it survives even if this window later opens a
    // different folder). A clean URL (only ?api=) — no other query state carries over.
    const newWindow = async () => {
        const url = new URL(globalThis.location.href)
        url.search = ''
        url.searchParams.set('api', apiBase())
        if (!(await openAppWindow(url.pathname + url.search)))
            pushFailureToast("Couldn't open a new window")
    }
    // Open folder: a chosen folder becomes its own brain in a new window. The backend
    // spawns a sibling server pointed at the folder (process-per-vault); we open a window
    // whose frontend talks to it via ?api=. Browser uses a typed-path modal; a native OS
    // picker is a desktop-build enhancement. The modal stays open on failure so the path
    // can be retried.
    const folderPromptOpen = () => modal() === 'folder'
    const openFolder = async () => {
        // Desktop: native OS folder picker. Browser: typed-path modal (no picker can yield
        // a server-accessible path there).
        if (isTauri()) {
            const picked = await pickFolder()
            // A cancel is silent; a FAILED picker must say so. Treating the two alike is what made
            // this command a silent no-op in a packaged build (github issue #6).
            if (picked.status === 'error') {
                pushFailureToast(`Couldn't open the folder picker: ${picked.message}`)
                return
            }
            if (picked.status === 'picked') await doOpenFolder(picked.path)
            return
        }
        openModal('folder')
    }
    const doOpenFolder = async (folder: string) => {
        try {
            const { url } = await api.openFolder(folder)
            const win = new URL(globalThis.location.href)
            win.search = '' // drop any inherited ?api= before pinning the new backend
            win.searchParams.set('api', url)
            if (!(await openAppWindow(win.pathname + win.search))) {
                pushFailureToast("Folder server started, but the window couldn't open")
                return // keep the modal open for a retry
            }
            // Remember this as the last-opened vault so the next cold launch reopens it.
            void rememberLastVault(folder)
            closeModal('folder')
        } catch (e) {
            pushFailureToast(`Open folder failed: ${(e as Error).message}`, e)
        }
    }
    // Daemon owner picker. A small modal that lists heartbeating devices and
    // writes owner.json via POST /daemon/owner (owner.json is the single source of truth).
    const daemonOwnerOpen = () => modal() === 'daemon-owner'
    const openDaemonOwner = () => openModal('daemon-owner')
    // Daemon install/repair panel. Idempotent, adopt-only setup: shows
    // installed/running/owner and runs POST /daemon/setup (does nothing if already installed).
    const daemonSetupOpen = () => modal() === 'daemon-setup'
    const openDaemonSetup = () => openModal('daemon-setup')
    // "Update daemon" command — POST /daemon/update (re-registers the launchd/systemd service;
    // idempotent, no git pull — the daemon binary updates WITH the app). Reports via a toast.
    const updateDaemon = async () => {
        const id = pushToast('Re-registering the daemon service…', undefined, 0)
        try {
            const r = await api.daemonUpdate()
            updateToast(
                id,
                r.ok
                    ? 'Daemon service re-registered (it updates with the app)'
                    : `Daemon update failed: ${r.error || 'unknown error'}`,
                5000,
            )
        } catch {
            updateToast(id, "Couldn't update the daemon", 5000)
        }
    }
    // Machine-wide bismuth CLI + MCP install panel (idempotent, version-gated ensure).
    const bismuthInstallOpen = () => modal() === 'bismuth-install'
    const openBismuthInstall = () => openModal('bismuth-install')
    // Free agent: download opencode + default chats to Zen Free (rotating).
    const freeAgentSetupOpen = () => modal() === 'free-agent-setup'
    const openFreeAgentSetup = () => openModal('free-agent-setup')
    // Manual "Update Bismuth" command — for when the UpdateBanner was dismissed/missed. Checks
    // fresh, then starts the shared run (updateRun.ts) the banner uses, handing it this toast as
    // its progress toast. Mid-run it only brings that toast back. Cleanly says "up to date" when
    // there's nothing to pull (incl. dev).
    const updateApp = async () => {
        if (updateRun()) return showUpdateToast()
        const id = pushToast('Checking for a Bismuth update…', undefined, 0)
        let status
        try {
            status = await api.updateStatus()
        } catch {
            updateToast(id, "Couldn't reach the update service", 4000)
            return
        }
        if (!status.available) {
            // available:false has several causes — only "no reason" means genuinely up to date.
            // A reason (TCC access-denied / non-source build / missing repo) means we COULDN'T check,
            // so say that honestly instead of falsely claiming it's up to date.
            const r = status.reason
            const msg = !r
                ? 'Bismuth is up to date'
                : r === 'not-a-source-build'
                  ? "This build can't self-update (not built from source)"
                  : r === 'access-denied'
                    ? "Can't read the update source — grant Bismuth Files & Folders access in System Settings"
                    : r === 'no-upstream'
                      ? 'No upstream configured to update from'
                      : "Update source unavailable — couldn't check for updates"
            updateToast(id, msg, 6000)
            return
        }
        updateToast(
            id,
            `Updating Bismuth (${plural(status.behind, 'commit')} behind)…`,
        )
        void applyUpdateAndRelaunch({ toastId: id })
    }
    // "Cancel Bismuth update" — the same cancel as the banner's and the progress toast's.
    const cancelAppUpdate = () => {
        if (!updateRun()) pushToast('No Bismuth update is running')
        else void cancelUpdate()
    }
    // Custom spellcheck dictionary editor — view/remove the user's added words.
    const editDictionaryOpen = () => modal() === 'edit-dictionary'
    const openEditDictionary = () => openModal('edit-dictionary')
    // "Connect Google Calendar" panel — OAuth connect/disconnect/status for two-way sync.
    // The `run:` command awaiting approval in the status-trust dialog (shell/StatusTrustDialog).
    const [pendingTrust, setPendingTrust] = createSignal('')
    const confirmTrust = () => {
        const command = pendingTrust()
        closeModal('status-trust')
        api.trustStatusCommand(command)
            .then(() => statusFeed.refresh())
            .catch(e =>
                pushFailureToast(`couldn't approve command: ${serverErrorText(e)}`, e),
            )
    }
    const gcalConnectOpen = () => modal() === 'gcal-connect'
    const openGcalConnect = () => openModal('gcal-connect')
    // "Sync Google Calendar" command — two-way sync with the configured base.
    const gcalSync = async () => {
        const id = pushToast('Syncing Google Calendar…', undefined, 0)
        try {
            updateToast(id, summarizeSync(await api.gcalSync()), 4000)
        } catch (e) {
            updateToast(id, `sync failed: ${(e as Error).message}`, 6000)
        }
    }
    // Direct "Disconnect Google Calendar" command (revoke + wipe stored tokens).
    const gcalDisconnect = async () => {
        try {
            await api.gcalDisconnect()
            pushToast('Disconnected from Google Calendar')
        } catch (e) {
            pushFailureToast(`Disconnect failed: ${(e as Error).message}`, e)
        }
    }
    // Create a blank document (.draw / .sheet) and open it. Falls back to a unique name on collision.
    const newDoc = async (base: string, ext: string) => {
        let path = `${base}.${ext}`
        try {
            await api.create(path, 'file')
        } catch {
            path = `${base}-${crypto.randomUUID().slice(0, 6)}.${ext}`
            await api.create(path, 'file')
        }
        openFile(path)
    }
    const newSpreadsheet = () => void newDoc('Spreadsheet', 'sheet')
    const newDrawing = () => void newDoc('Drawing', 'draw')
    // The "+" create chooser: one menu listing every creatable artifact (note, folder,
    // base, spreadsheet, drawing) plus each configured daily-note type. Items reuse the
    // bound create commands so there's a single source of truth for labels/icons/actions.
    // Anchored under the toolbar button it was launched from; a fixed top-left fallback
    // covers palette/no-event invocations.
    const openCreateMenu = (e?: MouseEvent) => {
        const map = commands()
        const items: MenuItem[] = []
        const pushCmd = (id: string) => {
            const c = map.get(id)
            if (c)
                items.push({
                    label: c.label,
                    icon: c.icon,
                    onSelect: () => c.action(),
                })
        }
        pushCmd('new-note')
        pushCmd('new-folder')
        // "New base" expands to a submenu — one entry per Bases view kind — each seeding a
        // base with that view via the same bismuth-new → FileTree.doCreate path.
        items.push({
            label: 'New base',
            icon: 'Database',
            submenu: BASE_VIEW_KINDS.map(v => ({
                label: v.label,
                icon: v.icon,
                onSelect: () =>
                    window.dispatchEvent(
                        new CustomEvent('bismuth-new', {
                            detail: { kind: 'base', view: v.view },
                        }),
                    ),
            })),
        })
        pushCmd('new-spreadsheet')
        pushCmd('new-drawing')
        pushCmd('new-chat')
        const hadStatic = items.length > 0
        // Separator before the FIRST daily note that actually resolves (not the first
        // config — some may not bind, e.g. a config with a blank id is skipped).
        let hadDaily = false
        for (const dn of settings.dailyNotes ?? []) {
            const c = map.get(`daily-note:${dn.id}`)
            if (!c) continue
            items.push({
                label: c.label,
                icon: c.icon,
                separatorBefore: hadStatic && !hadDaily,
                onSelect: () => c.action(),
            })
            hadDaily = true
        }
        const rect = (
            e?.currentTarget as HTMLElement | null
        )?.getBoundingClientRect()
        const x = rect ? rect.left : 8
        const y = rect ? rect.bottom + 4 : 48
        setCreateMenu({ x, y, items })
    }
    // Open the Knowledge Graph as its own tab (focuses the existing graph tab if already open).
    const openGraph = () => openTool(GRAPH_TAB)
    // Open the daemon page as its own tab (focuses the existing one if already open) — same
    // one-sentinel-tab idiom as openGraph/openSearch/openSettings above. The inbox lives on that
    // page, so the inbox toast's "Review", the status-bar inbox readout and `open-inbox` land here.
    const openDaemon = () => openTool(DAEMON_TAB)
    const openFeedback = () => openTool(FEEDBACK_TAB)
    // Deduped (inflight.ts): mount, the SSE-triggered refresh and the poll interval below can all
    // want a /daemon/pages round trip within the same tick at boot — share one in-flight request.
    const refreshInbox = dedupeInflight(() => refreshDaemonPages(openDaemon))
    // Open a fresh chat session in its own tab (a new uuid each time, so every
    // invocation is a distinct conversation rather than re-focusing an old one).
    const newChat = () => openTool(CHAT_PREFIX + crypto.randomUUID())
    // Cmd+K quick ask: anchored at the caret when the focus is inside a CodeMirror note editor,
    // else at the top of the focused pane. Already open → focus its composer instead of a second one.
    const quickAsk = () => {
        if (quickAskOpen()) {
            // `.cm-content` is the composer's CodeMirror (a third-party class, never hashed).
            document
                .querySelector<HTMLElement>('[data-quick-ask] .cm-content')
                ?.focus()
            return
        }
        if (isChatSurface(focusedContent())) return
        const active = document.activeElement
        const view =
            active instanceof HTMLElement
                ? (EditorView.findFromDOM(active) ??
                  EditorView.findFromDOM(
                      active.closest<HTMLElement>('.cm-editor') ?? active,
                  ))
                : null
        // Only the note Editor provides notePathFacet; the chat composer, Bases fields and table
        // cell editors are CodeMirror too, and `[ insert ]` must never write into those.
        const notePath = view?.state.facet(notePathFacet) ?? null
        if (view && view.hasFocus && notePath !== null) {
            openQuickAsk({
                kind: 'caret',
                view,
                pos: view.state.selection.main.head,
                notePath,
                key: notePath,
            })
            return
        }
        // Keyed by what the focused pane shows, so Cmd+K over the same file resumes its chat too.
        openQuickAsk({
            kind: 'pane',
            leafId: activeTab()?.focusId ?? null,
            key: focusedContent(),
        })
    }
    // `[ open in chat ]`: a chat continues in its own tab — the quick-ask popover's (same id) and the
    // daemon page's (a new id its live session was moved to, chatSessions.ts `moveChatSession`).
    // The tab is added before the popover lets go of the id, so the retained set never loses it
    // (no reconnect).
    const openChatInTab = (chatId: string) => {
        const active = activeTab()
        if (active && isNewTab(active)) {
            openInPlace(active.id, active.root.id, CHAT_PREFIX + chatId)
            return
        }
        const tab = makeTab(CHAT_PREFIX + chatId)
        batch(() => {
            setTabs(ts => [...ts, tab])
            setActiveTabId(tab.id)
        })
        recordNav(tab.root.id, CHAT_PREFIX + chatId)
    }
    // No empty state: if every tab ever closes (via any path — close, drag-detach, prune), reopen
    // the graph home tab. The close handler already swaps atomically; this is the catch-all.
    createEffect(() => {
        if (tabs().length === 0) openGraph()
    })
    const openDailyNote = async (id: string) => {
        try {
            const { path } = await api.dailyNote(id)
            openFile(path)
        } catch (e) {
            pushFailureToast(`Daily note failed: ${(e as Error).message}`, e)
        }
    }
    // Archive (permanently delete) completed/cancelled tasks. "archiveTasks" targets the
    // active note; "archiveAllTasks" sweeps the whole vault. Git retains the history.
    const archiveError = (e: unknown) =>
        pushFailureToast(`Archive failed: ${(e as Error).message}`, e)
    const archiveTasks = async () => {
        const at = activeTab()
        const fallback = at && at.root.kind === 'leaf' ? at.root.content : null
        const c = focusedContent() ?? fallback
        if (!c || isSentinel(c) || !c.endsWith('.md')) {
            pushToast('Open a note to archive its completed tasks')
            return
        }
        try {
            const { removed } = await api.archiveTasks(c)
            pushToast(
                removed > 0
                    ? `Archived ${plural(removed, 'completed task')}`
                    : 'No completed tasks to archive',
            )
        } catch (e) {
            archiveError(e)
        }
    }
    const archiveAllTasks = async () => {
        try {
            const { removed, files } = await api.archiveTasks()
            pushToast(
                removed > 0
                    ? `Archived ${plural(removed, 'task')} across ${plural(files, 'note')}`
                    : 'No completed tasks to archive',
            )
        } catch (e) {
            archiveError(e)
        }
    }
    // The catalog->action binding both the toolbar and the command palette consume.
    const commands = () =>
        bindCommands(
            {
                openSettings,
                openTerminal,
                openSearch,
                newNote,
                newFolder,
                newBase,
                newSpreadsheet,
                newDrawing,
                openCreateMenu,
                createMenuOpen: () => createMenu() !== null,
                openGraph,
                openDaemon,
                openFeedback,
                setMode,
                toggleGraphLocal,
                graphLocalOn: graphLocal,
                openDailyNote,
                equalizePanes,
                splitPaneRight,
                splitPaneDown,
                closeFocusedPane,
                focusPaneLeft,
                focusPaneRight,
                focusPaneUp,
                focusPaneDown,
                toggleSidebar,
                toggleTabRail,
                moveSidebarSide,
                moveTabRailSide,
                toggleStatusBar,
                togglePdfDarkMode,
                openFolder,
                newWindow,
                exportActive,
                detectAiActive,
                newTab,
                closeActiveTab,
                reopenClosedTab,
                historyBack,
                historyForward,
                openDaemonOwner,
                openDaemonSetup,
                updateDaemon,
                openBismuthInstall,
                openFreeAgentSetup,
                updateApp,
                cancelAppUpdate,
                openEditDictionary,
                archiveTasks,
                archiveAllTasks,
                gcalConnect: openGcalConnect,
                gcalSync,
                gcalDisconnect,
                newChat,
                quickAsk,
                openEmojiLibrary,
                zoomIn,
                zoomOut,
                zoomReset,
            },
            settings.dailyNotes,
        )

    // Native macOS menu bar (Tauri only) — the "File" menu and friends, wired to the same
    // command handlers as the palette so both surfaces stay in sync. No-op in the browser.
    // Re-runs when a File-menu keybinding changes so the menu shows the live shortcut.
    createEffect(() => {
        const kb = settings.keybindings
        void installAppMenu(
            {
                openFolder,
                newWindow,
                newNote,
                newFolder,
                newBase,
                exportActive,
                openSettings,
                openSearch,
            },
            {
                openFolder: toMenuAccelerator(kb['open-folder']),
                newWindow: toMenuAccelerator(kb['new-window']),
                exportActive: toMenuAccelerator(kb['export']),
            },
        )
    })

    // Apply settings to the document as CSS custom properties (theme, accent, fonts,
    // and all appearance/ui sizing/spacing). The mapping lives in settingsCssVars so
    // adding a CSS-driven setting is one line there + one var() in the stylesheet.
    createEffect(() => {
        // Wait for the real settings + custom themes: projecting DEFAULTS first would strip the
        // first-paint script's cached vars and flip the theme twice.
        if (!settingsHydrated() || !customThemesLoaded()) return
        const vars = settingsToCssVars(settings)
        setCssVars(vars)
        // color-scheme (light/dark, for native controls + scrollbars) rides in the map as
        // --color-scheme and setCssVars applies it.
        // Cache the computed vars so index.html's inline script can paint the theme before
        // the bundle even loads next launch (no flash of the default fallback theme).
        writeCache(THEME_VARS_KEY, vars)
    })
    // Per-vault app icon → favicon + window/document title. Live: re-runs whenever
    // settings.appearance.icon changes (SSE re-hydrate → reactive store).
    createEffect(() => {
        const href = `/logos/${settings.appearance.icon}.svg`
        const link = document.getElementById(
            'app-favicon',
        ) as HTMLLinkElement | null
        if (link) link.href = href
    })
    // The macOS dock icon is set natively at startup from settings.yaml's
    // appearance.icon (see src-tauri/src/lib.rs) — doing it from the webview after
    // first paint blanks the WKWebView on macOS, so it is intentionally NOT done here.
    document.title = 'Bismuth'
    // The core→frontend control channel (app/src/uiControlClient.ts). Assigned in onMount below (once
    // the tab helpers it drives exist); the persistence effect heartbeats through it when live.
    let uiControl: UiControlHandle | null = null
    // Build the tab/pane snapshot the `list-tabs` command returns AND the /ui/windows heartbeat uses.
    // Cheap (tabs are few); terminals get a 1-based index so their labels read "Terminal N".
    const listTabsSnapshot = (): UiTabsSnapshot => {
        let termIndex = 0
        const active = activeTabId()
        const outTabs = tabs().map(t => {
            const ls = leaves(t.root)
            const leafSummaries = ls.map(l => {
                const idx = l.content.startsWith(TERMINAL_PREFIX)
                    ? ++termIndex
                    : undefined
                return {
                    leafId: l.id,
                    content: l.content,
                    label: contentLabel(l.content, idx),
                    icon: contentIcon(l.content),
                    active: l.id === t.focusId,
                }
            })
            const focused =
                leafSummaries.find(s => s.active) ?? leafSummaries[0]
            return {
                tabId: t.id,
                label: t.name || focused?.label || '',
                active: t.id === active,
                leaves: leafSummaries,
            }
        })
        return { tabs: outTabs, activeTabId: active }
    }
    // Persist tab/pane layout whenever it changes. On a cold launch the startup logic above decides
    // NOT to restore it (stashing it for Cmd+Shift+T instead); on a reload it's restored as-is. The
    // same signal read also heartbeats the control channel (one extra send, no new state).
    createEffect(() => {
        writeRaw(TABS_STORAGE_KEY, serializeTabs(tabs(), activeTabId()))
        uiControl?.heartbeat(listTabsSnapshot())
    })
    // Stack of what closed in this window's session, for "Reopen closed tab" (Cmd+Shift+T):
    // whole tabs (the tab X, the Close-tab command, a tab's last pane) with their split layout and
    // rail index, and single panes closed out of a split (Cmd+W), which go back beside their old
    // sibling (closedStack.ts). Session-only.
    let closedStack: ClosedEntry[] = []
    const closedWithDaemonChat = new WeakSet<Tab>()
    // Close one tab by id (its whole pane tree goes with it), recording it for reopen.
    const closeTabById = (id: string) => {
        const closing = tabs().find(t => t.id === id)
        if (closing) {
            // Closing the tab that holds an armed daemon chat: Reopen Closed Tab brings that
            // conversation back (daemonChatArm.ts resumeDaemonChat), not a fresh one.
            if (
                daemonChatArmed() &&
                leaves(closing.root).some(l => l.content === DAEMON_TAB)
            )
                closedWithDaemonChat.add(closing)
            closedStack = pushClosed(closedStack, {
                kind: 'tab',
                tab: closing,
                index: tabs().indexOf(closing),
            })
        }
        setTabs(ts => {
            const i = ts.findIndex(t => t.id === id)
            if (i === -1) return ts
            const next = ts.filter(t => t.id !== id)
            // Never fall back to an empty state: closing the last tab reopens the home tab (`homeContent(settings.homePage)`, the graph by default) in its
            // place (atomic, so there's no flash of the old main-pane default view).
            if (next.length === 0) {
                const content = homeContent(settings.homePage)
                const home = makeTab(content)
                recordNav(home.root.id, content)
                setActiveTabId(home.id)
                return [home]
            }
            if (activeTabId() === id)
                setActiveTabId(next[Math.min(i, next.length - 1)]?.id ?? null)
            return next
        })
    }
    // Reopen the most recently closed tab, revived with fresh ids (via the persistence
    // round-trip so no id collides with a live pane), and focus it.
    const reopenClosedTab = (e?: Event) => {
        const entry = closedStack[closedStack.length - 1]
        if (entry) closedStack = closedStack.slice(0, -1)
        if (entry?.kind === 'pane') {
            const out = reopenPane(tabs(), entry)
            batch(() => {
                setTabs(sortPinned(out.tabs))
                setActiveTabId(out.tabId)
            })
            if (!histories.has(out.leafId)) recordNav(out.leafId, entry.leaf.content)
            return
        }
        const last = entry?.tab
        if (last) {
            const { tabs: revived } = deserializeTabs(
                serializeTabs([last], last.id),
                () => true,
            )
            const tab = revived[0]
            if (!tab) return
            // Panes closed out of this tab before it closed now point at its fresh ids.
            closedStack = remapClosed(closedStack, last, tab)
            // Back at its old place in the rail; insertTabAt keeps pins first.
            setTabs(ts => insertTabAt(ts, tab, entry.index))
            setActiveTabId(tab.id)
            // After setTabs, so the daemon page is already open when the resume mark lands.
            if (closedWithDaemonChat.has(last)) resumeDaemonChat(e)
            // Carry the closed tab's navigation history across the id-reviving round-trip so Cmd+[ /
            // Cmd+] still walk it. The revive assigns fresh leaf ids, but closeTabById never deleted the
            // old leaves' history entries — so map old→new leaf (leaves() walks in the same stable order
            // pre/post round-trip) and copy each stack onto the new id. Falls back to a fresh single-entry
            // history for any leaf that had none.
            const oldLeaves = leaves(last.root)
            const newLeaves = leaves(tab.root)
            newLeaves.forEach((nl, i) => {
                const prev = oldLeaves[i]
                    ? histories.get(oldLeaves[i].id)
                    : undefined
                if (prev)
                    histories.set(nl.id, {
                        stack: [...prev.stack],
                        idx: prev.idx,
                    })
                else recordNav(nl.id, nl.content)
            })
            return
        }
        // Nothing closed in THIS window's session — fall back to the most recently closed WINDOW
        // (persisted across windows + relaunch) and restore all of its tabs into this window.
        const blob = popClosedSession()
        if (!blob) return
        const { tabs: revived, activeTabId: revivedActive } = deserializeTabs(
            blob,
            () => true,
        )
        if (!revived.length) return
        setTabs(ts => sortPinned([...ts, ...revived]))
        setActiveTabId(revivedActive ?? revived[revived.length - 1].id)
        for (const t of revived)
            for (const l of leaves(t.root)) recordNav(l.id, l.content)
    }
    // Close the whole active tab (regardless of splits). Cmd+W closes the focused pane via
    // close-pane (which closes the tab when it's the last pane); this command always closes
    // the entire tab.
    const closeActiveTab = () => {
        const id = activeTabId()
        if (id) closeTabById(id)
    }
    const closeTab = (id: string, e: Event) => {
        e.stopPropagation()
        closeTabById(id)
    }

    // Open the core→frontend control channel now that the tab helpers it drives exist. Wires the
    // app-control actions (list/open/close/focus/rename/pin/reorder tabs, scroll a pane, run-command) to App state;
    // the blocklist + chat exclusion are enforced here (and again on the server) so opening a live
    // recursive Agent-SDK chat stays off the app-control surface.
    onMount(() =>
        setButtonRuntime(
            appButtonRuntime({
                getCommand: id => commands().get(id),
                daemonEnabled: () => settings.daemon.enabled,
            }),
        ),
    )

    onMount(() => {
        const handle = connectUiControl(resolveWindowId(), {
            listTabs: () => listTabsSnapshot(),
            openTab: ({ content }) => {
                // `newTab` is accepted for compatibility and ignored — opening a file never
                // replaces a pane any more (#56), so there is no other behaviour left to pick.
                if (typeof content !== 'string' || !content)
                    return { ok: false, error: 'missing content' }
                // A retired sentinel from an old script (`app open ::inbox`) lands on its modern
                // page, the same rewrite a restored layout gets (panes.ts LEGACY_CONTENT_IDS).
                const id = legacyContentId(content)
                if (id.startsWith(CHAT_PREFIX))
                    return {
                        ok: false,
                        error: 'opening chat tabs via app control is disabled',
                    }
                openFile(id)
                return { ok: true, opened: id }
            },
            closeTab: ({ tabId }) => {
                if (!tabs().some(t => t.id === tabId))
                    return { ok: false, error: `no tab "${tabId}"` }
                closeTabById(tabId)
                return { ok: true }
            },
            focusTab: ({ tabId }) => {
                if (!tabs().some(t => t.id === tabId))
                    return { ok: false, error: `no tab "${tabId}"` }
                setActiveTabId(tabId)
                return { ok: true }
            },
            renameTab: ({ tabId, name }) => {
                if (!tabs().some(t => t.id === tabId))
                    return { ok: false, error: `no tab "${tabId}"` }
                updateTab(tabId, t => ({ ...t, name }))
                return { ok: true }
            },
            pinTab: ({ tabId, pinned }) => {
                if (!tabs().some(t => t.id === tabId))
                    return { ok: false, error: `no tab "${tabId}"` }
                setTabs(ts => setTabPinned(ts, tabId, pinned))
                return { ok: true }
            },
            reorderTab: ({ tabId, index }) => {
                if (!tabs().some(t => t.id === tabId))
                    return { ok: false, error: `no tab "${tabId}"` }
                setTabs(ts => reorderTabs(ts, tabId, index))
                return { ok: true }
            },
            scrollPane: ({ tabId, leafId, op }) => {
                // Only the active tab's panes are mounted, so a background tab has nothing to
                // scroll: say so rather than silently focusing it.
                const tab = activeTab()
                if (!tab) return { ok: false, error: 'no tab is open' }
                if (tabId && tabId !== tab.id)
                    return {
                        ok: false,
                        error: tabs().some(t => t.id === tabId)
                            ? `tab "${tabId}" is not the active tab — run \`bismuth app focus ${tabId}\` first`
                            : `no tab "${tabId}"`,
                    }
                const id = leafId ?? tab.focusId
                const leaf = leaves(tab.root).find(l => l.id === id)
                if (!leaf)
                    return {
                        ok: false,
                        error: `no pane "${id}" in the active tab`,
                    }
                const root = document.querySelector<HTMLElement>(
                    leaf.content.startsWith(TERMINAL_PREFIX)
                        ? `[data-terminal-overlay="${CSS.escape(leaf.content)}"]`
                        : `[data-pane-leaf="${CSS.escape(leaf.id)}"]`,
                )
                const el = root && findScroller(root)
                if (!el)
                    return {
                        ok: false,
                        error: `nothing scrolls in pane "${contentLabel(leaf.content)}"`,
                    }
                if (op) el.scrollTop = targetTop(op, el)
                return {
                    ok: true,
                    result: {
                        leafId: leaf.id,
                        content: leaf.content,
                        ...scrollPosition(el),
                    },
                }
            },
            runCommand: async ({ id }) => {
                if (UI_CONTROL_BLOCKLIST.includes(id))
                    return {
                        ok: false,
                        error: `command "${id}" is not allowed via app control`,
                    }
                const cmd = commands().get(id)
                if (!cmd) return { ok: false, error: `unknown command "${id}"` }
                // Await before reporting ok:true — cmd.action() may be async (detect-ai, gcal-sync,
                // archive-tasks…), and a synchronous `ok:true` would tell the caller the task finished
                // before it had even started. An INTERACTIVE command (cmd.interactive — see
                // core/src/commands.ts's CommandSpec) only opens a modal for a person to finish; it stays
                // runnable (an agent opening it to show a user how is the point) but the reply says so
                // instead of implying the underlying task itself completed.
                await cmd.action()
                if (cmd.interactive) {
                    return {
                        ok: true,
                        interactive: true,
                        label: cmd.label,
                        note: `Opened "${cmd.label}" — this needs a person to finish it in the app.`,
                    }
                }
                return { ok: true }
            },
        })
        uiControl = handle
        handle.heartbeat(listTabsSnapshot()) // seed the window list before the first tab change
        onCleanup(() => handle.disconnect())
    })

    // Close a given pane of the active tab. Collapses its parent split; if it was the
    // last pane in the tab, the tab itself closes.
    const closePane = (leafId: string) => {
        const at = activeTab()
        if (!at) return
        const nextRoot = closeLeaf(at.root, leafId)
        if (nextRoot === null) {
            closeTabById(at.id)
            return
        }
        // A pane closed out of a split is reopenable into the same spot (closedStack.ts).
        const leaf = leaves(at.root).find(l => l.id === leafId)
        const place = leafPlace(at.root, leafId)
        if (leaf && place)
            closedStack = pushClosed(closedStack, {
                kind: 'pane',
                tabId: at.id,
                leaf,
                place,
            })
        const focusId = resolveFocus(nextRoot, at.focusId)
        updateActiveTab(t => ({ ...t, root: nextRoot, focusId }))
    }
    const closeFocusedPane = () => {
        const at = activeTab()
        if (at) closePane(at.focusId)
    }
    // Close whichever tab/pane holds a given terminal content id. Used when a terminal's
    // shell exits (its PTY closed cleanly): the tab goes away instead of respawning a
    // shell. Searches ALL tabs — unlike closePane, the exiting terminal may sit in a
    // background tab — and is a no-op if the id is no longer open.
    const closeTerminalContent = (content: string) => {
        for (const t of tabs()) {
            const leaf = leaves(t.root).find(l => l.content === content)
            if (!leaf) continue
            const nextRoot = closeLeaf(t.root, leaf.id)
            if (nextRoot === null) {
                closeTabById(t.id)
                return
            }
            setTabs(ts =>
                ts.map(x =>
                    x.id === t.id
                        ? {
                              ...x,
                              root: nextRoot,
                              focusId: resolveFocus(nextRoot, x.focusId),
                          }
                        : x,
                ),
            )
            return
        }
    }

    // Split a given pane; focus the new pane. The new pane starts empty; the user
    // fills it by dragging a file/pane onto it or opening something while focused.
    const splitPane = (leafId: string, dir: 'row' | 'col') => {
        updateActiveTab(t => {
            const { root, newLeafId } = splitLeaf(
                t.root,
                leafId,
                dir,
                EMPTY_PANE,
            )
            return { ...t, root, focusId: newLeafId }
        })
    }
    // No-arg wrappers over splitPane/focusNeighbor for the currently focused pane — shared by the
    // split-right/split-down/focus-pane-* keybindings (handleGlobalKeydown, below) and the
    // command-catalog ids of the same name (bindCommands, via the `commands` binding above), which
    // is how `bismuth app run split-right` etc. reach a running window.
    const splitFocusedPane = (dir: 'row' | 'col') => {
        const at = activeTab()
        if (at) splitPane(at.focusId, dir)
    }
    const splitPaneRight = () => splitFocusedPane('row')
    const splitPaneDown = () => splitFocusedPane('col')
    const focusPaneDir = (dir: Dir) => {
        const at = activeTab()
        if (!at) return
        const next = focusNeighbor(at.root, at.focusId, dir)
        if (next) updateActiveTab(t => ({ ...t, focusId: next }))
    }
    const focusPaneLeft = () => focusPaneDir('left')
    const focusPaneRight = () => focusPaneDir('right')
    const focusPaneUp = () => focusPaneDir('up')
    const focusPaneDown = () => focusPaneDir('down')

    // Drop a file from the tree onto a pane: split the pane along the dropped edge and show
    // the file in the half nearest the drop point. left/up put it on the original side; the
    // duplicate (new leaf) holds the prior content. Empty target panes are filled in place
    // (no split) — the whole point of the empty placeholder is to be a drop target.
    const dropFileOnPane = (leafId: string, path: string, dir: Dir) => {
        const at = activeTab()
        if (!at) return
        const target = leaves(at.root).find(l => l.id === leafId)
        if (target?.content === EMPTY_PANE) {
            updateActiveTab(t => ({
                ...t,
                root: setContent(t.root, leafId, path),
                focusId: leafId,
            }))
            return
        }
        const splitDir = dir === 'left' || dir === 'right' ? 'row' : 'col'
        updateActiveTab(t => {
            const { root, newLeafId } = splitLeaf(t.root, leafId, splitDir)
            const fileLeaf =
                dir === 'right' || dir === 'down' ? newLeafId : leafId
            return {
                ...t,
                root: setContent(root, fileLeaf, path),
                focusId: fileLeaf,
            }
        })
    }

    // === Unified tab/pane drag (see dnd/viewDrag.ts) ===
    // Tabs and panes are interchangeable draggable "views". The controller resolves
    // a (descriptor, target) on drop; the handlers below map each combination onto a
    // pure model op.

    // Drop a tab onto a pane of the ACTIVE tab. Center (or an empty target) fills the
    // pane in place for a single-pane tab; an edge splits in that direction. Any
    // multi-pane tab grafts its whole subtree (layout preserved). The source tab is
    // consumed. Dragging the active tab onto its own panes is a no-op.
    const dropTabOnPane = (
        srcTabId: string,
        targetLeafId: string,
        zone: DropZone,
    ) => {
        if (srcTabId === activeTabId()) return
        const src = tabs().find(t => t.id === srcTabId)
        const at = activeTab()
        if (!src || !at) return
        const srcLeaf = src.root.kind === 'leaf' ? src.root : null
        const target = leaves(at.root).find(l => l.id === targetLeafId)
        const fillsInPlace = zone === 'center' || target?.content === EMPTY_PANE
        const subtreeFocus = src.focusId // keep the source tab's focused leaf after grafting
        setTabs(ts =>
            ts
                .filter(t => t.id !== srcTabId)
                .map(t => {
                    if (t.id !== activeTabId()) return t
                    if (fillsInPlace) {
                        // Replace the target pane in place: a single-pane tab sets the content;
                        // a multi-pane tab grafts its whole subtree (so no stray empty/old leaf
                        // is left beside it).
                        const root = srcLeaf
                            ? setContent(t.root, targetLeafId, srcLeaf.content)
                            : replaceLeafWithNode(
                                  t.root,
                                  targetLeafId,
                                  src.root,
                              )
                        return {
                            ...t,
                            root,
                            focusId: srcLeaf ? targetLeafId : subtreeFocus,
                        }
                    }
                    // Edge zone on a non-empty target: split, grafting the source beside it.
                    const dir = zone === 'up' || zone === 'down' ? 'col' : 'row'
                    const nodeFirst = zone === 'left' || zone === 'up'
                    const { root } = splitLeafWithNode(
                        t.root,
                        targetLeafId,
                        dir,
                        src.root,
                        nodeFirst,
                    )
                    return { ...t, root, focusId: subtreeFocus }
                }),
        )
    }

    // Drop a pane onto another pane within the active tab. Center replaces the target
    // (closing the source); an edge moves/splits. An empty target is filled in place.
    const dropPaneOnPane = (
        srcLeafId: string,
        targetLeafId: string,
        zone: DropZone,
    ) => {
        const at = activeTab()
        if (!at || srcLeafId === targetLeafId) return
        const target = leaves(at.root).find(l => l.id === targetLeafId)
        if (target?.content === EMPTY_PANE) {
            const dragged = leaves(at.root).find(l => l.id === srcLeafId)
            const afterClose = dragged ? closeLeaf(at.root, srcLeafId) : null
            if (!afterClose || !dragged) return
            updateActiveTab(t => ({
                ...t,
                root: setContent(afterClose, targetLeafId, dragged.content),
                focusId: targetLeafId,
            }))
            return
        }
        const res =
            zone === 'center'
                ? replacePaneWithPane(at.root, targetLeafId, srcLeafId)
                : movePane(at.root, srcLeafId, targetLeafId, zone)
        if (res)
            updateActiveTab(t => ({
                ...t,
                root: res.root,
                focusId: res.focusId,
            }))
    }

    // Detach a pane out to a new top-level tab at the strip insertion index, and focus it.
    const detachPaneToTab = (
        srcTabId: string,
        leafId: string,
        index: number,
    ) => {
        const res = detachLeafToTab(tabs(), srcTabId, leafId, index)
        if (!res) return
        setTabs(res.tabs)
        setActiveTabId(res.newTabId)
    }

    // A dragged view/file dropped onto a pane can REFERENCE it (Row 74 + Row 79b) instead of
    // moving/grafting:
    //  • a chat pane → insert a `[[mention]]` into that chat's composer (drop-to-mention). Accepts ANY
    //    file or folder (descriptorChatRefPath), not just markdown — a chat mention just names the file
    //    for the model to pull in (Row 79b broadens this beyond notes).
    //  • another note's editor, dropped on its center → insert a `[[wikilink]]` at the drop point.
    //    Markdown notes only (descriptorNotePath) — a wikilink resolves to a note.
    //  • a tree image/PDF, dropped on a note's center → insert a `![[basename]]` embed (path-qualified
    //    when another file shares the basename) at the drop point (descriptorEmbedPath). The markdown-
    //    and binary-only helpers never both match one descriptor, so this and the wikilink branch above
    //    are mutually exclusive.
    // Returns true when the drop was consumed here; false to fall through to the classic open/graft.
    const referenceOnPane = (
        leafId: string,
        zone: DropZone,
        descriptor: DragDescriptor,
        point: DropPoint,
        hasEditor: boolean,
    ): boolean => {
        const at = activeTab()
        if (!at) return false
        const content = leaves(at.root).find(l => l.id === leafId)?.content
        if (!content) return false
        const chatId = chatIdForContent(content)
        if (chatId) {
            // The outer band of a chat pane splits it, like a note's; only the middle mentions.
            if (!isChatReferenceDrop(content, descriptor, zone)) return false
            const refPath = descriptorChatRefPath(descriptor)
            if (!refPath) return false
            // The daemon page's chat exists only once armed; this pointerup-ended drop IS the gesture.
            // Its session is created a tick later, so the mention waits in deliverChatDrop's queue.
            if (chatId === DAEMON_CHAT_ID) {
                if (!settings.daemon.enabled) return false
                armDaemonChatForDrop()
            }
            // The session inserts the [[wikilink]] AND wires the path into the chat context
            // (chatContext.addChatReference) so its content reaches the model (Row 79a).
            deliverChatDrop(chatId, {
                kind: 'mention',
                path: refPath,
                noteIds: noteCandidates().map(n => n.path),
            })
            return true
        }
        if (isEditorReferenceDrop(content, descriptor, zone, hasEditor)) {
            const notePath = descriptorNotePath(descriptor)
            const text = notePath
                ? wikilinkFor(
                      notePath,
                      noteCandidates().map(n => n.path),
                  )
                : embedFor(
                      descriptorEmbedPath(descriptor)!,
                      vaultTree()
                          .filter(e => e.kind === 'file')
                          .map(e => e.path),
                  )
            // insertTextAtCoords no-ops (returns false) when the note isn't in a live CodeMirror view
            // (e.g. it's a base pane) — then we fall through to the open/graft behavior.
            if (insertTextAtCoords(content, point.x, point.y, text)) return true
        }
        return false
    }

    const viewDrag = createViewDrag(
        (descriptor: DragDescriptor, target: DropTarget, point: DropPoint) => {
            // Sidebar file-tree targets (Row 73): physically MOVE the dragged note/folder (or a path-backed
            // tab/pane) into the folder / vault root. FileTree owns the optimistic move via bismuth-move-into.
            // The Cmd+K popover (or any `data-chat-drop` surface): mention the dragged file there.
            if (target.kind === 'chat') {
                const refPath = descriptorChatRefPath(descriptor)
                if (refPath)
                    deliverChatDrop(target.chatId, {
                        kind: 'mention',
                        path: refPath,
                        noteIds: noteCandidates().map(n => n.path),
                    })
                return
            }
            if (target.kind === 'folder' || target.kind === 'root') {
                const from = descriptorMovePath(descriptor)
                if (from) {
                    const targetDir =
                        target.kind === 'folder' ? target.path : ''
                    window.dispatchEvent(
                        new CustomEvent('bismuth-move-into', {
                            detail: { from, targetDir },
                        }),
                    )
                }
                return
            }
            if (target.kind === 'tabstrip') {
                // tab: reorder in place. pane: detach it out to a fresh tab at the drop index.
                // note: open the dropped file as a fresh tab there, same four steps
                // openInFreshTab takes (makeTab, insert, activate, record nav) — just inserted
                // at a strip position instead of appended. folder: a folder isn't a tab, no-op.
                if (descriptor.kind === 'tab')
                    setTabs(ts =>
                        reorderTabs(ts, descriptor.tabId, target.index),
                    )
                else if (descriptor.kind === 'pane')
                    detachPaneToTab(
                        descriptor.tabId,
                        descriptor.leafId,
                        target.index,
                    )
                else if (descriptor.kind === 'note') {
                    const tab = makeTab(descriptor.path)
                    setTabs(ts => insertTabAt(ts, tab, target.index))
                    setActiveTabId(tab.id)
                    recordNav(tab.root.id, descriptor.path)
                }
                return
            }
            // target.kind === "pane"
            // Row 74 + Row 79b: a file source (sidebar note/file, or a path-backed tab/pane) can reference
            // itself in a chat (any file) / link into another editor (markdown only). A pane dropped onto
            // ITSELF stays a plain graft.
            const selfPane =
                descriptor.kind === 'pane' &&
                descriptor.leafId === target.leafId
            if (
                !selfPane &&
                referenceOnPane(
                    target.leafId,
                    target.zone,
                    descriptor,
                    point,
                    target.editor,
                )
            )
                return
            // Classic behavior otherwise.
            if (descriptor.kind === 'tab') {
                dropTabOnPane(descriptor.tabId, target.leafId, target.zone)
            } else if (descriptor.kind === 'pane') {
                dropPaneOnPane(descriptor.leafId, target.leafId, target.zone)
            } else if (descriptor.kind === 'note') {
                // A sidebar note onto a pane opens it there: an edge splits (file→pane split), the center or
                // an empty pane fills in place. (Folders don't open in a pane — no-op.)
                if (target.zone === 'center') {
                    updateActiveTab(t => ({
                        ...t,
                        root: setContent(
                            t.root,
                            target.leafId,
                            descriptor.path,
                        ),
                        focusId: target.leafId,
                    }))
                } else {
                    dropFileOnPane(target.leafId, descriptor.path, target.zone)
                }
            }
        },
    )
    const drag = viewDrag.state

    // Sidebar file-tree rows drag through the shared controller. `startItemDrag` arms a note/folder
    // drag; `sidebarDropHighlight` returns the folder path ("" = tree root) under the current drag so
    // the row can light up, for any movable descriptor (a sidebar row OR a note-backed tab/pane).
    const startItemDrag = (
        e: PointerEvent,
        kind: 'note' | 'folder',
        path: string,
        label: string,
    ) => {
        if (kind === 'note') viewDrag.startNote(e, path, label)
        else viewDrag.startFolder(e, path, label)
    }
    const sidebarDropHighlight = (): string | null => {
        const d = drag()
        if (!d.active || !descriptorMovePath(d.descriptor)) return null
        if (d.target?.kind === 'folder') return d.target.path
        if (d.target?.kind === 'root') return ''
        return null
    }
    // Which tab is mid-drag, and the live reorder preview that slides the rail's rows apart.
    const { draggingTabId, shifts: railShiftsNow } = createRailDragPreview(
        drag,
        tabs,
    )

    // Delete: drop any leaf whose content is the deleted path (or a file beneath a deleted
    // folder), collapsing splits; remove a tab if its tree empties.
    const closeDeleted = (path: string) => {
        const hit = (c: string) => c === path || c.startsWith(path + '/')
        setTabs(ts => {
            const next: Tab[] = []
            for (const t of ts) {
                const root = pruneMissing(t.root, c => !hit(c))
                if (!root) continue
                next.push({
                    ...t,
                    root,
                    focusId: resolveFocus(root, t.focusId),
                })
            }
            if (!next.some(t => t.id === activeTabId()))
                setActiveTabId(next[0]?.id ?? null)
            return next
        })
    }

    // Rename/move: rewrite matching leaf contents in every tab's tree.
    const renamePath = (from: string, to: string) => {
        const remap = (c: string) =>
            c === from
                ? to
                : c.startsWith(from + '/')
                  ? to + c.slice(from.length)
                  : c
        const walk = (node: PaneNode): PaneNode =>
            node.kind === 'leaf'
                ? { ...node, content: remap(node.content) }
                : { ...node, a: walk(node.a), b: walk(node.b) }
        setTabs(ts => ts.map(t => ({ ...t, root: walk(t.root) })))
    }

    const statusFeed = createStatusBarFeed({
        fetch: () => api.statusBar(),
        version: serverVersion,
        config: () => JSON.stringify(settings.statusBar),
    })

    onMount(() => {
        // Dismiss the boot splash (index.html) on the app SHELL's own first painted frame — not the
        // graph's, and not gated on the /graph+/tree fetch below. `dataReady` no longer means "the
        // fetch settled"; it's set true right away so bootGate's real (and only) wait is for
        // `graphPainted`, here repurposed as "the shell painted".
        bootGate.setDataReady(true)
        // Double rAF: the callback given to the FIRST call runs just before the browser's next paint;
        // nesting a second rAF inside it means THAT callback only runs once that paint has actually
        // landed — the standard "wait for a real frame" idiom. By then the tree/tabs (rendered from
        // local/cached state, no network wait) are genuinely on screen.
        requestAnimationFrame(() => {
            requestAnimationFrame(() => bootGate.setGraphPainted(true))
        })
        // A backgrounded launch may never get a rAF callback at all — nothing is visible to strand,
        // so let data-ready (already true) alone dismiss instead of waiting on the hard timeout below.
        const onVisibilityChange = () =>
            bootGate.setHidden(document.visibilityState === 'hidden')
        onVisibilityChange()
        document.addEventListener('visibilitychange', onVisibilityChange)
        onCleanup(() =>
            document.removeEventListener(
                'visibilitychange',
                onVisibilityChange,
            ),
        )
        // Hard backstop: bootGate's `timedOut` overrides every other signal, so a stalled rAF (or any
        // other gap) never keeps the splash up past 1.5s — the graph keeps rasterizing regardless of
        // whether it's done by the time the splash lifts.
        const hardTimeout = window.setTimeout(
            () => bootGate.setTimedOut(true),
            1500,
        )
        onCleanup(() => window.clearTimeout(hardTimeout))

        // The initial graph fetch itself — unrelated to the splash now, just kicked off here as
        // before. Caught (never throws) so a slow/backend-down fetch doesn't throw on boot; the
        // tree fetch that used to run alongside it is gone — fileIcons now derives from
        // treeStore.ts's own pre-warmed vaultTree(), which needs no fetch of its own here. The
        // daemon-inbox cold-launch check also moved: the poll effect below already fires once at
        // setup when the daemon is enabled, so a separate mount-time call would just be a second
        // request for the same data.
        void refreshGraph().catch(() => {})
    })

    // Doctor consent toast: ONCE per window, after GET /settings has landed (the first proof the
    // backend answers). The latch makes the effect inert after its single firing. Safe repairs already
    // ran at core boot; this only asks about the destructive ones, and says nothing when /doctor
    // errors (mobile, an old core) or nothing is waiting.
    let doctorAsked = false
    createEffect(() => {
        if (!settingsHydrated() || doctorAsked) return
        doctorAsked = true
        void showDoctorToast({
            getDoctor: api.getDoctor,
            fixDoctor: api.fixDoctor,
        })
    })

    // Refresh the graph on every real server change. decideGraphRefresh (graphRefreshGate.ts) is
    // the pure decision: version 0 (no live change yet) and an explicit `dirty.graph === false`
    // both skip the round trip; everything else refreshes — including a dirty-less poll catch-up
    // or reconnect snapshot, and regardless of whether it's the first change this effect has seen.
    // (An earlier version of this effect skipped the first change unconditionally, on the false
    // assumption that the first change is always an inert boot snapshot the mount's own
    // refreshGraph() call already covers — see graphRefreshGate.ts's header comment for why that
    // silently dropped real edits. Controller ruling 2026-09-13.)
    createEffect(() => {
        const c = lastChange()
        if (decideGraphRefresh(c)) scheduleGraphRefresh()
    })

    // When entering a brain mode that lacks its dedicated view layout, fetch it on demand.
    // Tracks graph().views too, so it also re-fires when refreshGraph replaces the graph
    // (which drops views) — that self-heals the layout after edits/reconnects. Gated on
    // settingsHydrated(): `mode` can start on '2nd' from DEFAULTS before the real settings land
    // (see the mode signal above), and firing this against that placeholder mode means computing
    // an 18s view layout the hydrated mode ('both', say) never even needed.
    createEffect(() => {
        if (!settingsHydrated()) return
        const m = mode()
        const v = graph().views
        if ((m === '2nd' && !v?.second) || (m === '3rd' && !v?.third)) {
            void ensureViewLayouts()
        }
    })

    // Daemon inbox: unlike the graph-mode poll that used to live here, this one isn't gated on
    // which tab is showing — the toolbar inbox badge needs to stay live regardless (plan §3, §6).
    // 30s normally, tightened to ~5s while any page is mid-run so a just-approved action's
    // done/failed status shows up promptly. Reading anyWorking() here (tracked) re-arms the
    // interval whenever it flips.
    // `fast` is a memo so the effect re-arms only when the boolean flips, never on a new snapshot
    // object; the tick runs untracked so its own writes cannot feed back into the effect.
    const daemonPollFast = createMemo(
        () => anyWorking() || daemonSnapshot().crons.some(c => c.running),
    )
    createEffect(() => {
        if (!settings.daemon.enabled) return
        // The snapshot rides the same timer so the status bar's daemon readout tracks the
        // daemon page's (both read daemonSnapshotStore).
        const fast = daemonPollFast()
        const tick = () => {
            void refreshInbox()
            void refreshDaemonSnapshot()
        }
        untrack(tick)
        const t = setInterval(tick, fast ? 5000 : 30000)
        onCleanup(() => clearInterval(t))
    })

    // Also refresh right away on any structural vault change (a new/edited page under
    // .daemon/pages/*.md bumps `tree` — see server.ts's DAEMON_PAGE_RE) instead of waiting out
    // the poll interval above.
    createEffect(() => {
        const c = lastChange()
        if (c.version === 0) return
        if (!settings.daemon.enabled) return
        if (c.dirty?.tree === false && c.dirty?.graph === false) return
        void refreshInbox()
    })
    const registerFileEvents = () => {
        // detail is either a path string or { path, heading } — both always open through
        // openFile, which never replaces a pane (#56); a `[[File#Heading]]` wikilink click
        // passes { path, heading } to scroll to that heading once the note is open.
        const onOpen = (e: Event) => {
            const d = (e as CustomEvent).detail as
                string | { path: string; heading?: string }
            if (typeof d === 'string') {
                openFile(d)
                return
            }
            if (!d || typeof d.path !== 'string') return
            if (d.heading) {
                // Stash for the fresh-open case (a newly-created editor view consumes it), AND fire an
                // event for the already-open case (the view exists, so openFile early-returns and never
                // rebuilds — the live editor scrolls in response to the event instead).
                setPendingAnchor(d.path, d.heading)
                openFile(d.path)
                window.dispatchEvent(
                    new CustomEvent('bismuth-reveal-heading', {
                        detail: { path: d.path, heading: d.heading },
                    }),
                )
                return
            }
            openFile(d.path)
        }
        const onDeleted = (e: Event) =>
            closeDeleted((e as CustomEvent).detail as string)
        const onMoved = (e: Event) => {
            const { from, to } = (e as CustomEvent).detail as {
                from: string
                to: string
            }
            renamePath(from, to)
        }
        // Chat `/rename` slash command (Row 75): the chat session dispatches this so it renames its tab through
        // the SAME Tab.name override the right-click Rename sets (updateTab) — persisted across reload/
        // reopen with the rest of the tab state. Blank name reverts to the auto label (like commitRename).
        const onChatRename = (e: Event) => {
            const d = (e as CustomEvent<{ chatId?: string; name?: string }>)
                .detail
            if (!d?.chatId) return
            // The name belongs to the chat (chatNames.ts), so it follows the chat into a split, onto
            // another tab and through a reopen. A chat that is its tab's only pane drops a stale
            // tab-level name, which would otherwise outrank the one just given.
            setChatName(d.chatId, d.name ?? '')
            const contentId = CHAT_PREFIX + d.chatId
            const solo = tabs().find(
                t => t.root.kind === 'leaf' && t.root.content === contentId,
            )
            if (solo?.name) updateTab(solo.id, t => ({ ...t, name: undefined }))
        }
        // Chat auth popover's "Open terminal" (RE-FIX #90): ChatView can't reach the tab tree, so it
        // asks App to open a terminal tab (where the CLI-interactive `opencode auth login` runs).
        const onOpenTerminal = () => openTerminal()
        // The daemon page's `[↗]` open-in-chat icon (DaemonPageHost): it can't reach the tab tree either.
        const onOpenChat = (e: Event) => {
            const chatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId
            if (chatId) openChatInTab(chatId)
        }
        // A clicked `[[Folder/]]` link: the file tree selects the folder, so the sidebar must show.
        const onRevealFolder = () => setSidebarVisible(true)
        window.addEventListener('bismuth-open', onOpen)
        window.addEventListener('bismuth-reveal-folder', onRevealFolder)
        window.addEventListener('bismuth-deleted', onDeleted)
        window.addEventListener('bismuth-moved', onMoved)
        window.addEventListener('bismuth-chat-rename', onChatRename)
        window.addEventListener('bismuth-open-terminal', onOpenTerminal)
        window.addEventListener('bismuth-open-chat', onOpenChat)
        onCleanup(() => {
            window.removeEventListener('bismuth-reveal-folder', onRevealFolder)
            window.removeEventListener('bismuth-open', onOpen)
            window.removeEventListener('bismuth-deleted', onDeleted)
            window.removeEventListener('bismuth-moved', onMoved)
            window.removeEventListener('bismuth-chat-rename', onChatRename)
            window.removeEventListener('bismuth-open-terminal', onOpenTerminal)
            window.removeEventListener('bismuth-open-chat', onOpenChat)
        })
    }

    onMount(registerFileEvents)

    // Bridge Tauri's native OS file drag-drop into `bismuth-native-drag` events (no-op in the
    // browser). Lets the terminal insert a dragged file's REAL path and the editor embed a real
    // file, instead of round-tripping bytes through the vault. See nativeDrop.ts. Tear down on
    // cleanup so an HMR/remount doesn't leave a second Tauri subscription firing each drop twice.
    onMount(() => {
        void installNativeDrop()
        onCleanup(() => uninstallNativeDrop())
    })

    // First-run hand-off from the intro (agent choice + power-ups): see intro/firstRunHandoff.ts.
    onMount(async () => {
        // The intro's choices reach this launch from disk (Rust's `take_first_run`), since
        // localStorage written just before the relaunch may never have been flushed.
        if (isTauri()) {
            try {
                const { invoke } = await import('@tauri-apps/api/core')
                restoreFirstRunHandoff(
                    await invoke<string | null>('take_first_run'),
                    localStorage,
                )
            } catch {
                /* no hand-off file: a normal launch */
            }
        }
        runFirstRunHandoff({
            api,
            storage: localStorage,
            pushToast,
            setAgentStatus,
            openChatAndSend: text => {
                const chatId = crypto.randomUUID()
                openTool(CHAT_PREFIX + chatId)
                deliverChatDrop(chatId, { kind: 'text', text })
                sendChatWhenReady(chatId)
            },
        })
    })
    // Global keyboard shortcuts. Every combo is read from settings.keybindings
    // (defaults in core/src/keybindings.ts), matched via matchesKeybinding. Two literals
    // remain below, both deliberate: the switcher's backup Escape and the secret reset combo.
    // These fire even while the editor is focused (CodeMirror
    // doesn't bind these keys); preventDefault suppresses browser print/open/etc.
    const handleGlobalKeydown = (e: KeyboardEvent) => {
        if (e.repeat) return
        const kb = settings.keybindings
        const isEditableTarget = (tag: string | undefined) =>
            tag === 'INPUT' || tag === 'TEXTAREA'
        // Shared guard for keybindings that must not hijack while typing in a form field:
        // only preventDefault + run the action when the event's target isn't editable.
        const runUnlessEditableTarget = (ev: KeyboardEvent, fn: () => void) => {
            const tag = (ev.target as HTMLElement | null)?.tagName
            if (!isEditableTarget(tag)) {
                ev.preventDefault()
                fn()
            }
        }

        // Cmd+O switcher mode: Escape leaves it and restores the prior view. Handled here (not
        // only in the SwitcherBar input's own Escape) so it still works if focus moved into the
        // graph backdrop. Gated on switcherOpen() so it never eats Escape from anything else.
        if (switcherOpen() && e.key === 'Escape') {
            e.preventDefault()
            closeSwitcher()
            return
        }

        // Secret: Cmd+Ctrl+Opt+Shift+R wipes the saved vault config and relaunches, replaying the
        // first-run intro (handy for re-watching the onboarding animation).
        if (
            e.metaKey &&
            e.ctrlKey &&
            e.altKey &&
            e.shiftKey &&
            e.code === 'KeyR'
        ) {
            e.preventDefault()
            // In dev, app.restart() would tear down the dev backend (beforeDevCommand) and blank the
            // window — so just reload the webview into the intro (?intro=1). In the release app, clear
            // the marker + relaunch for the real first-run flow.
            if (import.meta.env.DEV) location.href = '/?intro=1'
            else if (isTauri())
                void import('@tauri-apps/api/core').then(({ invoke }) =>
                    invoke('reset_first_run'),
                )
            return
        }

        // Insert template (default Alt+T): don't hijack while typing in a form field
        // (palette search, calendar title, etc.). The note editor is contentEditable,
        // not an INPUT/TEXTAREA, so insertion from a focused note still works.
        if (matchesKeybinding(e, kb['insert-template'])) {
            runUnlessEditableTarget(e, () => toggleModal('template'))
            return
        }
        // Toggle sidebar (default Alt+S): don't hijack while typing in a form field.
        if (matchesKeybinding(e, kb['toggle-sidebar'])) {
            runUnlessEditableTarget(e, toggleSidebar)
            return
        }
        // Pin/unpin the tab rail (default right edge; Alt+Shift+S): same guard as the sidebar toggle.
        if (matchesKeybinding(e, kb['toggle-tab-rail'])) {
            runUnlessEditableTarget(e, toggleTabRail)
            return
        }
        // Command palette (default Mod+P).
        if (matchesKeybinding(e, kb['command-palette'])) {
            e.preventDefault()
            toggleModal('command')
            return
        }
        // Quick switcher (default Mod+O): toggle the in-window switcher mode (graph backdrop +
        // big top search), NOT a centered modal. Esc (above) leaves it.
        if (matchesKeybinding(e, kb['quick-switcher'])) {
            e.preventDefault()
            toggleModal('switcher')
            return
        }
        // Terminal (default Mod+` or Mod+J).
        if (matchesKeybinding(e, kb['terminal'])) {
            e.preventDefault()
            openTerminal()
            return
        }
        // Quick ask (default Mod+K): fires from inside the note editor too (CodeMirror binds no
        // Mod+K), so no editable-target guard. The binding is read from settings, rebindable.
        if (matchesKeybinding(e, kb['quick-ask'])) {
            e.preventDefault()
            quickAsk()
            return
        }
        // New tab (default Mod+T): always a fresh graph home tab.
        if (matchesKeybinding(e, kb['new-tab'])) {
            e.preventDefault()
            newTab()
            return
        }
        // File-menu actions (defaults Mod+N, Mod+Shift+O, Mod+Shift+P). The native menu shows
        // the same combos as accelerators; preventDefault here keeps it from firing a second time.
        if (matchesKeybinding(e, kb['new-window'])) {
            e.preventDefault()
            void newWindow()
            return
        }
        if (matchesKeybinding(e, kb['open-folder'])) {
            e.preventDefault()
            void openFolder()
            return
        }
        if (matchesKeybinding(e, kb['export'])) {
            e.preventDefault()
            exportActive()
            return
        }
        // New chat (default Mod+Shift+C): open a fresh chat session tab. Don't hijack the
        // chord while typing in a form field (palette/search inputs).
        if (matchesKeybinding(e, kb['new-chat'])) {
            runUnlessEditableTarget(e, newChat)
            return
        }
        // Reopen the most recently closed tab (default Mod+Shift+T).
        if (matchesKeybinding(e, kb['reopen-tab'])) {
            e.preventDefault()
            reopenClosedTab(e)
            return
        }
        // Walk the focused pane's navigation history (default Mod+[ back / Mod+] forward).
        if (matchesKeybinding(e, kb['history-back'])) {
            e.preventDefault()
            historyBack()
            return
        }
        if (matchesKeybinding(e, kb['history-forward'])) {
            e.preventDefault()
            historyForward()
            return
        }
        // Whole-app UI zoom (default Mod+=/Mod+Shift+=, Mod+-, Mod+0). See app/src/zoom.ts.
        if (matchesKeybinding(e, kb['zoom-in'])) {
            e.preventDefault()
            zoomIn()
            return
        }
        if (matchesKeybinding(e, kb['zoom-out'])) {
            e.preventDefault()
            zoomOut()
            return
        }
        if (matchesKeybinding(e, kb['zoom-reset'])) {
            e.preventDefault()
            zoomReset()
            return
        }

        const at = activeTab()
        if (!at) return

        // Split right (default Mod+D) / split down (default Mod+Shift+D). New pane empty.
        const splitDown = matchesKeybinding(e, kb['split-down'])
        if (splitDown || matchesKeybinding(e, kb['split-right'])) {
            e.preventDefault()
            const dir = splitDown ? 'col' : 'row'
            updateActiveTab(t => {
                const { root, newLeafId } = splitLeaf(
                    t.root,
                    t.focusId,
                    dir,
                    EMPTY_PANE,
                )
                return { ...t, root, focusId: newLeafId }
            })
            return
        }
        // Equalize panes (default Mod+Alt+=).
        if (matchesKeybinding(e, kb['equalize-panes'])) {
            e.preventDefault()
            updateActiveTab(t => ({ ...t, root: equalize(t.root) }))
            return
        }
        // Close pane (default Mod+W).
        if (matchesKeybinding(e, kb['close-pane'])) {
            e.preventDefault()
            closeFocusedPane()
            return
        }
        // Focus neighboring pane (default Mod+Alt+Arrow).
        const focusDirs: Array<[keyof typeof kb, Dir]> = [
            ['focus-pane-left', 'left'],
            ['focus-pane-right', 'right'],
            ['focus-pane-up', 'up'],
            ['focus-pane-down', 'down'],
        ]
        for (const [id, dir] of focusDirs) {
            if (!matchesKeybinding(e, kb[id])) continue
            e.preventDefault()
            const next = focusNeighbor(at.root, at.focusId, dir)
            if (next) updateActiveTab(t => ({ ...t, focusId: next }))
            return
        }
    }

    // Restore the last whole-app zoom level once per window (localStorage — a
    // machine/display preference, not a synced .settings value; see app/src/zoom.ts).
    onMount(() => {
        initZoom()
    })

    // Report the boot-time task-syntax migration (core/src/taskMigrateRun.ts). It rewrites this
    // vault's emoji task lines to bracket fields once, automatically, after taking a local git
    // snapshot — the user chose that over a confirmation prompt, so these toasts are the ONLY
    // thing that tells them it happened. `ran: null` is "not finished", not "nothing happened".
    //
    // Polls with exponential backoff (migrationPoll.ts: 2s, 4s, 8s, 16s by default, capped at a
    // total ~60s budget) rather than a single fixed retry — the server's migration scan now
    // starts only once its own tree build has settled (core/src/server.ts's boot warm-up chain),
    // so on a large vault the report can still be `ran: null` well past one retry. Once the
    // budget is exhausted with no result, this gives up silently: an old core with no migration
    // endpoint at all would otherwise poll forever.
    //
    // Three outcomes are worth a toast, and only the first is good news. A BLOCKED run means the
    // snapshot failed, so nothing was converted and nothing will be until it can be — silence
    // there would leave a vault whose every date and priority is invisible to the app with no
    // message anywhere. SKIPPED notes are still un-migrated for a per-file reason and have lost
    // their fields until someone acts. Detail goes to the console, because a toast that named
    // files would be unreadable and a console warning alone is invisible in a bundled app.
    const reportTaskMigration = async (): Promise<void> => {
        const poll = async (): Promise<Awaited<
            ReturnType<typeof api.taskMigration>
        > | null> => {
            try {
                return await api.taskMigration()
            } catch {
                return null // an older core, or the server is not up yet
            }
        }
        let report = await poll()
        if (report === null) return // nothing to report either way
        if (report.ran === null) {
            for (const delay of migrationPollDelays()) {
                await new Promise<void>(resolve => setTimeout(resolve, delay))
                const next = await poll()
                if (next === null) return
                report = next
                if (report.ran !== null) break
            }
            if (report.ran === null) return // budget exhausted — give up silently
        }
        if (report.blocked) {
            console.warn(
                `task migration: blocked — a vault snapshot could not be taken: ${report.snapshotError ?? 'unknown error'}`,
            )
            pushFailureToast('Task syntax could not be converted — a vault snapshot failed, so nothing was changed')
            return
        }
        if (report.ran)
            pushToast(
                `Converted ${plural(report.changed, 'task line', 'task lines')} in ${plural(
                    report.files.length,
                    'note',
                    'notes',
                )} to the bracket syntax${report.snapshot ? ' // snapshot taken' : ''}`,
            )
        if (report.flagged.length > 0) {
            for (const f of report.flagged)
                console.warn(
                    `task migration: could not convert ${f.file}:${f.line + 1} — ${f.text}`,
                )
            pushFailureToast(`${plural(report.flagged.length, 'line', 'lines')} could not be converted — see the console`)
        }
        for (const s of report.skipped)
            console.warn(
                `task migration: left ${s.file} un-migrated (${s.reason})${s.error ? `: ${s.error}` : ''}`,
            )
        // Only worth a toast when this boot actually did (or tried to do) something. An
        // `unreadable` entry is recorded before anything can know whether the file even held
        // legacy syntax — it could not be read — so a permanently unreadable note (owned by
        // another user in a shared vault, or evicted by iCloud "optimize storage") would
        // otherwise toast on every single launch of an already-migrated vault, forever, which
        // destroys exactly the signal this is for. The console loop above stays unconditional.
        if (report.skipped.length > 0 && (report.ran || report.blocked))
            pushToast(
                `${plural(report.skipped.length, 'note was', 'notes were')} left un-migrated — see the console`,
            )
    }
    onMount(() => {
        void reportTaskMigration()
    })

    onMount(() => {
        window.addEventListener('keydown', handleGlobalKeydown)
        onCleanup(() =>
            window.removeEventListener('keydown', handleGlobalKeydown),
        )
    })

    // Snap the floating graph onto whichever slot is active: a graph pane's host (when the
    // active tab shows the graph), else the sidebar square (a tab is open), else the full main
    // pane (empty/no tab). Targeting the pane host is what lets the one graph instance cover a
    // split pane without remounting.
    const floaterDocked = () =>
        anyTabOpen() && !activeTabShowsGraph() && !switcherOpen()
    const floaterParked = () =>
        floaterDocked() && !sidebarSections().includes('graph')
    const placeFloater = () => {
        if (!floater) return
        // Cmd+O switcher mode: the graph fills the whole editor body (the home view) as the
        // search's backdrop, regardless of which tab was active — "move the graph into the
        // window again". Takes priority over the normal slot resolution below.
        const host = switcherOpen()
            ? editorBodyEl
            : activeTabShowsGraph()
              ? editorBodyEl?.querySelector<HTMLElement>('[data-graph-host]')
              : null
        // The docked slot exists only while `graph` is among the sidebar sections; without it the
        // floater is parked (GraphFloater `parked`) and there is nothing to place it on.
        const slot =
            host ??
            (anyTabOpen()
                ? floaterParked()
                    ? undefined
                    : sidebarSlot
                : mainSlot)
        if (!slot) return
        const r = slot.getBoundingClientRect()
        // In switcher mode the search + results occupy a fixed left column; the graph fills only
        // the region to the RIGHT of it, so inset the floater's left edge by the column width.
        const col = switcherOpen() ? Math.min(560, r.width * 0.45) : 0
        floater.style.top = `${r.top}px`
        floater.style.left = `${r.left + col}px`
        floater.style.width = `${r.width - col}px`
        floater.style.height = `${r.height}px`
    }
    // Place the floater on the active slot. The docked (sidebar) graph collapses via a
    // CSS clip-path tied to --sidebar-w (no canvas resize → no flicker), so its box is
    // constant and one placement holds. The full-view graph actually changes size with
    // the editor pane, so re-place once after the transition settles for its final size.
    const placeFloaterSettled = () => {
        placeFloater()
        // just past the --sidebar-w transition (0.26s, scaled by --motion-scale)
        const s = parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue(
                '--motion-scale',
            ),
        )
        setTimeout(placeFloater, 280 * (Number.isFinite(s) ? s : 1))
    }
    createEffect(() => {
        activeTab() // re-place on active-tab change AND on its pane tree mutating (split / divider drag)
        tabs().length // …or when tabs open/close
        sidebarVisible() // …or when the sidebar is shown/hidden
        settings.appearance.sidebarWidth // …or dragged wider/narrower by its edge
        activeTabShowsGraph() // …or when the graph moves between the sidebar slot and a pane host
        switcherOpen() // …or when Cmd+O expands the graph to fill the window (and back)
        settings.layout.sidebarSide // …or the sidebar (and its graph square) moves to the other edge
        settings.layout.tabRailSide // …or the rail moves, shifting the sidebar's column
        settings.layout.statusBar // …or the status bar shows/hides, changing the body height
        sidebarSections() // …or the docked graph square is added, removed or reordered
        requestAnimationFrame(placeFloaterSettled)
    })
    // Keep the terminal overlays AND the graph floater in sync when the body resizes
    // (window resize, sidebar toggle, divider drag). Belt-and-suspenders: the editor-body observer
    // catches body-level reflows, the per-host observer (hostRO) catches a single leaf resizing, and
    // a window 'resize' listener catches any layout shift that repositions a host without changing
    // its size (so a host's rect can't drift while an overlay stays put). All three re-measure the
    // same cheap function.
    onMount(() => {
        const onResize = () => {
            measureOverlayHosts()
            placeFloater()
        }
        window.addEventListener('resize', onResize)
        onCleanup(() => window.removeEventListener('resize', onResize))
        if (!editorBodyEl) return
        const ro = new ResizeObserver(() => {
            measureOverlayHosts()
            placeFloater()
        })
        ro.observe(editorBodyEl)
        hostRO = new ResizeObserver(() => measureOverlayHosts())
        observeHosts() // bind to whatever hosts the initial active tab rendered
        onCleanup(() => {
            ro.disconnect()
            hostRO?.disconnect()
        })
    })

    // Maps each terminal content id (::term:<uuid>) to a 1-based index in order of
    // first appearance across all leaves in all tabs. Used by both the tab bar chips
    // and pane headers so "Terminal N" is consistent regardless of split state.
    const terminalContentIndex = createMemo<Map<string, number>>(() => {
        const m = new Map<string, number>()
        let n = 0
        for (const tt of tabs()) {
            for (const l of leaves(tt.root)) {
                if (
                    l.content.startsWith(TERMINAL_PREFIX) &&
                    !m.has(l.content)
                ) {
                    m.set(l.content, ++n)
                }
            }
        }
        return m
    })

    // tabBarLabel/tabBarIcon (label + icon for a tab-rail row) are pure — extracted to panes.ts
    // (tabBarLabel/tabBarIcon) so they're unit-testable; called below with the reactive
    // terminalContentIndex()/fileIcons() maps they need.

    /** The chat pane tint color for a tab's content id, or undefined if it isn't a chat or has none. */
    function chatTabColor(content: string): string | undefined {
        if (!content.startsWith(CHAT_PREFIX)) return undefined
        return chatColor(content.slice(CHAT_PREFIX.length))
    }

    /** The chat's name for its header: the name given with `/rename` (chatNames.ts), else the
     *  user-set Tab.name of a tab the chat fills on its own. A tab name never reaches a chat that
     *  shares its tab with other panes: it names the whole tab, not this chat. */
    function tabNameForContent(content: string): string | undefined {
        const named = chatName(content.slice(CHAT_PREFIX.length))
        if (named) return named
        const solo = tabs().find(
            t => t.root.kind === 'leaf' && t.root.content === content,
        )
        return solo?.name
    }

    /** One configurable toolbar button (shared by the sidebar header bar + the tab bar).
     *  Resolves to its command(s): a `commands: [...]` list wins, else the single `command`;
     *  runs the FIRST resolvable one, disabled when none resolve (see resolveButtonCommands).
     *  The inbox button is special-cased as a DAEMON surface: hidden entirely while the daemon
     *  is off, and it carries the live due-count badge the palette command can't.
     *
     *  The RENDERING half of this lives in shell/CommandButton.tsx, which knows nothing about
     *  commands, the daemon, or the inbox — this wrapper does all the resolution and hands it
     *  plain props. */
    function ToolbarButton(props2: {
        btn: {
            command?: string
            commands?: string[]
            icon: string
            tooltip?: string
        }
    }) {
        const cmd = () => resolveButtonCommands(props2.btn, commands())[0]
        const hidden = () =>
            cmd()?.id === 'open-inbox' && !settings.daemon.enabled
        // No iconSize passed to CommandButton any more (toolbar-iconbar plan, Task 3): every
        // caller of ToolbarButton renders inside a `ui/IconBar` now (the sidebar row, the tab
        // rail's action row), which sizes every button beneath it from one setting,
        // `appearance.iconSize`. A caller-supplied `iconSize` prop still exists on
        // CommandButton and still wins if a future caller genuinely needs a different size than
        // its bar, but nothing here passes one.
        return (
            <Show when={!hidden()}>
                <Show
                    when={cmd()}
                    fallback={
                        <CommandButton
                            icon={props2.btn.icon || 'CircleHelp'}
                            disabled
                            label={`Unknown command: ${props2.btn.command}`}
                        />
                    }
                >
                    {c => (
                        <CommandButton
                            icon={props2.btn.icon}
                            label={props2.btn.tooltip ?? c().label}
                            onClick={e => c().action(e)}
                            on={c().isOn?.()}
                            keybinding={keybindingForCommand(c().id)}
                            badge={
                                c().id === 'open-inbox' ? dueCount() : undefined
                            }
                        />
                    )}
                </Show>
            </Show>
        )
    }

    // File-level actions shared by the sidebar row's menu and a file tab's menu (via FileTree).
    function fileMenuActions(path: string): MenuItem[] {
        return isExportable(path)
            ? [
                  {
                      label: 'Export…',
                      icon: 'Download',
                      onSelect: () => openExport(path),
                  },
              ]
            : []
    }

    // Shared tab context menu (right-click) — used by both the horizontal strip and the
    // vertical right-rail. Kept as one builder so the toolbar and the rail
    // never drift.
    function openTabContextMenu(e: MouseEvent, tab: Tab) {
        e.preventDefault()
        const content = tab.root.kind === 'leaf' ? tab.root.content : null
        const items: MenuItem[] = [
            {
                label: 'Rename tab…',
                icon: 'Pencil',
                onSelect: () => startRenameTab(tab.id),
            },
            {
                label: tab.pinned ? 'Unpin tab' : 'Pin tab',
                icon: tab.pinned ? 'PinOff' : 'Pin',
                onSelect: () => togglePinTab(tab.id),
            },
        ]
        if (tab.name)
            items.push({
                label: 'Reset name',
                icon: 'RotateCcw',
                onSelect: () =>
                    updateTab(tab.id, x => ({ ...x, name: undefined })),
            })
        // Chat tabs (FEATURE #75): a Color submenu that tints the WHOLE chat pane. Keyed by the chat's
        // durable content id (::chat:<uuid>), persisted per-chat (chatColors.ts) so it survives reload +
        // Cmd+Shift+T reopen; ChatView re-tints live off the signal. Each row shows a preview dot in
        // the swatch color plus a check when selected; "Reset" clears back to the theme background.
        if (content && content.startsWith(CHAT_PREFIX)) {
            const chatId = content.slice(CHAT_PREFIX.length)
            const current = chatColor(chatId)
            items.push({
                label: 'Color',
                icon: 'Palette',
                submenu: [
                    ...CHAT_COLOR_SWATCHES.map(sw => ({
                        label: sw.name,
                        icon: current === sw.value ? 'Check' : undefined,
                        prefix: <ChatColorDot color={sw.value} />,
                        onSelect: () => setChatColor(chatId, sw.value),
                    })),
                    {
                        label: 'Reset',
                        icon: current ? undefined : 'Check',
                        prefix: <ChatColorDot none />,
                        separatorBefore: true,
                        onSelect: () => setChatColor(chatId, null),
                    },
                ],
            })
        }
        // A file tab takes its file actions from the tree (below); only other tabs add them here.
        const fileTab = !!content && !isSentinel(content)
        // A tab showing one vault file gets the file tree's own menu for that file, with these
        // tab actions appended — FileTree owns create/rename/delete/visibility, so it builds it.
        // The tree claims the event with preventDefault; a path it does not hold falls through.
        if (
            fileTab &&
            !window.dispatchEvent(
                new CustomEvent('bismuth-file-menu', {
                    detail: {
                        path: content,
                        x: e.clientX,
                        y: e.clientY,
                        extra: items,
                    },
                    cancelable: true,
                }),
            )
        )
            return
        if (content) items.push(...fileMenuActions(content))
        setEditorMenu({ x: e.clientX, y: e.clientY, items })
    }

    // Status bar's single location readout (issue #10) — pure presentation of existing signals,
    // no new state. A focused FILE shows its full absolute path (vaultPath + relPath), because
    // the whole point of this readout is the path the vault tree's relative path can't give —
    // which vault the user is even in. A focused SENTINEL (graph/terminal/chat/daemon…) or no
    // focus at all has no file path to show, so it falls back to `vaultPath // label`, the same
    // friendly label the tab bar uses via `contentLabel`. `vaultPath` can be empty for a moment
    // before GET /config resolves (see above) — both branches degrade to just the relative half.
    const statusLocation = createMemo<string>(() => {
        const c = focusedContent()
        const vp = vaultPath().replace(/\/+$/, '')
        if (c && !isSentinel(c)) return vp ? `${vp}/${c}` : c
        const label = c
            ? contentLabel(c, terminalContentIndex().get(c))
            : 'no file'
        return vp ? `${vp} // ${label}` : label
    })

    /** Click-to-copy off the status bar's location readout (issue #10, mirrors issue #7's old
     *  `.status-vault` behavior) — the chat transcript's copy action: confirm via toast, and
     *  toast on rejection too since navigator.clipboard can fail (permissions, insecure context).
     *  Copies the focused FILE's absolute path when one is focused, else the vault path alone —
     *  never the sentinel label, which isn't a path. */
    const copyStatusLocation = () => {
        const c = focusedContent()
        const vp = vaultPath().replace(/\/+$/, '')
        const target = c && !isSentinel(c) ? (vp ? `${vp}/${c}` : c) : vp
        if (!target) return
        copyText(target, { ok: 'Copied path', fail: "Couldn't copy path" })
    }

    return (
        <AppFrame
            sidebarHidden={!sidebarVisible() || switcherOpen()}
            switcherActive={switcherOpen()}
            hasRail={true}
            railPinned={tabRailPinned()}
            resizing={edgeResizing()}
            sidebarSide={sidebarSide()}
            tabRailSide={tabRailSide()}
            statusBarVisible={statusBarVisible()}
            sidebarEdge={
                <Show when={!switcherOpen()}>
                    <EdgeHandle
                        panel="sidebar"
                        edge={sidebarSide()}
                        open={sidebarVisible()}
                        keybinding="toggle-sidebar"
                        resizable={sidebarVisible()}
                        reveal={
                            !sidebarVisible() && sidebarSide() !== tabRailSide()
                        }
                        onResizeStart={() => startEdgeResize('sidebarWidth')}
                        onResize={dx =>
                            resizeEdge(
                                'sidebarWidth',
                                dx,
                                sidebarSide() === 'left' ? 1 : -1,
                            )
                        }
                        onResizeEnd={endEdgeResize}
                        onActivate={toggleSidebar}
                    />
                </Show>
            }
            topStrip={
                <TopStrip
                    mac={isTauri() && IS_MAC_PLATFORM}
                    dragRegion={isTauri()}
                    fullscreen={windowFullscreen()}
                >
                    <Show when={isTauri() && !IS_MAC_PLATFORM}>
                        <WindowControls
                            onMinimize={() => void winMinimize()}
                            onToggleMaximize={() => void winToggleMaximize()}
                            onClose={() => void winClose()}
                        />
                    </Show>
                </TopStrip>
            }
            sidebar={
                <Sidebar
                    visible={sidebarVisible()}
                    side={sidebarSide()}
                    sections={sidebarSections()}
                    graphCollapsed={!anyTabOpen() || activeTabShowsGraph()}
                    graphSlotRef={el => {
                        sidebarSlot = el
                    }}
                    toolbar={
                        <For each={settings.toolbar}>
                            {btn => <ToolbarButton btn={btn} />}
                        </For>
                    }
                    tree={
                        <FileTree
                            onOpen={openFile}
                            activeFile={focusedContent()}
                            startItemDrag={startItemDrag}
                            dropHighlight={sidebarDropHighlight}
                            fileActions={fileMenuActions}
                        />
                    }
                />
            }
            main={
                <EditorPane
                    banner={<UpdateBanner />}
                    switcher={
                        <Show when={switcherOpen()}>
                            <SwitcherBar
                                onClose={closeSwitcher}
                                openFile={openFromSwitcher}
                                onResultsChange={setSwitcherResultPaths}
                            />
                        </Show>
                    }
                    bodyRef={el => {
                        editorBodyEl = el
                    }}
                >
                    <Show
                        when={activeTab()}
                        fallback={
                            <div class="graph-slot-main" ref={mainSlot} />
                        }
                    >
                        {t => (
                            <PaneTree
                                node={t().root}
                                focusId={t().focusId}
                                showHeader={leafCount(t().root) > 1}
                                onFocus={leafId => {
                                    // A mousedown on an already-focused pane must be a true
                                    // no-op: rebuilding the tab object here (even to the same
                                    // focusId) makes `activeTab()` notify, and anything reading
                                    // `props.path` through that chain (PreviewView's PDF/zoom/ink
                                    // state) would reboot on every click. See PreviewView.tsx.
                                    if (activeTab()?.focusId === leafId) return
                                    updateActiveTab(tab => ({
                                        ...tab,
                                        focusId: leafId,
                                    }))
                                }}
                                onResize={(splitId, ratio) =>
                                    updateActiveTab(tab => ({
                                        ...tab,
                                        root: setRatio(
                                            tab.root,
                                            splitId,
                                            ratio,
                                        ),
                                    }))
                                }
                                onMenu={(leafId, x, y, extra) =>
                                    setPaneMenu({
                                        x,
                                        y,
                                        items: withPaneItems(extra ?? [], paneMenuItems(leafId)),
                                    })
                                }
                                onClose={closePane}
                                dragState={drag}
                                onStartPaneDrag={(e, leafId, label) => {
                                    const content = leaves(
                                        activeTab()!.root,
                                    ).find(l => l.id === leafId)?.content
                                    const path =
                                        content &&
                                        !isSentinel(content) &&
                                        isLinkablePath(content)
                                            ? content
                                            : undefined
                                    viewDrag.startPane(
                                        e,
                                        activeTabId()!,
                                        leafId,
                                        label,
                                        path,
                                    )
                                }}
                                // Graph refresh is driven entirely by the server's SSE `dirty`
                                // signal now (it knows whether a save changed any connection), so
                                // a save itself needs no client-side graph poke.
                                onSaved={() => {}}
                                onOpen={openFile}
                                onEmptyPick={fillEmptyLeaf}
                                noteNames={noteCandidates}
                                memoryNames={memoryCandidates}
                                tagNames={tagCandidates}
                                chatTabName={tabNameForContent}
                                terminalLabel={content =>
                                    contentLabel(
                                        content,
                                        terminalContentIndex().get(content),
                                    )
                                }
                                // A ::graph pane renders just a `data-graph-host` placeholder; the single
                                // always-mounted `.graph-floater` graph below is repositioned over it (so it
                                // survives splits/tab switches without a remount). See placeFloater.
                            />
                        )}
                    </Show>
                    {/* Always-mounted terminal overlay — preserves PTY and scrollback across tab/pane switches.
              Each unique terminal content id mounts once. We position it over the matching
              data-terminal-host inside the active tab's pane tree (so terminals in splits live
              within their leaf, not over the whole editor body). When no host exists in the
              active tab the terminal is hidden but stays mounted. */}
                    <For each={terminalContents()}>
                        {id => {
                            const rect = () => terminalHostRects().get(id)
                            return (
                                <PaneOverlay
                                    kind="terminal"
                                    content={id}
                                    rect={rect()}
                                    // The overlay covers the pane-leaf, so re-trigger the leaf's pane menu
                                    // (split/close/equalize) on right-click instead of the browser default.
                                    onContextMenu={e => {
                                        const leafId = leafIdForContent(id)
                                        if (!leafId) return
                                        e.preventDefault()
                                        setPaneMenu({
                                            x: e.clientX,
                                            y: e.clientY,
                                            items: paneMenuItems(leafId),
                                        })
                                    }}
                                >
                                    <Suspense
                                        fallback={<div class="term-host" />}
                                    >
                                        <TerminalTab
                                            id={id}
                                            active={() =>
                                                focusedContent() === id
                                            }
                                            onExit={() =>
                                                closeTerminalContent(id)
                                            }
                                        />
                                    </Suspense>
                                </PaneOverlay>
                            )
                        }}
                    </For>
                </EditorPane>
            }
            rail={
                /* The tab rail — the app's ONLY tab presentation (the horizontal strip is gone). The rail cell reserves the COLLAPSED width in AppFrame's grid (on the
          `layout.tabRailSide` edge); .tab-rail-inner is absolutely anchored to that edge and widens
          toward the editor, OVER it, on hover (via CSS :hover / :focus-within), so the editor never
          reflows. Top-to-bottom: the +/terminal/chat action TOOLBAR, then the scrollable
          tab-row list. Collapsed (48px) the toolbar wraps into a centered single-icon column
          aligned with the tab icons below; expanded (240px) it lays out as horizontal rows.
          Rows sit in a straight, centered icon column (no arc offset).
          BUG #40: also gated on !switcherOpen() (tabRailVisible) — the Cmd+O quick switcher is a
          full-window search takeover that already hides the file-tree sidebar (`sidebar-hidden`,
          below); the rail used to keep floating over that takeover instead of hiding with it. The
          grid column itself collapses to 0 in lockstep via AppFrame's `data-switcher-active` state (shell/AppFrame.module.css). */
                <Show when={tabRailVisible({ switcherOpen: switcherOpen() })}>
                    <TabRail
                        pinned={tabRailPinned()}
                        resizing={edgeResizing()}
                        side={tabRailSide()}
                        edge={
                            <EdgeHandle
                                panel="tab rail"
                                edge={tabRailSide()}
                                open={tabRailPinned()}
                                keybinding="toggle-tab-rail"
                                onResizeStart={() =>
                                    startEdgeResize('tabRailWidth')
                                }
                                onResize={dx =>
                                    resizeEdge(
                                        'tabRailWidth',
                                        dx,
                                        tabRailSide() === 'right' ? -1 : 1,
                                    )
                                }
                                onResizeEnd={endEdgeResize}
                                onActivate={toggleTabRail}
                            />
                        }
                        actions={
                            /* Same settings-driven action set as the horizontal strip (tabBar: in .settings). */
                            <For each={settings.tabBar}>
                                {btn => <ToolbarButton btn={btn} />}
                            </For>
                        }
                    >
                        <Index each={tabs()}>
                            {(t, i) => {
                                const railColor = createMemo(() => {
                                    const tab = t()
                                    const leaf =
                                        leaves(tab.root).find(
                                            l => l.id === tab.focusId,
                                        ) ?? leaves(tab.root)[0]
                                    return leaf
                                        ? chatTabColor(leaf.content)
                                        : undefined
                                })
                                return (
                                    <TabRailRow
                                        label={tabBarLabel(
                                            t(),
                                            terminalContentIndex(),
                                        )}
                                        icon={
                                            tabBarIcon(t(), fileIcons()) ??
                                            'File'
                                        }
                                        color={railColor()}
                                        active={activeTabId() === t().id}
                                        pinned={!!t().pinned}
                                        dragging={draggingTabId() === t().id}
                                        sliding={draggingTabId() !== null}
                                        shift={railShiftsNow()[i] ?? 0}
                                        renaming={renamingTabId() === t().id}
                                        onActivate={() =>
                                            setActiveTabId(t().id)
                                        }
                                        onPointerDown={e =>
                                            viewDrag.startTab(
                                                e,
                                                t().id,
                                                tabBarLabel(
                                                    t(),
                                                    terminalContentIndex(),
                                                ),
                                                () => setActiveTabId(t().id),
                                                tabNotePath(t()),
                                            )
                                        }
                                        // Middle-click closes any tab (incl. a pinned one) — the escape hatch.
                                        onAuxClick={e => {
                                            if (e.button !== 1) return
                                            e.preventDefault()
                                            closeTabById(t().id)
                                        }}
                                        onDblClick={() =>
                                            startRenameTab(t().id)
                                        }
                                        onContextMenu={e =>
                                            openTabContextMenu(e, t())
                                        }
                                        onClose={e => closeTab(t().id, e)}
                                        onUnpin={() => togglePinTab(t().id)}
                                        onCommitRename={value =>
                                            commitRename(t().id, value)
                                        }
                                        onCancelRename={() =>
                                            setRenamingTabId(null)
                                        }
                                    />
                                )
                            }}
                        </Index>
                    </TabRail>
                </Show>
            }
            floater={
                /* The single always-mounted Knowledge Graph. It floats over whichever slot is active:
          the sidebar mini-square, the full main pane (no tabs), or — when a tab shows a graph
          pane — that pane's `data-graph-host` (placed by placeFloater). Reusing one instance
          everywhere means a split/tab-switch repositions it instead of tearing down + rebuilding
          the WebGL renderer (which reset the camera). `docked` (the sidebar clip-path) and `mini`
          only apply in the cramped sidebar square, not when it covers a full graph pane. */
                <GraphFloater
                    dockSide={sidebarSide()}
                    parked={floaterParked()}
                    docked={floaterDocked()}
                    ref={el => {
                        floater = el
                    }}
                >
                    {/* Inline style, not `class={graphStyles['graph-root']}`: importing
                    GraphView.module.css here (App's EAGER chunk) alongside GraphView's own LAZY
                    import of the same file made Rollup hoist the shared class-name map into App's
                    chunk, so GraphView's chunk reads it via a cross-chunk binding instead of
                    declaring it — correct at runtime, but bench/moduleClassCheck.ts's reachability
                    check only correlates a map declaration and its reads within ONE js chunk's
                    text, so it reported every other `.graph-*` class as unreached (verified false —
                    `grep '\["graph-search-bar"\]' GraphView-*.js` finds the real read, just under a
                    renamed identifier). `.graph-root`'s own declarations are all static literals
                    (no `var(--x)` tokens), so reproducing them inline avoids the eager cross-chunk
                    import — and the false positive — entirely. */}
                    <Suspense
                        fallback={
                            <div
                                style={{
                                    'container-type': 'inline-size',
                                    overflow: 'hidden',
                                    display: 'flex',
                                    'flex-direction': 'column',
                                    width: '100%',
                                    height: '100%',
                                }}
                            />
                        }
                    >
                        <GraphView
                            fill
                            mini={floaterDocked()}
                            visible={!floaterParked() && !(floaterDocked() && !sidebarVisible())}
                            graph={displayGraph()}
                            layoutPending={graph().layoutPending}
                            communitySource={graph()}
                            onOpen={id => {
                                openFile(id + '.md')
                                closeSwitcher()
                            }}
                            mode={mode()}
                            setMode={setMode}
                            local={graphLocal()}
                            setLocal={setGraphLocal}
                            active={focusedContent()}
                            searchMatchIds={
                                switcherOpen() ? switcherMatchIds() : null
                            }
                        />
                    </Suspense>
                </GraphFloater>
            }
            modals={
                <>
                    <Show when={modal() === 'command'}>
                        <CommandPalette
                            onClose={() => closeModal('command')}
                            commands={commands()}
                        />
                    </Show>
                    <Show when={modal() === 'template'}>
                        <TemplatePalette
                            onClose={() => closeModal('template')}
                            title={activeNoteTitle()}
                        />
                    </Show>
                    <Show when={folderPromptOpen()}>
                        <FolderPrompt
                            onClose={() => closeModal('folder')}
                            onOpen={doOpenFolder}
                        />
                    </Show>
                    <Show when={daemonOwnerOpen()}>
                        <DaemonOwnerModal
                            onClose={() => closeModal('daemon-owner')}
                        />
                    </Show>
                    <Show when={daemonSetupOpen()}>
                        <DaemonSetupModal
                            onClose={() => closeModal('daemon-setup')}
                        />
                    </Show>
                    <Show when={bismuthInstallOpen()}>
                        <BismuthInstallModal
                            onClose={() => closeModal('bismuth-install')}
                        />
                    </Show>
                    <Show when={freeAgentSetupOpen()}>
                        <FreeAgentSetupModal
                            onClose={() => closeModal('free-agent-setup')}
                        />
                    </Show>
                    <Show when={editDictionaryOpen()}>
                        <EditDictionaryModal
                            onClose={() => closeModal('edit-dictionary')}
                        />
                    </Show>
                    <Show when={gcalConnectOpen()}>
                        <GcalConnectModal
                            onClose={() => closeModal('gcal-connect')}
                        />
                    </Show>
                    <Show when={modal() === 'status-trust'}>
                        <StatusTrustDialog
                            command={pendingTrust()}
                            onConfirm={confirmTrust}
                            onCancel={() => closeModal('status-trust')}
                        />
                    </Show>
                    <Show when={paneMenu()}>
                        {m => (
                            <ContextMenu
                                x={m().x}
                                y={m().y}
                                onClose={() => setPaneMenu(null)}
                                items={m().items}
                            />
                        )}
                    </Show>
                    <Show when={editorMenu()}>
                        {m => (
                            <ContextMenu
                                x={m().x}
                                y={m().y}
                                items={m().items}
                                quickActions={m().quickActions}
                                onClose={() => setEditorMenu(null)}
                            />
                        )}
                    </Show>
                    <Show when={createMenu()}>
                        {m => (
                            <ContextMenu
                                x={m().x}
                                y={m().y}
                                items={m().items}
                                onClose={() => setCreateMenu(null)}
                            />
                        )}
                    </Show>
                </>
            }
            overlays={
                <>
                    {/* Floating ghost that follows the cursor during a tab/pane drag. pointer-events:none
          so elementFromPoint resolves the drop target beneath it. Width is capped to a
          tab-like size — a pane header spans the whole pane, which looked oversized — and
          the grab offset is clamped to that width so the cursor stays over the ghost. */}
                    <Show when={drag().active && drag().descriptor}>
                        <DragGhost
                            label={drag().descriptor?.label ?? ''}
                            pane={drag().descriptor?.kind === 'pane'}
                            x={
                                drag().x -
                                Math.min(
                                    drag().grabDX,
                                    Math.min(
                                        drag().descriptor?.width ?? 0,
                                        GHOST_MAX_W,
                                    ),
                                )
                            }
                            y={drag().y - drag().grabDY}
                            width={Math.min(
                                drag().descriptor?.width ?? 0,
                                GHOST_MAX_W,
                            )}
                        />
                    </Show>
                    <ToastHost />
                    <TooltipHost />
                    <GalleryHost />
                    <QuickAskHost
                        daemonEnabled={settings.daemon.enabled}
                        onOpenChat={openChatInTab}
                        noteNames={noteCandidates}
                        memoryNames={memoryCandidates}
                        tagNames={tagCandidates}
                        dragOver={
                            drag().active && drag().target?.kind === 'chat'
                        }
                    />
                </>
            }
            statusBar={
                <StatusBar
                    location={statusLocation()}
                    connected={currentConnectionState() === 'connected'}
                    daemon={daemonState({
                        enabled: settings.daemon.enabled,
                        // Unknown until the first snapshot lands: read as running rather than
                        // flash "not running" on every launch.
                        running:
                            !daemonSnapshotLoaded() ||
                            daemonSnapshot().daemon.running,
                        cronsRunning: daemonSnapshot().crons.filter(
                            c => c.running,
                        ).length,
                        inboxWorking: anyWorking(),
                    })}
                    inboxCount={dueCount()}
                    onCopyLocation={copyStatusLocation}
                    onOpenInbox={openDaemon}
                    segments={statusFeed.segments()}
                    onRunCommand={id => void commands().get(id)?.action()}
                    onTrust={command => {
                        setPendingTrust(command)
                        openModal('status-trust')
                    }}
                />
            }
        />
    )
}
