// app/src/App.tsx
import {
    batch,
    createSignal,
    onMount,
    onCleanup,
    For,
    Index,
    createMemo,
    createEffect,
    on,
    Show,
    Suspense,
    lazy,
    untrack,
} from 'solid-js'
import {
    api,
    apiBase,
    cacheScope,
    windowVault,
    summarizeSync,
} from './api'
import { persistPaneScrollFor, remapPaneScroll } from './paneScrollMemory'
import { persistPreviewViewFor } from './preview/previewViewMemory'
import { persistCommentsFor } from './editor/commentMemory'
import {
    GRAPH_CACHE_KEY,
    readArray,
    readCache,
    writeCache,
    readRaw,
    writeRaw,
    scopedKey,
} from './viewCache'
import { refreshVaultTree, vaultTree } from './treeStore'
import { createAtRoot, type CreateKind } from './blankDoc'
import { baseTemplate } from './baseViews'
import { primeNoteCache } from './noteCache'
import { setPendingCursor } from './pendingCursor'
import { applyNewNoteTemplate } from '../../core/src/newNoteTemplate'
import {
    pruneClosedEntry,
    pruneHistory,
    remapClosedEntry,
    remapContent,
    remapHistory,
    remapTree,
    showsPath,
    type NavHistory,
} from './tabPaths'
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
import { openAtPlace, type SearchPlace } from './searchPlace'
import { afterClose, afterToggle, type AppModal } from './appModal'
import { switcherMatchNodeIds } from './palette/switcherMatches'
import { TemplatePalette } from './palette/TemplatePalette'
import { keybindingForCommand } from './commandKeybindings'
import { bindCommands, resolveButtonCommands, type GraphMode } from './commands'
import { settings, setSettings, settingsHydrated } from './settings'
import { MODS_TAB } from '../../core/src/mods/types'
import { bootMods } from './mods/bootMods'
import { modContributions, modViewSource } from './mods/modHost'
import { modCommandTarget } from './mods/modCommandTarget'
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
import ChatAskHost from './chat/ChatAskHost'
import { FolderPrompt } from './FolderPrompt'
import { DaemonOwnerModal } from './daemon/DaemonOwnerModal'
import { DaemonSetupModal } from './daemon/DaemonSetupModal'
import { BismuthInstallModal } from './BismuthInstallModal'
import FreeAgentSetupModal from './chat/FreeAgentSetupModal'
import { GcalConnectModal } from './GcalConnectModal'
import { createMenuItems } from './createMenu'
import { openTemplates as openTemplatesOn } from './templates/templatesTab'
import AnkiImportModal from './AnkiImportModal'
import type { AnkiSource } from './ankiImportModel'
import StatusTrustDialog from './shell/StatusTrustDialog'
import { EditDictionaryModal } from './EditDictionaryModal'
import SaveWebPage from './clip/SaveWebPage'
import { isSettingsBuffer } from './editor/settingsBuffer'
import { resetSettingInLastEditor } from './editor/settingsFind'
import { UpdateBanner } from './UpdateBanner'
import {
    refreshDaemonPages,
    anyWorking,
    dueCount,
} from './daemon/daemonInboxApi'
import {
    daemonSnapshot,
    daemonSnapshotLoaded,
} from './daemon/daemonSnapshotStore'
import { daemonState } from './daemon/daemonState'
import { openAppWindow, openExternalUrl, pickFolder, rememberLastVault } from './appWindow'
import { releaseCommandPlan } from './updateFailure'
import {
    closedTabsStorageKey,
    resolveWindowId,
    tabsStorageKey,
} from './windowId'
import {
    adoptClosedWindows,
    deleteFromStoredLayouts,
    popClosedSession,
    renameInStoredLayouts,
} from './closedSession'
import { chatColor, setChatColor, CHAT_COLOR_SWATCHES } from './chat/chatColors'
import { installAppMenu } from './nativeAppMenu'
import { answerQuits, mayLeave } from './quitSave'
// Lazy: xterm.js + its CSS only load when a terminal tab first opens.
const TerminalTab = lazy(() =>
    import('./Terminal').then(m => ({ default: m.TerminalTab })),
)
import { selectDisplayGraph } from './graph/displayGraph'
import { setVaultGraph } from './graph/vaultGraph'
import { viewCacheStructureSig } from './graph/graphStability'
import type { GraphData } from '../../core/src/graph'
import { companionTarget } from './companionTarget'
import { disconnectGcal } from './gcalDisconnect'
import { updateReasonMessage } from '../../core/src/updateReason'
import { normalizeSidebarSections, otherSide } from '../../core/src/shellLayout'
import type { NoteCandidate } from './editor/wikilink'
import {
    memorySlugFromNodeId,
    type MemoryCandidate,
} from '../../core/src/memoryRef'
import {
    TERMINAL_PREFIX,
    GRAPH_TAB,
    INBOX_TAB,
    CRONS_TAB,
    SERVICES_TAB,
    DAEMON_LOG_TAB,
    TEMPLATES_TAB,
    isChatSurface,
    FEEDBACK_TAB,
    EXPORT_PREFIX,
    EMPTY_PANE,
    CHAT_PREFIX,
    SETTINGS_FILE,
    contentLabel,
    contentIcon,
    isSentinel,
    setHomeProvider,
} from './tabIds'
import { fileOfContent, moveFileThemes } from './fileTheme'
import { openFileThemePicker } from './openFileThemePicker'
import { startInTerminal } from './terminalStart'
import { tabRailVisible } from './tabRailVisibility'
import { routeTab } from './tabRouter'
import { isPlainTab, tabStopsIn } from './ui/focusStops'
import { chatName } from './chat/chatNames'
import { chatPaneName, statusLocationText } from './shell/statusLocation'
import {
    isClosedEntry,
    closedCap,
    pushClosed,
    remapClosed,
    remapClosedIds,
    reopenPane,
    type ClosedEntry,
} from './closedStack'
import { isExportable } from './export/formats'
import { createBootGate } from './bootGate'
import { fileIsGone, homeContent, homeSetting, retargetSeed } from './homePage'
import { moveMergeMatches } from './running/mergeMatches'
import { useRunningWork } from './app/useRunningWork'
import { useTabTidy } from './app/useTabTidy'
import { createTabSeen, tidiedMessage } from './tabTidy'
import { pushUndoToast } from './undoToast'
import { createStatusBarFeed } from './shell/statusBarFeed'
import { dictationLine, dictationPhase } from './voice/dictation'
import { handleDictationKey } from './voice/dictationKeys'
import { publishEditorTabs } from './chat/chatContext'
import { previewPane, applyZoomOp } from './preview/previewPanes'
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
    type Leaf,
    type Dir,
    type Rect,
    makeTab,
    splitLeaf,
    splitBeside,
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
    decideOpen,
    decideControlOpen,
    isNewTab,
    findNewTab,
    hasRestorableContent,
    holdsLiveChat,
    tabNotePath,
    tabBarLabel,
    tabBarIcon,
} from './panes'
import { PaneTree } from './PaneTree'
import type { EmptyPaneAction } from './emptyPaneActions'
import { WindowControls } from './shell/WindowControls'
import { TopStrip } from './shell/TopStrip'
import { StatusBar } from './shell/StatusBar'
import { CommandButton } from './shell/CommandButton'
import { Sidebar } from './shell/Sidebar'
import { DragGhost } from './shell/DragGhost'
import { createRailDragPreview } from './shell/railDragPreview'
import { GraphFloater } from './shell/GraphFloater'
import { PaneOverlay } from './shell/PaneOverlay'
import {
    liveChatSessions,
    retainChatSessions,
    deliverChatDrop,
} from './chat/chatSessions'
import {
    feedbackInterviewChatId,
    endFeedbackInterview,
} from './feedback/feedbackInterviewState'
import { TabRail } from './shell/TabRail'
import { TabRailRow } from './shell/TabRailRow'
import PanelToggle from './shell/PanelToggle'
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
import { editorOfNote, insertTextAtCoords, insertIntoFocusedEditor } from './editorRegistry'
import { noteDropAt } from './editor/noteDrop'
import { putNote } from './editor/noteMenu'
import { ContextMenu, type MenuItem, type QuickAction } from './ui/ContextMenu'
import { revealFile } from './ui/openNote'
import { withPaneItems } from './paneMenuExtras'
import { isTauri } from './platform'
import { plural } from './plural'
import './global.css'
import { createWindowFullscreen } from './app/useWindowFullscreen'
import { createVaultPath } from './app/useVaultPath'
import { installChatTabProviders } from './app/installChatTabProviders'
import { useBootSplash } from './app/useBootSplash'
import { registerFileEvents } from './app/registerFileEvents'
import { useNativeDrop } from './app/useNativeDrop'
import { useFirstRunHandoff } from './app/useFirstRunHandoff'
import { reportTaskMigration } from './app/reportTaskMigration'
import { registerContextMenuEvents } from './app/registerContextMenuEvents'
import { useWarmLazyChunks } from './app/useWarmLazyChunks'
import { useDaemonInboxPoll } from './app/useDaemonInboxPoll'
import WaitingPages from './daemon/WaitingPages'
import { useSidebarPages } from './app/useSidebarPages'
import { useInboxArrivals } from './app/useInboxArrivals'
import { useLearnFromChats } from './app/useLearnFromChats'
import { providerLabel } from './chat/chatProvider'
import { resolveBackendId } from '../../core/src/agentBackends/catalog'
import LearnFromChatsDialog from './daemon/LearnFromChatsDialog'
import { useDoctorToast } from './app/useDoctorToast'
import { useSettingsCssVars } from './app/useSettingsCssVars'
import { canBeSeeThrough, useTransparentWindow } from './app/useTransparentWindow'
import { useMenuBar } from './menuBar/useMenuBar'
import { winMinimize, winToggleMaximize, winClose } from './app/windowControls'
import ChatColorDot from './chat/ChatColorDot'
import { isMacPlatform } from './platform'
import { detectAiActive as detectAi } from './ai/detectAiActive'

// Tabs persist per-window. localStorage is shared across all same-origin windows (browser
// windows and the desktop app's WebviewWindows alike), so a single global key made every
// window mirror — and then clobber — the others' tabs. Key the layout by this window's id
// instead: the primary window ("main") keeps the historical key, so an existing saved
// layout still loads; opened windows carry a distinct id via `?w=`. See windowId.ts.
const TABS_STORAGE_KEY = tabsStorageKey(resolveWindowId())
// This window's Reopen closed tab stack, persisted beside its layout so it survives a relaunch.
const CLOSED_TABS_STORAGE_KEY = closedTabsStorageKey(resolveWindowId())
const SIDEBAR_STORAGE_KEY = 'bismuth-sidebar-visible-v1'
// The right tab rail's pinned-open state, persisted the same way the sidebar's is. Not a
// `.settings` key: this is a per-window layout preference the user flips with a shortcut, the
// same category as the sidebar toggle above and the graph's 2D/3D flag, and none of those
// belong in a file the user hand-edits. The KEYBINDING is still a settings key (and so
// remappable) — see core/src/keybindings.ts's `toggle-tab-rail`.
const TAB_RAIL_PINNED_STORAGE_KEY = 'bismuth-tab-rail-pinned-v1'
// Max width of the floating drag-ghost. A pane header spans the whole pane, which
// looked oversized as a ghost; cap it to a tab-like chip.
const GHOST_MAX_W = 200

// Top strip / platform titlebar (bismuth-design/ascii/README.md "Screens -> App shell"). macOS gets a
// transparent Overlay titlebar (native traffic lights float over the strip, see lib.rs
// build_main_window) — no typed window controls there. Windows/Linux run fully undecorated
// (decorations(false)) and get typed `- + x` controls wired to the Tauri window API. A
// static check (not a signal): the platform never changes mid-session.
const IS_MAC_PLATFORM = isMacPlatform()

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
    // double-rAF rather than the graph's own first paint. `hidden` still bypasses the paint wait for a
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
    const [graphLoaded, setGraphLoaded] = createSignal(false)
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

    const windowFullscreen = createWindowFullscreen()
    const vaultPath = createVaultPath()

    installChatTabProviders()

    // Restore persisted tab/pane layout at setup (before any persist effect runs, so we never
    // clobber storage with the initial empty state). The graph/vault list isn't loaded yet, so we
    // keep every leaf here; the bismuth-deleted reconciliation prunes any gone file once edits occur.
    // A reload, a quit, a crash and a computer restart all come back to the same layout: the persist
    // effect below writes it on every change, so the last write is the layout the window closed on.
    const restored = deserializeTabs(readRaw(TABS_STORAGE_KEY), () => true)
    // Each pane's scroll spot is stored under its leaf id, and this load minted new ids: move the
    // stored spots onto them before any pane mounts and reads its own (paneScrollMemory.ts).
    persistPaneScrollFor(cacheScope(), restored.ids)
    // Before any file is opened, so a rename or move made first carries the file's saved view along.
    persistPreviewViewFor(cacheScope())
    persistCommentsFor(cacheScope())
    // What a new tab, a first launch and closing the last tab open: the `homePage` setting, the graph
    // by default. A home file that is gone reads as the graph, not as a blank note under its name.
    // Deleted paths are held until the next tree lands, since the cached one still lists them.
    const [deletedPaths, setDeletedPaths] = createSignal<string[]>([])
    const [treeLanded, setTreeLanded] = createSignal(vaultTree().length > 0)
    createEffect(
        on(
            vaultTree,
            () => {
                setTreeLanded(true)
                setDeletedPaths([])
            },
            { defer: true },
        ),
    )
    const homeFileMissing = (path: string): boolean =>
        fileIsGone(path, treeLanded() ? vaultTree().map(e => e.path) : null, deletedPaths())
    const home = createMemo(() => homeContent(settings.homePage, homeFileMissing))
    setHomeProvider(home)
    onCleanup(() => setHomeProvider(null))
    // The home tab (`home()`) is a real tab: there's no
    // separate floating "default view", so when nothing is restored we open with it. The no-empty-state effect keeps this
    // invariant (a graph tab always exists) at runtime.
    const initialTabs =
        restored.tabs.length > 0
            ? restored.tabs
            : [makeTab(home())]
    const [tabs, setTabs] = createSignal<Tab[]>(initialTabs)
    const [activeTabId, setActiveTabId] = createSignal<string | null>(
        restored.activeTabId ?? initialTabs[0]?.id ?? null,
    )
    // The seed above read settings.homePage from the cross-vault localStorage seed, before GET
    // /settings landed. Once the real settings hydrate, retarget the seeded home tab, but only
    // while it is still exactly as seeded (the user has not navigated it).
    if (restored.tabs.length === 0) {
        const seedId = initialTabs[0].id
        let seedContent = home()
        const retarget = (want: string) => {
            setTabs(ts =>
                ts.map(t => {
                    if (t.id !== seedId || t.root.kind !== 'leaf') return t
                    const next = retargetSeed(t.root.content, seedContent, want)
                    return next === undefined
                        ? t
                        : { ...t, root: { ...t.root, content: next } }
                }),
            )
            seedContent = want
        }
        createEffect(
            on(settingsHydrated, hydrated => hydrated && retarget(home()), { defer: true }),
        )
        // The first tree can show that the home file is gone, after the settings already named it.
        createEffect(
            on(
                treeLanded,
                landed => landed && home() === GRAPH_TAB && retarget(GRAPH_TAB),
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
    const contextLeaf = createMemo<{ id: string; content: string } | null>(() => {
        const t = activeTab()
        if (!t) return null
        const all = leaves(t.root)
        const focused = all.find(l => l.id === t.focusId)
        if (!focused) return null
        if (!focused.content.startsWith(CHAT_PREFIX)) {
            lastNonChatLeaf.set(t.id, focused.id)
            return focused
        }
        const prev = all.find(l => l.id === lastNonChatLeaf.get(t.id))
        return prev && !prev.content.startsWith(CHAT_PREFIX) ? prev : null
    })
    const contextContent = () => contextLeaf()?.content ?? null
    createEffect(() => {
        const c = contextContent()
        publishEditorTabs({
            openFiles: openContents()
                .filter(c => !isSentinel(c))
                .map(c => ({ path: c, label: contentLabel(c) })),
            activeFile: c && !isSentinel(c) ? c : null,
            activePane: c ? paneContextLabel(c, mode(), graphLocal()) : null,
            activeLeafId: c && !isSentinel(c) ? (contextLeaf()?.id ?? null) : null,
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
    const histories = new Map<string, NavHistory>()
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
    const toggleTransparentMode = () => {
        if (!canBeSeeThrough()) return void pushToast('transparent mode works in the desktop app, not in a browser')
        setSettings('appearance', 'transparentMode', !settings.appearance.transparentMode)
    }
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
    const paneMenuItems = (leafId: string): MenuItem[] => {
        // The keys act on the focused pane, and a right-click on a terminal does not focus its own.
        const focused = activeTab()?.focusId === leafId
        return [
            {
                label: 'Split right',
                keybinding: focused ? 'split-right' : undefined,
                icon: 'PanelRight',
                onSelect: () => splitPane(leafId, 'row'),
            },
            {
                label: 'Split down',
                keybinding: focused ? 'split-down' : undefined,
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
                          keybinding: 'equalize-panes',
                          icon: 'Columns3',
                          separatorBefore: true,
                          onSelect: () => equalizePanes(),
                      } as MenuItem,
                  ]
                : []),
            {
                label: 'Close pane',
                keybinding: focused ? 'close-pane' : undefined,
                icon: 'X',
                danger: true,
                separatorBefore: true,
                onSelect: () => closePane(leafId),
            },
        ]
    }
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
    onMount(() =>
        registerContextMenuEvents({
            setEditorMenu,
            runEmojiLibrary: insert => runEmojiLibrary(insert),
        }),
    )

    useWarmLazyChunks()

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
        setGraphLoaded(true)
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
            // Read with the lens off, every change of pane would make the same graph anew.
            activeId: graphLocal() ? (focusedContent()?.replace(/\.md$/i, '') ?? null) : null,
        }),
    )

    // What a ```live-graph block in a note draws (graph/LiveGraph.tsx).
    createEffect(() =>
        setVaultGraph({
            graph: graph(),
            loaded: graphLoaded(),
            needViews: () => void ensureViewLayouts(),
            open: id => openFile(id + '.md'),
        }),
    )
    onCleanup(() => setVaultGraph(null))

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
    // Back returns to the home page.
    const openInPlace = (tabId: string, leafId: string, content: string) => {
        // A restored or first-launch tab has no history yet: record what it shows, so Back returns there.
        const shown = tabs()
            .flatMap(t => leaves(t.root))
            .find(l => l.id === leafId)?.content
        if (shown !== undefined && !histories.has(leafId)) recordNav(leafId, shown)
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
    const resolveCompanionTarget = (path: string): string => companionTarget(path, vaultTree())
    const openFile = (path: string) => {
        const target = resolveCompanionTarget(path)
        const decision = decideOpen(tabs(), activeTab(), target, home())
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
    // open, Cmd+T focuses it; otherwise a fresh home tab. A home that is not the graph opens like
    // any file or page, so one already open in a pinned tab or a split is focused, never doubled.
    const newTab = () => {
        const content = home()
        if (content !== GRAPH_TAB) {
            openFile(content)
            return
        }
        const existing = findNewTab(tabs())
        if (existing) {
            setActiveTabId(existing.id)
            return
        }
        openInFreshTab(content)
    }
    const setHome = (content: string | null) => {
        const setting = content === null ? null : homeSetting(content)
        if (setting === null) {
            pushToast("This pane can't be the new tab page")
            return
        }
        setSettings('homePage', setting)
        pushToast(`New tabs open ${setting === '' ? 'the graph' : contentLabel(content!)}`)
    }
    const setHomePage = () => setHome(focusedContent())
    const resetHomePage = () => setHome(GRAPH_TAB)
    const resetSetting = () => {
        const isDone = isSettingsBuffer(focusedContent()) && resetSettingInLastEditor()
        if (!isDone) pushToast('Put the caret on a setting in .settings first')
    }
    const pickFocusedFileTheme = () => {
        const path = fileOfContent(focusedContent() ?? '')
        if (!path || path === SETTINGS_FILE) {
            pushToast('This pane has no file to give a theme')
            return
        }
        openFileThemePicker(path, contentLabel(path))
    }
    const openSettings = () => openTool(SETTINGS_FILE)
    // `start` names an ai provider the new shell runs at once.
    const openTerminal = (start?: string) => {
        const id = TERMINAL_PREFIX + crypto.randomUUID()
        if (start) startInTerminal(id, start)
        openTool(id)
    }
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
    const openFromSwitcher = (path: string, place?: SearchPlace) => {
        const target = switcherTarget()
        setSwitcherTarget(null)
        const file = resolveCompanionTarget(path)
        openAtPlace(file, place, () => {
            if (target && fillPane(target.tabId, target.leafId, file)) return target.leafId
            openFile(path)
            return activeTab()?.focusId
        })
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
    // What a new item starts with: a base its config on line 1, a note the configured template.
    const fillNew = async (kind: CreateKind, path: string, view?: string) => {
        if (kind === 'base') await api.write(path, baseTemplate(view ?? 'table'))
        if (kind !== 'file') return
        await applyNewNoteTemplate({
            templatePath: settings.templates.newNote,
            now: new Date(),
            settledPath: Promise.resolve(path),
            io: {
                readTemplate: p => api.read(p),
                write: (p, text) => api.write(p, text).then(() => undefined),
                primeCache: primeNoteCache,
                setCursor: setPendingCursor,
            },
        }).catch(e => pushFailureToast(`Template failed: ${(e as Error).message}`, e))
    }
    // Create an item at the vault root and open it; a folder has no page, so a toast names it.
    const createAndOpen = (kind: CreateKind, view?: string) =>
        void createAtRoot(kind, view, {
            entries: () => refreshVaultTree().catch(() => vaultTree()),
            create: (path, fsKind) => api.create(path, fsKind),
            fill: path => fillNew(kind, path, view),
            open: path => (kind === 'dir' ? pushToast(`Created ${path}`) : openFile(path)),
            failed: e => pushFailureToast(`Create failed: ${(e as Error).message}`, e),
        })
    // The file tree takes a new note, folder or base, since it opens the row for naming. When
    // `layout.sidebar` leaves `files` out there is no tree to take it, and it is made here.
    const newInTree = (kind: CreateKind, view?: string) => {
        const e = new CustomEvent('bismuth-new', { detail: { kind, view }, cancelable: true })
        if (window.dispatchEvent(e)) createAndOpen(kind, view)
    }
    const newNote = () => newInTree('file')
    const newFolder = () => newInTree('dir')
    const newBase = () => newInTree('base')
    // The vault's first broken-and-lonely-notes base, made at the vault root when there is none.
    const openLinkProblems = async () => {
        try {
            openFile((await api.linksBase()).path)
        } catch (e) {
            pushFailureToast(`couldn't open broken and lonely notes: ${(e as Error).message}`, e)
        }
    }
    // Export the current tab: open the export tab for the focused file.
    // Only real, exportable documents (note/base/sheet/drawing) qualify — sentinels like the
    // graph/calendar/terminal can't be exported, so we nudge instead.
    const exportActive = () => {
        const c = focusedContent()
        if (c && !isSentinel(c) && isExportable(c)) {
            openExport(c)
            return
        }
        pushToast('Open a note, base, or sheet to export it')
    }
    // Resolve the active note's path, then hand the detection (toast progress included) to
    // ai/detectAiActive.ts, which stays out of the boot bundle's detector import.
    const detectAiActive = () => {
        const c = focusedContent()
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
        const vault = windowVault()
        if (vault) url.searchParams.set('vault', vault)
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
            // the backend's port is new at every launch; the folder is what the window's saved state is kept under
            win.searchParams.set('vault', folder)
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
        const id = pushToast('Re-registering the daemon service…', { ttl: 0 })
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
        const id = pushToast('Checking for a Bismuth update…', { ttl: 0 })
        let status
        try {
            status = await api.updateStatus({ fresh: true })
        } catch {
            updateToast(id, "Couldn't reach the update service", 4000)
            return
        }
        // A release build (installed from GitHub Releases) has its own wording; a source build
        // falls through to the git-based messages below.
        const release = releaseCommandPlan(status)
        if (release) {
            if (release.kind === 'apply') {
                updateToast(id, release.text)
                void applyUpdateAndRelaunch({ toastId: id })
            } else if (release.download) {
                const page = release.download
                dismissToast(id)
                pushToast(release.text, {
                    ttl: 10000,
                    action: {
                        label: 'download',
                        onClick: () => void openExternalUrl(page),
                    },
                })
            } else updateToast(id, release.text, 6000)
            return
        }
        if (!status.available) {
            // available:false has several causes — only "no reason" means genuinely up to date.
            // A reason (TCC access-denied / non-source build / missing repo) means we COULDN'T check,
            // so say that honestly instead of falsely claiming it's up to date.
            const r = status.reason
            const msg = !r ? 'Bismuth is up to date' : updateReasonMessage(r)
            updateToast(id, msg, 6000)
            return
        }
        updateToast(
            id,
            `Updating Bismuth (${plural(status.behind, 'commit')} behind)…`,
        )
        void applyUpdateAndRelaunch({ toastId: id })
    }
    // "Switch to release updates…" — a build from source installs the newest GitHub release in its
    // place and updates from releases after that. The backend checks first (a release exists for this
    // machine, and it holds every commit of this build) and answers a refusal as the failure toast;
    // otherwise the shared run's toast reports the download and the relaunch.
    const switchToRelease = () => {
        if (updateRun()) return showUpdateToast()
        const id = pushToast('Switching Bismuth to release updates…', { ttl: 0 })
        void applyUpdateAndRelaunch({ toastId: id, toRelease: true })
    }
    // "Cancel Bismuth update" — the same cancel as the banner's and the progress toast's.
    const cancelAppUpdate = () => {
        if (!updateRun()) pushToast('No Bismuth update is running')
        else void cancelUpdate()
    }
    // Custom spellcheck dictionary editor — view/remove the user's added words.
    const editDictionaryOpen = () => modal() === 'edit-dictionary'
    const openEditDictionary = () => openModal('edit-dictionary')
    const openSaveWebPage = () => openModal('save-web-page')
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
    // The command opens the dialog empty; an Anki package dropped on the file tree opens it with that
    // file and the folder it was dropped on.
    const [ankiDrop, setAnkiDrop] = createSignal<{ source: AnkiSource; into: string } | null>(null)
    const importAnki = (drop: { source: AnkiSource; into: string } | null = null) => {
        setAnkiDrop(drop)
        openModal('import-anki')
    }
    const gcalConnectOpen = () => modal() === 'gcal-connect'
    const openGcalConnect = () => openModal('gcal-connect')
    // "Sync Google Calendar" command — two-way sync with the configured base.
    const gcalSync = async () => {
        const id = pushToast('Syncing Google Calendar…', { ttl: 0 })
        try {
            updateToast(id, summarizeSync(await api.gcalSync()), 4000)
        } catch (e) {
            updateToast(id, `sync failed: ${(e as Error).message}`, 6000)
        }
    }
    // Direct "Disconnect Google Calendar" command (revoke + wipe stored tokens).
    const gcalDisconnect = () => disconnectGcal(api.gcalDisconnect)
    const newSpreadsheet = () => createAndOpen('sheet')
    const newDrawing = () => createAndOpen('draw')
    // The "+" create chooser: one menu listing every creatable artifact (note, folder,
    // base, spreadsheet, drawing) plus each configured daily-note type. Items reuse the
    // bound create commands so there's a single source of truth for labels/icons/actions.
    // Anchored under the toolbar button it was launched from; a fixed top-left fallback
    // covers palette/no-event invocations.
    const openCreateMenu = (e?: MouseEvent) => {
        const map = commands()
        const items = createMenuItems({
            command: id => map.get(id),
            newBase: view => newInTree('base', view),
            dailyNoteIds: (settings.dailyNotes ?? []).map(dn => dn.id),
        })
        const rect = (
            e?.currentTarget as HTMLElement | null
        )?.getBoundingClientRect()
        const x = rect ? rect.left : 8
        const y = rect ? rect.bottom + 4 : 48
        setCreateMenu({ x, y, items })
    }
    // Open the Knowledge Graph as its own tab (focuses the existing graph tab if already open).
    const openGraph = () => openTool(GRAPH_TAB)
    // The status-bar inbox readout and `open-inbox` all land here.
    const openInbox = () => openTool(INBOX_TAB)
    const openCrons = () => openTool(CRONS_TAB)
    const openServices = () => openTool(SERVICES_TAB)
    const openDaemonLog = () => openTool(DAEMON_LOG_TAB)
    const editDaemonIdentity = async () => {
        try {
            // A missing note reads as empty. Only a vault whose daemon is on gets one made: its
            // presence alone puts every chat under the daemon's name.
            if (!(await api.read('.daemon/identity.md'))) {
                if (!settings.daemon.enabled) {
                    pushToast('This vault has no daemon yet. Run Set up daemon… to make one.')
                    return
                }
                await api.setDaemonName((await api.daemonStatus()).name)
            }
            openFile('.daemon/identity.md')
        } catch (e) {
            pushFailureToast(`Couldn't open the daemon's identity: ${(e as Error).message}`, e)
        }
    }
    const openFeedback = () => openTool(FEEDBACK_TAB)
    const openMods = () => openTool(MODS_TAB)
    const openTemplates = () => openTool(TEMPLATES_TAB)
    const newNoteFromTemplate = () => openTemplatesOn('notes', openTool)
    const runModCommand = (id: string) => {
        const target = modCommandTarget(modContributions().pages, id)
        if ('open' in target) openTool(target.open)
        else modViewSource()?.run(target.run)
    }
    // Deduped (inflight.ts): mount, the SSE-triggered refresh and the poll interval below can all
    // want a /daemon/pages round trip within the same tick at boot — share one in-flight request.
    const refreshInbox = dedupeInflight(refreshDaemonPages)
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
        // From the editor's box: from its text, `findFromDOM` answers with a note shown inside it.
        const view =
            active instanceof HTMLElement
                ? EditorView.findFromDOM(active.closest<HTMLElement>('.cm-editor') ?? active)
                : null
        // Only the note Editor provides notePathFacet; the chat composer, Bases fields and table
        // cell editors are CodeMirror too, and `insert` must never write into those.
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
    // `open in chat`: a chat continues in its own tab — the quick-ask popover's, under the same id.
    // The tab is added before the popover lets go of the id, so the retained set never loses it
    // (no reconnect).
    const openChatInTab = (chatId: string) => {
        const active = activeTab()
        if (active && isNewTab(active, home())) {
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
    // the home tab. The close handler already swaps atomically; this is the catch-all.
    createEffect(() => {
        if (tabs().length === 0) openFile(home())
    })
    const openDailyNote = async (id: string) => {
        try {
            const { path } = await api.dailyNote(id)
            openFile(path)
            revealFile(path)
        } catch (e) {
            pushFailureToast(`Daily note failed: ${(e as Error).message}`, e)
        }
    }
    // Archive (permanently delete) completed/cancelled tasks. "archiveTasks" targets the
    // active note; "archiveAllTasks" sweeps the whole vault. Git retains the history.
    const archiveError = (e: unknown) =>
        pushFailureToast(`Archive failed: ${(e as Error).message}`, e)
    const archiveTasks = async () => {
        const c = focusedContent()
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
                openTerminal: () => openTerminal(),
                openSearch,
                newNote,
                newFolder,
                newBase,
                openLinkProblems,
                newSpreadsheet,
                newDrawing,
                importAnki: () => importAnki(),
                openCreateMenu,
                createMenuOpen: () => createMenu() !== null,
                openGraph,
                openInbox,
                openCrons,
                openServices,
                openDaemonLog,
                editDaemonIdentity,
                openFeedback,
                openMods,
                openTemplates,
                newNoteFromTemplate,
                runModCommand,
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
                toggleTransparentMode,
                togglePdfDarkMode,
                setHomePage,
                resetHomePage,
                resetSetting,
                pickFileTheme: pickFocusedFileTheme,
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
                switchToRelease,
                openEditDictionary,
                openSaveWebPage,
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
            modContributions().commands,
        )

    // Boot the mod runtime once the real settings are in (which mods are on lives in `.settings`).
    let modsBooted = false
    createEffect(() => {
        if (modsBooted || !settingsHydrated()) return
        modsBooted = true
        const rt = bootMods({
            runAppCommand: id => {
                if (!UI_CONTROL_BLOCKLIST.includes(id)) void commands().get(id)?.action()
            },
            openPath: openFile,
        })
        onCleanup(() => rt.dispose())
    })

    const quits = answerQuits()
    onCleanup(() => void quits.then(stop => stop()))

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
                importAnki: () => importAnki(),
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

    useTransparentWindow(windowFullscreen, limit => void pushToast(limit, { ttl: 8000 }))
    useSettingsCssVars()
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
                const pv = untrack(() => previewPane(l.id)?.state())
                return {
                    leafId: l.id,
                    content: l.content,
                    label: contentLabel(l.content, idx),
                    icon: contentIcon(l.content),
                    active: l.id === t.focusId,
                    ...(pv && {
                        preview: {
                            page: pv.page,
                            pageCount: pv.pageCount,
                            zoom: pv.zoom,
                            mode: pv.mode,
                        },
                    }),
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
    // When each tab was last on screen is noted here and goes into the same blob.
    const tabSeen = createTabSeen(restored.seen)
    const saveTabs = () =>
        writeRaw(
            TABS_STORAGE_KEY,
            serializeTabs(tabs(), activeTabId(), Date.now(), vaultPath(), tabSeen.at),
        )
    createEffect(() => {
        tabSeen.look(tabs(), activeTabId(), Date.now())
        saveTabs()
        uiControl?.heartbeat(listTabsSnapshot())
    })
    // Stack of what closed in this window's session, for "Reopen closed tab" (Cmd+Shift+T):
    // whole tabs (the tab X, the Close-tab command, a tab's last pane) with their split layout and
    // rail index, and single panes closed out of a split (Cmd+W), which go back beside their old
    // sibling (closedStack.ts). Persisted per window, so after a relaunch it still reopens what
    // closed last; its entries follow the restored layout's fresh ids.
    let closedStack: ClosedEntry[] = remapClosedIds(
        readArray(CLOSED_TABS_STORAGE_KEY, isClosedEntry),
        restored.ids,
    )
    const setClosedStack = (next: ClosedEntry[]) => {
        closedStack = next
        writeCache(CLOSED_TABS_STORAGE_KEY, next)
    }
    // Close one tab by id (its whole pane tree goes with it), recording it for reopen. `among`: how
    // many tabs close together with it.
    const closeTabById = (id: string, among = 1) => {
        const closing = tabs().find(t => t.id === id)
        if (closing) {
            setClosedStack(pushClosed(closedStack, {
                kind: 'tab',
                tab: closing,
                index: tabs().indexOf(closing),
            }, closedCap(closedStack, among)))
        }
        setTabs(ts => {
            const i = ts.findIndex(t => t.id === id)
            if (i === -1) return ts
            const next = ts.filter(t => t.id !== id)
            // Never fall back to an empty state: closing the last tab reopens the home tab in its
            // place (atomic, so there's no flash of the old main-pane default view).
            if (next.length === 0) {
                const content = home()
                // A home page with a live chat is left closed for one pass, so its conversation ends;
                // the no-tabs effect then opens a fresh one.
                if (holdsLiveChat(content)) {
                    setActiveTabId(null)
                    return []
                }
                const tab = makeTab(content)
                recordNav(tab.root.id, content)
                setActiveTabId(tab.id)
                return [tab]
            }
            if (activeTabId() === id)
                setActiveTabId(next[Math.min(i, next.length - 1)]?.id ?? null)
            return next
        })
    }
    // Put a closed tab back in the rail, revived with fresh ids (via the persistence round-trip so no
    // id collides with a live pane). Not focused here.
    const reviveTab = (entry: Extract<ClosedEntry, { kind: 'tab' }>): Tab | undefined => {
        const last = entry.tab
        const { tabs: revived, ids: revivedIds } = deserializeTabs(
            serializeTabs([last], last.id),
            () => true,
        )
        const tab = revived[0]
        if (!tab) return
        // Its panes reopen where they were scrolled, under their fresh ids.
        remapPaneScroll(revivedIds)
        // Panes closed out of this tab before it closed now point at its fresh ids.
        setClosedStack(remapClosed(closedStack, last, tab))
        // Back at its old place in the rail; insertTabAt keeps pins first.
        setTabs(ts => insertTabAt(ts, tab, entry.index))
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
        return tab
    }
    // Reopen what closed last and focus it.
    const reopenClosedTab = () => {
        const entry = closedStack[closedStack.length - 1]
        if (entry) setClosedStack(closedStack.slice(0, -1))
        if (entry?.kind === 'pane') {
            const out = reopenPane(tabs(), entry)
            batch(() => {
                setTabs(sortPinned(out.tabs))
                setActiveTabId(out.tabId)
            })
            if (!histories.has(out.leafId)) recordNav(out.leafId, out.content)
            return
        }
        if (entry) {
            const tab = reviveTab(entry)
            if (tab) setActiveTabId(tab.id)
            return
        }
        // Nothing left in THIS window's stack: fall back to the most recently closed WINDOW and
        // restore all of its tabs into this window. Second windows closed since the last reopen
        // join that stack first, so the newest closed window is the one that comes back.
        void reopenClosedWindow()
    }
    const worthReopening = (blob: string) =>
        hasRestorableContent(deserializeTabs(blob, () => true).tabs, home())
    const reopenClosedWindow = async () => {
        // Which windows are still open, from core's control-channel registry. Only trusted when it
        // lists this window too; otherwise a live window could lose its layout, so skip adopting.
        const open = await api
            .uiWindows()
            .then(ws => new Set(ws.map(w => w.id)))
            .catch(() => null)
        if (open?.has(resolveWindowId())) adoptClosedWindows(open, worthReopening)
        const blob = popClosedSession(worthReopening)
        if (!blob) return
        const {
            tabs: revived,
            activeTabId: revivedActive,
            ids: revivedIds,
        } = deserializeTabs(blob, () => true)
        if (!revived.length) return
        remapPaneScroll(revivedIds)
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
    // `layout.closeTabsAfterDays`: tabs nobody looked at for that long close by themselves, each onto the
    // Reopen closed tab stack. The message's undo puts back the ones still there, newest close first, so
    // each index is right again, and leaves the tab on screen where it is.
    useTabTidy({
        tabs,
        activeId: activeTabId,
        seen: tabSeen,
        dragging: () => draggingTabId() !== null,
        save: saveTabs,
        close: (old, days) => {
            const names = old.map(t => tabBarLabel(t, terminalContentIndex()))
            const ids = new Set(old.map(t => t.id))
            batch(() => ids.forEach(id => closeTabById(id, ids.size)))
            pushUndoToast(tidiedMessage(names, days), () =>
                batch(() => {
                    for (const e of [...closedStack].reverse()) {
                        if (e.kind !== 'tab' || !ids.has(e.tab.id)) continue
                        setClosedStack(closedStack.filter(x => x !== e))
                        reviveTab(e)
                    }
                }),
            )
        },
    })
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

    // The pane an app-control call targets. Only the active tab's panes are mounted, so a
    // background tab has nothing to act on: say so rather than silently focusing it.
    const resolveActivePane = (
        tabId: string | undefined,
        leafId: string | undefined,
    ): { leaf: Leaf } | { error: string } => {
        const tab = activeTab()
        if (!tab) return { error: 'no tab is open' }
        if (tabId && tabId !== tab.id)
            return {
                error: tabs().some(t => t.id === tabId)
                    ? `tab "${tabId}" is not the active tab — run \`bismuth app focus ${tabId}\` first`
                    : `no tab "${tabId}"`,
            }
        const id = leafId ?? tab.focusId
        const leaf = leaves(tab.root).find(l => l.id === id)
        return leaf ? { leaf } : { error: `no pane "${id}" in the active tab` }
    }

    onMount(() => {
        const handle = connectUiControl(resolveWindowId(), {
            listTabs: () => listTabsSnapshot(),
            openTab: ({ content, leafId, start }) => {
                // `newTab` is accepted for compatibility and ignored: an implicit open never
                // replaces a pane with content (#56). Only a named pane (`--pane`) or a focused
                // empty one is filled (decideControlOpen).
                if (typeof content !== 'string' || !content)
                    return { ok: false, error: 'missing content' }
                // A retired sentinel from an old script (`app open ::search`) lands on its modern
                // page, the same rewrite a restored layout gets (panes.ts LEGACY_CONTENT_IDS).
                const id = legacyContentId(content)
                if (id.startsWith(CHAT_PREFIX))
                    return {
                        ok: false,
                        error: 'opening chat tabs via app control is disabled',
                    }
                if (start && id.startsWith(TERMINAL_PREFIX)) startInTerminal(id, start)
                const target = resolveCompanionTarget(id)
                const d = decideControlOpen(tabs(), activeTab(), target, leafId, home())
                if (d.kind === 'error') return { ok: false, error: d.error }
                if (d.kind === 'fill') {
                    if (!fillPane(d.tabId, d.leafId, target))
                        return { ok: false, error: `no pane "${d.leafId}"` }
                    return {
                        ok: true,
                        opened: target,
                        tabId: d.tabId,
                        leafId: d.leafId,
                    }
                }
                openFile(id)
                return { ok: true, opened: target }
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
            splitPane: ({ content, tabId, leafId, side, size }) => {
                const id = resolveCompanionTarget(legacyContentId(content))
                if (id.startsWith(CHAT_PREFIX))
                    return {
                        ok: false,
                        error: 'opening chat tabs via app control is disabled',
                    }
                // The pane to split beside: --pane names it, else the focused pane of --tab, else
                // of the active tab.
                const tab = leafId
                    ? tabs().find(t => leaves(t.root).some(l => l.id === leafId))
                    : tabs().find(t => t.id === (tabId ?? activeTabId()))
                if (!tab)
                    return {
                        ok: false,
                        error: leafId
                            ? `no pane "${leafId}"`
                            : `no tab "${tabId ?? ''}"`,
                    }
                const out = splitBeside(
                    tab.root,
                    leafId ?? tab.focusId,
                    id,
                    side,
                    size,
                )
                if (!out) return { ok: false, error: 'no pane to split' }
                batch(() => {
                    updateTab(tab.id, t => ({
                        ...t,
                        root: out.root,
                        focusId: out.newLeafId,
                    }))
                    setActiveTabId(tab.id)
                })
                recordNav(out.newLeafId, id)
                return {
                    ok: true,
                    result: { tabId: tab.id, leafId: out.newLeafId, content: id },
                }
            },
            scrollPane: ({ tabId, leafId, op }) => {
                const target = resolveActivePane(tabId, leafId)
                if ('error' in target) return { ok: false, error: target.error }
                const { leaf } = target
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
            zoomPane: ({ tabId, leafId, op }) => {
                const target = resolveActivePane(tabId, leafId)
                if ('error' in target) return { ok: false, error: target.error }
                const { leaf } = target
                const pane = previewPane(leaf.id)
                if (!pane)
                    return {
                        ok: false,
                        error: `pane ${leaf.id} is not a pdf or image preview`,
                    }
                const refused = applyZoomOp(pane, op)
                if (refused) return { ok: false, error: refused }
                return { ok: true, result: pane.state() }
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
            setClosedStack(
                pushClosed(closedStack, {
                    kind: 'pane',
                    tabId: at.id,
                    leaf,
                    place,
                }),
            )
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
            // Between two parts of the page, or past its right edge, the note goes in whole.
            const page = notePath ? editorOfNote(content, point.x, point.y) : null
            const drop = page && noteDropAt(page, point.x, point.y)
            if (drop) {
                putNote(drop.place, text.slice(2, -2), drop.side)
                return true
            }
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

    // Edit every stored entry of the reopen stack; null drops one.
    const editClosed = (edit: (e: ClosedEntry) => ClosedEntry | null) =>
        setClosedStack(
            closedStack.flatMap(e => edit(e) ?? []),
        )

    // Delete: drop every pane showing the deleted path (or a file beneath a deleted folder),
    // collapsing splits; remove a tab if its tree empties. Back/Forward and reopen forget it too,
    // the layouts of closed windows included.
    const closeDeleted = (path: string) => {
        setDeletedPaths(ps => [...ps, path])
        deleteFromStoredLayouts(vaultPath(), resolveWindowId(), path)
        for (const [leafId, h] of histories) {
            const next = pruneHistory(h, path)
            if (next) histories.set(leafId, next)
            else histories.delete(leafId)
        }
        editClosed(e => pruneClosedEntry(e, path))
        setTabs(ts => {
            const next: Tab[] = []
            for (const t of ts) {
                const root = pruneMissing(t.root, c => !showsPath(c, path))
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

    // Rename/move: rewrite the path in every tab's tree, pane history, reopen entry and closed
    // window's layout.
    const renamePath = (from: string, to: string) => {
        renameInStoredLayouts(vaultPath(), resolveWindowId(), from, to)
        for (const [leafId, h] of histories)
            histories.set(leafId, remapHistory(h, from, to))
        editClosed(e => remapClosedEntry(e, from, to))
        // The home page follows a rename; a page word (`daemon`) never reads as a folder of that name.
        const homeNow = homeContent(settings.homePage)
        const movedHome = remapContent(homeNow, from, to)
        if (movedHome !== homeNow) {
            setSettings('homePage', movedHome)
            // Saved at once: moving a folder also writes `.settings`, and the reload that follows would
            // put the old path back before the store's own debounced save.
            api.setSetting(['homePage'], movedHome).catch(e =>
                pushFailureToast(`Could not save the new tab page: ${(e as Error).message}`, e),
            )
        }
        // together, or a merge whose pdf is in a background tab reads in between as one of a closed pdf
        batch(() => {
            moveMergeMatches(path => remapContent(path, from, to))
            moveFileThemes(from, to)
            setTabs(ts => ts.map(t => ({ ...t, root: remapTree(t.root, from, to) })))
        })
    }

    const statusFeed = createStatusBarFeed({
        fetch: () => api.statusBar(),
        version: serverVersion,
        config: () => JSON.stringify(settings.statusBar),
    })

    const running = useRunningWork({
        openContents,
        changed: serverVersion,
        chat: id => {
            // the feedback interview shows on its own page, never as a chat tab
            const content = id === feedbackInterviewChatId() ? FEEDBACK_TAB : CHAT_PREFIX + id
            return { content, name: tabNameForContent(content) ?? contentLabel(content) }
        },
    })

    useBootSplash(bootGate, refreshGraph)

    useDoctorToast()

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

    useDaemonInboxPoll({ refreshInbox })
    useInboxArrivals({ vaultPath, openPage: openFile, settingsRead: settingsHydrated })
    const sidebarPages = useSidebarPages(vaultPath)
    const learnFromChats = useLearnFromChats()
    useMenuBar({ newChat })
    onMount(() =>
        registerFileEvents({
            openFile,
            closeDeleted,
            renamePath,
            tabs,
            updateTab,
            openTerminal,
            setSidebarVisible,
            openTemplatePicker: () => openModal('template'),
        }),
    )

    useNativeDrop()

    useFirstRunHandoff({ openTool })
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
                void mayLeave().then(async go => {
                    if (go) await (await import('@tauri-apps/api/core')).invoke('reset_first_run')
                })
            return
        }

        // Dictation (default Alt+D), and the dismiss key while it listens.
        if (handleDictationKey(e)) return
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
            reopenClosedTab()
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

        if (!activeTab()) return

        // Split right (default Mod+D) / split down (default Mod+Shift+D). New pane empty.
        const splitDown = matchesKeybinding(e, kb['split-down'])
        if (splitDown || matchesKeybinding(e, kb['split-right'])) {
            e.preventDefault()
            if (splitDown) splitPaneDown()
            else splitPaneRight()
            return
        }
        // Equalize panes (default Mod+Alt+=).
        if (matchesKeybinding(e, kb['equalize-panes'])) {
            e.preventDefault()
            equalizePanes()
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
            focusPaneDir(dir)
            return
        }
    }

    // Restore the last whole-app zoom level once per window (localStorage — a
    // machine/display preference, not a synced .settings value; see app/src/zoom.ts).
    onMount(() => {
        initZoom()
    })

    onMount(() => {
        void reportTaskMigration()
    })

    onMount(() => {
        window.addEventListener('keydown', handleGlobalKeydown)
        onCleanup(() =>
            window.removeEventListener('keydown', handleGlobalKeydown),
        )
    })

    // Tab never walks chrome: where the browser's default would move focus, send it to the
    // focused pane's home (or nowhere). Bubble phase, so an editor's own Tab binding and a
    // TabScope have already run and set defaultPrevented.
    const handleTabRoute = (e: KeyboardEvent) => {
        const active = document.activeElement
        const leafId = activeTab()?.focusId
        const leafEl = leafId
            ? document.querySelector<HTMLElement>(
                  `[data-pane-leaf="${CSS.escape(leafId)}"]`,
              )
            : null
        // The topmost open modal's scope (a dialog's panel carries role + aria-modal).
        const dialogs = document.querySelectorAll<HTMLElement>(
            '[role="dialog"][aria-modal="true"]',
        )
        const dialogScope =
            dialogs[dialogs.length - 1]?.querySelector<HTMLElement>(
                '[data-tab-scope]',
            ) ?? null
        const route = routeTab({
            plainTab: isPlainTab(e),
            inScope: !!active?.closest('[data-tab-scope]'),
            dialogOpen: !!dialogScope,
            inHome:
                !!active?.closest('[data-tab-home]') &&
                !!leafEl?.contains(active),
        })
        if (route === 'ignore') return
        e.preventDefault()
        if (route === 'stay') return
        if (route === 'scope') {
            const stops = tabStopsIn(dialogScope!)
            const first = e.shiftKey ? stops[stops.length - 1] : stops[0]
            first?.focus()
            return
        }
        const home = Array.from(
            leafEl?.querySelectorAll<HTMLElement>('[data-tab-home]') ?? [],
        ).find(el => el.getClientRects().length > 0)
        home?.focus()
    }
    onMount(() => {
        window.addEventListener('keydown', handleTabRoute)
        onCleanup(() => window.removeEventListener('keydown', handleTabRoute))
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
        return chatPaneName(content, chatName, tabs())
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
    // The sidebar names the waiting inbox pages, so the inbox button counts them only while some are
    // not on it: closed there, or no room for the list.
    const waitingListed = () =>
        sidebarVisible() &&
        sidebarSections().includes('files') &&
        sidebarPages.pages().length === dueCount()
    // The toolbar controls the `on` mods declare for one bar, drawn after the user's own buttons.
    const modToolbar = (bar: 'sidebar' | 'tab-rail') =>
        modContributions().toolbar.filter(t => t.bar === bar)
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
                                c().id === 'open-inbox' && !waitingListed() ? dueCount() : undefined
                            }
                        />
                    )}
                </Show>
            </Show>
        )
    }

    // Picks what a new tab opens; on the page already picked, puts the graph back. Nothing for the
    // graph while it is the home, or for a page that cannot be one.
    function homeMenuItem(content: string): MenuItem[] {
        const isHome = home() === content
        if (homeSetting(content) === null || (isHome && content === GRAPH_TAB)) return []
        return [
            {
                label: isHome ? 'Reset new tab page' : 'Use as new tab page',
                icon: isHome ? 'RotateCcw' : 'SquarePlus',
                onSelect: () => setHome(isHome ? GRAPH_TAB : content),
            },
        ]
    }

    // Actions on what a tab shows, a file or a page; a file's sidebar row lists the same ones (via
    // FileTree).
    function fileMenuActions(path: string): MenuItem[] {
        const exportItem: MenuItem[] = isExportable(path)
            ? [
                  {
                      label: 'Export…',
                      // the key exports what the focused pane shows
                      keybinding: path === focusedContent() ? 'export' : undefined,
                      icon: 'Download',
                      onSelect: () => openExport(path),
                  },
              ]
            : []
        return [...homeMenuItem(path), ...exportItem]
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
    // A chat reads the same name as its pane's header, so a rename (from the tab or `/rename`)
    // shows here at once.
    const statusLocation = createMemo<string>(() =>
        statusLocationText(
            focusedContent(),
            vaultPath(),
            c =>
                tabNameForContent(c) ??
                contentLabel(c, terminalContentIndex().get(c)),
        ),
    )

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
            statusBarVisible={statusBarVisible() || dictationPhase() !== null}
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
                    onOpenFile={openFile}
                    visible={sidebarVisible()}
                    side={sidebarSide()}
                    sections={sidebarSections()}
                    graphCollapsed={!anyTabOpen() || activeTabShowsGraph()}
                    graphSlotRef={el => {
                        sidebarSlot = el
                    }}
                    toolbar={
                        <>
                            <For each={settings.toolbar}>
                                {btn => <ToolbarButton btn={btn} />}
                            </For>
                            <For each={modToolbar('sidebar')}>
                                {t => <ToolbarButton btn={t} />}
                            </For>
                            <PanelToggle
                                panel="sidebar"
                                open={sidebarVisible()}
                                side={sidebarSide()}
                                onToggle={toggleSidebar}
                            />
                        </>
                    }
                    waiting={
                        <Show when={settings.daemon.enabled}>
                            <WaitingPages
                                pages={sidebarPages.pages()}
                                onClose={sidebarPages.close}
                                side={sidebarSide()}
                                folded={!sidebarVisible()}
                                onOpen={openFile}
                                onOpenInbox={openInbox}
                            />
                        </Show>
                    }
                    tree={
                        <FileTree
                            onOpen={openFile}
                            onImportAnki={importAnki}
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
          toward the editor, OVER it, on hover or while a tab is renamed (CSS :hover / :has(input:focus)), so the editor never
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
                        toggle={
                            <PanelToggle
                                panel="tab rail"
                                open={tabRailPinned()}
                                side={tabRailSide()}
                                onToggle={toggleTabRail}
                            />
                        }
                        actions={
                            /* Same settings-driven action set as the horizontal strip (tabBar: in .settings). */
                            <>
                                <For each={settings.tabBar}>
                                    {btn => <ToolbarButton btn={btn} />}
                                </For>
                                <For each={modToolbar('tab-rail')}>
                                    {t => <ToolbarButton btn={t} />}
                                </For>
                            </>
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
                    <Show when={modal() === 'save-web-page'}>
                        <SaveWebPage
                            onClose={() => closeModal('save-web-page')}
                            onSaved={path => {
                                closeModal('save-web-page')
                                openFile(path)
                            }}
                        />
                    </Show>
                    <Show when={gcalConnectOpen()}>
                        <GcalConnectModal
                            onClose={() => closeModal('gcal-connect')}
                        />
                    </Show>
                    <Show when={modal() === 'import-anki'}>
                        <AnkiImportModal
                            initialSource={ankiDrop()?.source}
                            initialFolder={ankiDrop()?.into}
                            onClose={() => closeModal('import-anki')}
                            onImported={r => openFile(r.decks[0].path)}
                        />
                    </Show>
                    <Show when={modal() === 'status-trust'}>
                        <StatusTrustDialog
                            command={pendingTrust()}
                            onConfirm={confirmTrust}
                            onCancel={() => closeModal('status-trust')}
                        />
                    </Show>
                    {/* Asked unprompted, so it waits its turn and takes no `modal` slot. The first-run
                        intro renders in place of App (index.tsx), so it is never under this. */}
                    <Show when={modal() === null && learnFromChats.asking()}>
                        <LearnFromChatsDialog
                            ai={providerLabel(resolveBackendId(settings.daemon.backend))}
                            onYes={() => learnFromChats.answer(true)}
                            onNo={() => learnFromChats.answer(false)}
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
                    <ChatAskHost sessions={liveChatSessions()} nameOf={id => contentLabel(CHAT_PREFIX + id)} />
                    <QuickAskHost
                        daemonEnabled={settings.daemon.enabled}
                        placement={settings.chat.quickAskPlacement}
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
                    onOpenInbox={openInbox}
                    segments={statusFeed.segments()}
                    dictation={dictationLine(settings.keybindings['ui-dismiss'] || 'Escape')}
                    running={running()}
                    onOpenRunning={job => openFile(job.open)}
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
