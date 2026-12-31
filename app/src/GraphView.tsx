// app/src/GraphView.tsx
import {
    For,
    onCleanup,
    on,
    onMount,
    createEffect,
    createMemo,
    createSignal,
    Show,
} from 'solid-js'
import type { GraphData } from '../../core/src/graph'
import type {
    GraphConfig,
    GraphRenderer,
    HoverNode,
} from './graph/graphRenderer'
import { AsciiGraphRenderer } from './graph/AsciiGraphRenderer'
import { GraphAtmosphere, type BloomSink } from './graph/GraphAtmosphere'
import GraphLayerToggles from './graph/GraphLayerToggles'
import GraphStatusLine from './graph/GraphStatusLine'
import GraphPath from './graph/GraphPath'
import { zoomFigure } from './graph/mapCamera'
import GroupMap, { type MapControls, type MapPlace } from './graph/GroupMap'
import GroupList from './graph/GroupList'
import { groupColors, LOOSE_COLOR } from './graph/groupColors'
import { createGraphScope } from './graph/graphScope'
import { boxesFor, type NoteGroup } from './graph/groupNest'
import fpsColor from './graph/fpsColor'
import {
    graphClusters,
    graphDetail,
    graphViewMode,
    miniClusters,
    setGraphClusters,
    setMiniClusters,
    setGraphDetail,
    setGraphViewMode,
} from './graph/graphLayers'
import { computeLayout } from '../../core/src/layout'
import { localLayoutInput } from './graph/localLayoutInput'
import { settings, DEFAULT_ACCENT_PALETTE } from './settings'
import { paletteToInts, hexToInt as hexToIntT } from './themeColors'
import { resolveAppearance } from './themes'
import { createThemeKey } from './graph/themeKey'
import { customThemeOverrides } from './customThemes'
import { GraphSearch, type SearchItem } from './GraphSearch'
import SegmentedToggle from './ui/SegmentedToggle'
import StepSlider from './ui/StepSlider'
import IconButton from './ui/IconButton'
import IconBar from './ui/IconBar'
import TextButton from './ui/TextButton'
import ViewBar, { Crumb } from './ui/ViewBar'
import IconTextButton from './ui/IconTextButton'
import Text from './ui/Text'
import Badge from './ui/Badge'
import Popover from './ui/Popover'
import { plural } from './plural'
import type { GraphMode } from './commands'
import styles from './GraphView.module.css'

/** Lerp two 0xRRGGBB colors per-channel (t=0 → a, t=1 → b). */
function mixHex(a: number, b: number, t: number): number {
    const ch = (shift: number) => {
        const av = (a >> shift) & 0xff
        const bv = (b >> shift) & 0xff
        return Math.round(av + (bv - av) * t) & 0xff
    }
    return (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

/** Text shown in the bottom hover readout — note id is its vault-relative path (minus ".md"). */
function hoverLabel(node: HoverNode): string {
    return node.kind === 'note' ? `${node.id}.md` : node.label
}


// Mode-switcher text for the FULL-PANE graph: text-only, lowercase, no glyph prefix. The sidebar
// mini-graph shows icons instead (MODE_ICON below).
/** Refine ticks for the client-side LOCAL layout. A neighbourhood is tens of nodes, not thousands, so
 *  this settles in a few ms on the main thread — the backend budget (400) exists for 2000+ nodes and
 *  would be wasted here. */
/** A length token on `:root` (a `px` value in global.css or a theme override) as a number, 0 when
 *  unresolved. */
function rootTokenPx(name: string): number {
    if (typeof getComputedStyle !== 'function') return 0
    const v = parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue(name),
    )
    return Number.isFinite(v) ? v : 0
}

const LOCAL_REFINE_TICKS = 120

const MODE_SHORT: Record<GraphMode, string> = {
    '2nd': '2nd',
    '3rd': '3rd',
    both: 'both',
}
/**
 * The same switcher as ICONS, for the sidebar mini-graph only.
 *
 * This REVERSES an earlier decision, deliberately and at the user's request: the mode switcher was
 * specified as text-only ("2ND/3RD/BOTH/DAEMON, no glyph prefixes, ever" — see the container
 * query in GraphView.module.css). That still holds for the FULL-PANE graph, where there is room for words and the
 * words are unambiguous. In the sidebar the same text segments wrap onto two rows and eat the
 * little field's height, which is the problem icons solve. Text stays the rule where it fits.
 *
 * Each icon names the mode's SUBJECT rather than an abstract symbol: the vault of notes, the memory
 * brain, the two combined.
 */
const MODE_ICON: Record<GraphMode, string> = {
    '2nd': 'Notebook', // the vault: markdown notes
    '3rd': 'Brain', // the daemon's memory graph
    both: 'Combine', // both brains + their cross-edges
}
/** The share of the field a group takes once the camera has gone to it, the rest left for its names. */
const GROUP_FILL = 0.9

export function GraphView(props: {
    graph: GraphData
    /** The graph's positions are a rough first placement while the backend settles its layout
     *  (`GraphData.layoutPending` on the owner's graph). */
    layoutPending?: boolean
    onOpen: (id: string) => void
    mode: GraphMode
    setMode: (m: GraphMode) => void
    /** The LOCAL lens (mini graph only): the open note's neighbourhood over the current mode. The
     *  graph data is already narrowed by the owner (selectDisplayGraph); this drives the toggle and
     *  the local re-layout. */
    local?: boolean
    setLocal?: (on: boolean) => void
    active: string | null
    // When true, fill the available height (main pane) instead of a 1:1 square (sidebar).
    fill?: boolean
    // True when this is the cramped sidebar mini-graph. Suppresses the ☰ tools menu
    // (there's no room for the panel it opens); the full-pane graph keeps its Find tools.
    mini?: boolean
    // Only the field: no toolbar, no status line, no controls. For a graph inside a note, whose
    // block holds the choices. It may use the local lens at any size.
    bare?: boolean
    // When false, pause the renderer's rAF loop (it idles instead of rendering). Used to
    // stop the hidden sidebar mini-graph from burning frames when the main pane shows the
    // graph. Defaults to visible. Tab/window backgrounding also pauses it (visibilitychange).
    visible?: boolean
    // Cmd+O switcher: the graph node ids (note paths WITHOUT ".md") for EVERY current search
    // result, or null/empty. All are highlighted in the backdrop graph so the search and the
    // graph read as one surface — the graph lights up the set of matching notes, not just one.
    // Undefined/null = not driven (the FIND panel owns matches).
    searchMatchIds?: readonly string[] | null
    // The full (un-mode-filtered) vault+memory graph, used ONLY as a `community`/`communityPath`
    // lookup for LOCAL mode's own layout settle (see localLaidOut below) — never rendered. `props.graph`
    // in local mode is `displayGraph.ts`'s `localSubgraph()` result, which deliberately STRIPS those
    // fields before the renderer ever sees them (a dozen notes coloured by the whole vault's community
    // structure "said nothing" — see localSubgraph's doc comment) — but the underlying ids are still
    // useful to the LAYOUT physics even when there's nothing sensible to draw from them: a neighbour
    // that shares the focused note's community should settle closer than a bridge into an unrelated
    // one. Optional so a caller that doesn't have it degrades to the pre-Task-5 community-less local
    // layout instead of erroring.
    communitySource?: GraphData
}) {
    let host!: HTMLDivElement
    // The canvas reads the theme's variables off :root: push again once a new theme is on them.
    const themeKey = createThemeKey()
    // The ASCII field draws its labels ON the character grid (they're cells like everything else), so
    // there is no DOM label overlay.
    const renderer: GraphRenderer = new AsciiGraphRenderer()
    // The bloom's paint target, decoupled from `renderer`'s identity entirely — see
    // GraphAtmosphere.tsx's file-level comment for why a `renderer` prop on <GraphAtmosphere> is a bug
    // magnet (Solid compiles a bare-identifier prop to a static value, so it captures whatever
    // instance existed at JSX-evaluation time). The indirection outlives the renderer swap it was
    // written for: VaultIntro's IntroGraph uses the same shape for its two cross-faded instances, and
    // it keeps <GraphAtmosphere> independent of when, or how often, `renderer` is (re)assigned.
    const bloomSink: BloomSink = {}
    let mounted = false
    let lastGraph: GraphData | null = null
    const [hovered, setHovered] = createSignal<HoverNode | null>(null)
    const hoverText = () => {
        if (boxed()) return mapHover()
        const node = hovered()
        return node ? hoverLabel(node) : null
    }
    const noteLabel = (id: string) => {
        const n = scope.nest().byId.get(id)
        return n ? hoverLabel({ id: n.id, label: n.label, kind: n.kind }) : null
    }
    const [fps, setFps] = createSignal<number | null>(null)
    // Zoom is RESOLUTION, not scale: 100% fits the whole graph on the grid (graph-size relative),
    // 0% is a fixed absolute resolution with every note individually distinguishable, independent of
    // graph size (bismuth-design/ascii .../guidelines/ascii-zoom.card.html; asciiGrid.ts DEEPEST_WORLD_PER_CELL).
    // Moves in 10% steps (wheel notches / +- keys). Starts at 100 so the HUD never flashes "0%" (which
    // would misleadingly read as "already at max detail") before the renderer's first real emitZoom.
    const [zoomPct, setZoomPct] = createSignal(100)

    // Graph search panel, opened by the FIND / ☰ buttons. Only shown when the graph is a full
    // pane (props.fill) — the sidebar mini-graph is too small to be worth it. Cluster names now
    // live IN the field (zoomed-out labels), not a floating legend card; there's no reset-view
    // button here either.
    const [menuOpen, setMenuOpen] = createSignal(false)
    const closeMenu = () => {
        setMenuOpen(false)
        chosen = null
        showMatches([])
        renderer.clearHighlight()
    }

    // Opening a found note moves this same graph into the sidebar, which has no button to close find.
    createEffect(() => {
        if (props.mini && menuOpen()) closeMenu()
    })

    // LOCAL is a LENS, not a brain view: it narrows whichever mode is showing to the open note's
    // neighbourhood, so it is its own on/off flag beside `mode` and the selected brain stays selected.
    const localOn = () => !!props.local
    const small = () => !!props.mini || !!props.bare
    /** The sidebar's graph has a toggle of its own. With the slider at none there are no groups to show. */
    const clustersOn = () => (props.mini ? miniClusters() : graphClusters() && (small() || graphDetail() !== 'none'))
    // The full pane in 2D with [clusters] on is boxes; the other pictures draw every note, or the
    // field's own masses, at the slider's level.
    const nested = () => !small() && !localOn() && clustersOn() && graphViewMode() === '2d'
    const [room, setRoom] = createSignal(boxesFor(Infinity, 1))
    const scope = createGraphScope(
        () => props.graph,
        () => (nested() ? 'boxes' : small() ? 'small' : 'whole'),
        room,
    )
    /** The full pane shows the map of boxes. A graph with no groups to box is drawn as its notes. */
    const boxed = createMemo(() => nested() && scope.grouped())
    let mapControls: MapControls | undefined
    const [mapZoom, setMapZoom] = createSignal(100)
    /** What the pointer is over on the map. */
    const [mapHover, setMapHover] = createSignal<string | null>(null)
    /** A row of the group list under the pointer. */
    const [picked, setPicked] = createSignal<NoteGroup | null>(null)
    /** The row last clicked where there are no boxes: its notes stay lit. */
    let chosen: NoteGroup | null = null
    const [matches, setMatches] = createSignal<ReadonlySet<string>>(new Set())
    /** Lights these notes up in the field, or the boxes that hold them. */
    const showMatches = (ids: readonly string[]) => {
        const set = new Set(ids)
        setMatches(set)
        renderer.setSearchMatches(set)
    }
    let findPanel: HTMLElement | undefined
    /** Px of the field the open find list lies over, 0 where that is most of it: a small pane has no room beside it. */
    const covered = () => {
        const field = host.getBoundingClientRect()
        const share = findPanel?.isConnected ? (field.right - findPanel.getBoundingClientRect().left) / field.width : 0
        return share > 0 && share < 0.5 ? share * host.clientWidth : 0
    }
    const lit = createMemo(() => (picked() ? new Set(picked()!.nodes.map(n => n.id)) : matches()))
    const searchItems = createMemo<SearchItem[]>(() => {
        if (!menuOpen()) return []
        const names = new Map((scope.view().groups ?? []).flatMap(g => g.nodes.map(n => [n.id, g.name] as const)))
        for (const g of scope.listed()) {
            const box = scope.boxOf(g)
            for (const n of g.nodes) names.set(n.id, box && box.key !== g.key ? `${box.name} / ${g.name}` : g.name)
        }
        return props.graph.nodes.map(n => ({ id: n.id, label: n.label, sub: names.get(n.id) ?? n.folder }))
    })
    const colors = createMemo(() => {
        themeKey()
        // A smaller group wears the colour of the box it is in.
        return groupColors(scope.outermost())
    })
    /** A smaller group wears the colour of the box it is in. */
    const listColors = createMemo(() => {
        const inside = scope.outermostKey()
        return new Map(scope.listed().map(g => [g.key, colors().get(inside ?? scope.boxOf(g)?.key ?? g.key) ?? LOOSE_COLOR]))
    })
    const toggleLocal = () => props.setLocal?.(!localOn())
    // LOCAL only exists in the little graph. If the graph is promoted to a full pane while the lens is
    // on, turn it off — the full pane has no control anywhere to turn it off.
    createEffect(() => {
        if (!props.mini && !props.bare && localOn()) props.setLocal?.(false)
    })

    // The 3rd-brain (memory) graph mode only exists while the daemon is enabled (the per-vault
    // master switch). When it's off, the 3rd brain carries no nodes — fall back to "2nd" so the
    // toggle never points at a hidden mode.
    createEffect(() => {
        if (
            !settings.daemon.enabled &&
            (props.mode === '3rd' || props.mode === 'both')
        ) {
            props.setMode('2nd')
        }
    })

    // Open a node as a tab — shared by canvas clicks and search-result commits. Only vault
    // notes map to a real file; tags, the "you" hub, and memory nodes (their `mem:`
    // ids aren't vault paths) can't be opened, so they just get framed by the caller.
    const openNode = (id: string) => {
        const node = lastGraph?.nodes.find(n => n.id === id)
        if (node?.kind !== 'note') return
        props.onOpen(id)
    }

    // mountRenderer is defined further below (after rendererGraph/buildConfig, which it calls) but
    // referenced here — safe, since this callback only runs once Solid actually mounts the component
    // (after the whole function body below has already executed and initialized those consts).
    onMount(() => {
        mountRenderer()
        mounted = true
    })

    // LOCAL mode lays its own graph out, client-side. The positions on the nodes came from a layout of
    // the WHOLE vault — at neighbourhood scale they are meaningless (a dozen notes scattered across a
    // ±2000-unit world), so the subgraph gets its own settle. Same approach EmbeddedGraph.tsx already
    // uses for a ```graph block: the pure `computeLayout`, no backend round-trip and no cache, because a
    // neighbourhood is small enough to settle in a few ms. 3D first, then 2D seeded from it, exactly as
    // the backend pipeline does, so the 2D/3D morph stays aligned.
    //
    // `community`/`communityPath` are looked up from `props.communitySource` (the full, un-stripped
    // graph — see the prop doc) rather than read off `g.nodes` directly: `g` in local mode is already
    // `localSubgraph()`'s stripped result, by design (see its comment), so the fields aren't there to
    // read even though the underlying data exists. This makes `computeLayout`'s community-aware gravity
    // apply (a neighbour sharing the focused note's community settles closer than a cross-community
    // bridge) WITHOUT changing what gets rendered: the returned nodes below never carry these fields, so
    // the renderer stays exactly as flat/uncoloured in local mode as it already was (showLodMasses is
    // separately gated off the lens regardless). See localLayoutInput.ts / its test.
    const localLaidOut = createMemo<GraphData>(() => {
        const g = props.graph
        if (!localOn() || g.nodes.length === 0) return g
        const input = localLayoutInput(g, props.communitySource)
        const pos3 = computeLayout(input, { refineTicks: LOCAL_REFINE_TICKS })
        const pos2 = computeLayout(input, {
            dimensions: 2,
            refineTicks: LOCAL_REFINE_TICKS,
            initialPositions: pos3,
        })
        return {
            nodes: g.nodes.map(n => ({
                ...n,
                position: pos3[n.id] ?? n.position,
                position2d: pos2[n.id]
                    ? ([pos2[n.id][0], pos2[n.id][1]] as [number, number])
                    : n.position2d,
            })),
            edges: g.edges,
        }
    })

    const rendererGraph = (): GraphData =>
        localOn() ? localLaidOut() : scope.field()

    /** Shared by the graph-render effect below and mountRenderer. */
    const renderGraphNow = (g: GraphData) =>
        renderer.render(g, props.layoutPending === true && !localOn())

    createEffect(() => {
        lastGraph = props.graph
        // Behind the map the field keeps what it last drew: nothing of it is on screen.
        if (boxed()) return
        const g = rendererGraph()
        if (mounted) renderGraphNow(g)
    })
    // Moving into the sidebar's small graph is a new picture: it starts fitted to the pane.
    createEffect(on(small, () => renderer.resetView(), { defer: true }))
    createEffect(on(boxed, () => (setPicked(null), setMapHover(null))))
    /** Where the map was left, to come back to after a note is opened from it. */
    let mapPlace: MapPlace | undefined

    // Derive the live GraphConfig from settings + appearance tokens. Colors derive from the
    // centralized `appearance` theme tokens: nodes/clusters from the Oxide accentPalette
    // (by stable hash, inside the renderer), edges = Steel (neutral) at low alpha, the
    // canvas background = Ink (background). No separate graph palette/colors anymore.
    // Extracted into its own function (rather than inlined in the effect below) so mountRenderer can
    // push a full config the moment it mounts, without duplicating the settings -> GraphConfig mapping.
    const buildConfig = (): GraphConfig => {
        themeKey()
        const gs = settings.graph
        const ap = resolveAppearance(settings.appearance)
        // A token edit / theme override changes the CSS vars the canvas reads: track both.
        // reading the record's values subscribes to every token key (a bare read of the
        // object only tracks the reference)
        void Object.values(settings.appearance.tokens ?? {})
        void customThemeOverrides()
        const palette = ap.accentPalette?.length
            ? ap.accentPalette
            : DEFAULT_ACCENT_PALETTE
        const cfg: GraphConfig = {
            // The status line is an overlay across the full pane's floor, `--h-control` tall
            // (GraphStatusLine.module.css): keep the fit's nodes and labels clear of it.
            fitFloorPx: props.mini || props.bare ? 0 : rootTokenPx('--h-control'),
            spin: gs.spin,
            spinSpeed: gs.spinSpeed,
            palette: paletteToInts(palette),
            viewMode: graphViewMode(),
            showGraphLabels: gs.showGraphLabels,
            graphLabelHubCount: gs.graphLabelHubCount,
            // The faint ASCII noise texture under the field — off by default (settingsSchema.ts).
            backgroundNoise: gs.backgroundNoise,
            // LEVEL OF DETAIL — the ASCII field's aggregate CLUSTER MASSES (lod.ts). Zoomed out, each
            // community of the active hierarchy level draws as ONE compact ASCII mass sized by member
            // count, joined by AGGREGATE edges that each summarize every real link between two
            // communities' member sets; stepping the zoom ladder in replaces a parent mass with its
            // children, and only the deepest stops rasterize individual notes and their real edges.
            //
            // This was built, unit-tested (lod.ts / lod.test.ts / AsciiGraphRenderer.test.ts's LEVEL OF
            // DETAIL block) and then left unreachable — GraphView never set the flag, so the shipped field
            // drew every node at every zoom and the hierarchy read only through colour + labels. That is
            // the version the user found unreadable; the masses are what made it legible.
            // ...but NEVER under the local lens. A local neighbourhood carries no community hierarchy by design
            // (localSubgraph strips it), and the LOD path suppresses the individual-note raster at coarse
            // zoom on the assumption that aggregate MASSES are covering the field. With no communities there
            // are no masses, so both passes stay off and the field renders completely empty. Local mode wants
            // the real notes at every zoom, which is exactly the non-LOD path.
            // The [clusters] toggle (graph/graphLayers.ts) turns the masses off for every-note-at-every-zoom,
            // the same non-LOD path local mode takes. The full pane's 2D draws its groups as boxes
            // instead, so its field is always the notes themselves with the groups named over them.
            showLodMasses: clustersOn() && !localOn() && !nested(),
            ownHues: scope.alone(),
            groupNames: !small() && !scope.alone() && !localOn() && graphViewMode() === '2d',
            // On light themes the neutral grey, alpha-blended over the pale canvas, reads as harsh dark
            // lines. Lift the edge color toward the background and drop its opacity so links stay faint.
            edgeColor: ap.isLight
                ? mixHex(
                      hexToIntT(ap.neutral, 0xaeb4c2),
                      hexToIntT(ap.background, 0xffffff),
                      0.45,
                  )
                : hexToIntT(ap.neutral, 0xaeb4c2),
            edgeOpacity: ap.isLight ? 0.2 : 0.32,
            backgroundColor: hexToIntT(ap.background, 0x14151b),
            // Hub-label pill: dark text on a translucent-white halo for light themes (so labels
            // don't render as dark boxes on the pale canvas); the dark-theme default otherwise.
            labelTextColor: ap.isLight
                ? ap.foreground
                : 'rgba(232,232,238,0.95)',
            labelBgColor: ap.isLight
                ? 'rgba(255,255,255,0.82)'
                : 'rgba(14,14,17,0.6)',
            selfColor: hexToIntT(ap.foreground, 0xffffff),
        }
        return cfg
    }

    createEffect(() => {
        renderer.setConfig(buildConfig())
    })

    // Mount the renderer + send it everything it needs to reflect the live state: config, the
    // current graph, the active file, and any live search-match set. This function IS "what onMount
    // does".
    const mountRenderer = () => {
        renderer.mount(host, openNode, node => setHovered(node))
        renderer.setFpsCallback(setFps)
        renderer.setZoomCallback?.((_, scale) => setZoomPct(zoomFigure(scale)))
        // Forward through the stable sink, not straight to a signal/effect — see bloomSink's own
        // comment and GraphAtmosphere.tsx's file-level one. Also stash the field on the sink itself
        // so a remounted GraphAtmosphere (gradient toggled back on at rest) can replay it immediately
        // instead of waiting for the next dirty frame.
        renderer.setBloomCallback?.(field => {
            bloomSink.last = field
            bloomSink.current?.(field)
        })
        renderer.setConfig(buildConfig())
        if (lastGraph) renderGraphNow(rendererGraph())
        renderer.setActiveFile(
            props.active ? props.active.replace(/\.md$/, '') : null,
        )
        if (switcherHadMatch && props.searchMatchIds?.length)
            showMatches(props.searchMatchIds)
        renderer.setVisible(fieldVisible())
    }

    // The one graph instance moves between a full pane and the cramped backdrop/sidebar slot, but it
    // draws on the SAME cell in both (the app's unified --row-h rhythm, global.css's `graph/asciiGraph.css` section --cell-h) —
    // there is no denser cell for the mini slot any more. It just fits fewer glyphs; that's expected.

    createEffect(() => {
        const a = props.active
        // Node ids in vault.ts:32 are the file path WITHOUT the .md extension.
        renderer.setActiveFile(a ? a.replace(/\.md$/, '') : null)
    })

    // Cmd+O switcher highlight: reflect the WHOLE current result set as search matches in the
    // graph (every matching note lights up, not just the active row). Only ever clears a match
    // WE set (switcherHadMatch) so it never fights the FIND panel, which uses the same
    // setSearchMatches for its own preview.
    let switcherHadMatch = false
    createEffect(() => {
        const ids = props.searchMatchIds
        if (ids == null || ids.length === 0) {
            if (switcherHadMatch) {
                showMatches([])
                switcherHadMatch = false
            }
            return
        }
        showMatches(ids)
        switcherHadMatch = true
    })

    // Pause/resume the renderer's rAF loop. The mini-graph is paused whenever the prop
    // says it's hidden (main pane already shows the graph) OR the tab/window is backgrounded
    // (document.visibilityState === "hidden"). When the document is visible again we restore
    // based on the prop. `docHidden` is a signal so the prop effect and the listener compose.
    const [docHidden, setDocHidden] = createSignal(
        typeof document !== 'undefined' &&
            document.visibilityState === 'hidden',
    )
    const fieldVisible = () => props.visible !== false && !docHidden() && !boxed()
    createEffect(() => {
        renderer.setVisible(fieldVisible())
    })

    /** Goes to a note: to where it is, lit there, and opened. */
    const goToNote = (id: string) => {
        showMatches([id])
        if (boxed()) mapControls?.flyToNote(id)
        else renderer.focusNode(id)
        openNode(id)
    }
    const onVisibilityChange = () =>
        setDocHidden(document.visibilityState === 'hidden')
    onMount(() =>
        document.addEventListener('visibilitychange', onVisibilityChange),
    )
    onCleanup(() =>
        document.removeEventListener('visibilitychange', onVisibilityChange),
    )

    onCleanup(() => renderer.destroy())

    const setViewMode = (m: '2d' | '3d') => setGraphViewMode(m)
    // The 3rd-brain graph mode only exists while the daemon is on (see the effect above that
    // falls back to "2nd" when it's off), so with it off there is only ONE brain-mode option — "2nd".
    // A single-option switcher is a permanently-selected, does-nothing control, so it's hidden
    // entirely rather than rendered disabled (see the outer <Show> around it below).
    const modeOptions = (): GraphMode[] =>
        (settings.daemon.enabled
            ? ['2nd', '3rd', 'both']
            : ['2nd']) as GraphMode[]
    const MODE_LABEL: Record<GraphMode, string> = {
        '2nd': '2nd brain',
        '3rd': '3rd brain',
        both: 'both brains',
    }
    /**
     * Plain-language expansion for the switcher's tooltip.
     *
     * The segment labels (2nd / 3rd / both) and the stats footer keep the product's own
     * three-brain vocabulary — it is the documented model, it is what `.settings` and the docs call
     * these, and the text-only switcher was an explicit design decision (see MODE_SHORT's note).
     * But the tooltip used to repeat the same words back ("2nd brain"), so a user who did not
     * already know the model learned nothing from hovering: the one affordance that could explain
     * the jargon was spending itself restating it. These say what each mode actually SHOWS.
     */
    const MODE_HINT: Record<GraphMode, string> = {
        '2nd': '2nd brain — your vault: notes, tags and the links between them',
        '3rd': "3rd brain — what the daemon remembers, and what it's about",
        both: 'Both brains — vault and memory together, with the links across',
    }
    const modeLabel = () =>
        (MODE_LABEL[props.mode] ?? props.mode) +
        (localOn() ? ", the open note's neighbourhood" : '')
    // What is on screen: the whole graph, or the group gone into.
    const nodeCount = () => scope.field().nodes.length
    const edgeCount = () => scope.field().edges.length

    return (
        <div
            class={styles['graph-root']}
            style={{ height: props.fill ? '100%' : undefined }}
        >
            <Show when={!props.bare}>
                <ViewBar
                    class={styles['graph-viewbar']}
                    titleYields={!props.mini && scope.view().steps.length > 0}
                    parts={{
                        lead: styles['graph-vb-lead'],
                        trail: styles['graph-vb-trail'],
                    }}
                    identity={
                        <Text
                            as="span"
                            inherit
                            class={`${styles['graph-vb-title']} ${styles['graph-vb-wide']}`}
                        >
                            <Crumb icon="Share2">Knowledge Graph</Crumb>
                        </Text>
                    }
                    locus={
                        scope.view().steps.length ? (
                            <GraphPath names={scope.names()} onGo={depth => mapControls?.flyTo(scope.view().steps.slice(0, depth))} />
                        ) : undefined
                    }
                    facet={
                        <>
                            {/* Mini graph: the 2D/3D pair collapses to ONE button, labelled with the mode you
                would switch TO — a two-segment toggle does not fit a 266px sidebar beside the mode
                icons and [clusters] [local]. It answers "which projection of the same thing?", so it
                is a FACET, leading, ahead of the brain-mode icons. The full-pane graph keeps the real
                SegmentedToggle in `actions` below, unchanged. */}
                            <Show when={props.mini}>
                                <TextButton
                                    title={
                                        graphViewMode() === '2d'
                                            ? 'Switch to 3D orbit'
                                            : 'Switch to 2D birdseye'
                                    }
                                    onClick={() =>
                                        setViewMode(
                                            graphViewMode() === '2d' ? '3d' : '2d',
                                        )
                                    }
                                >
                                    {graphViewMode() === '2d' ? '3d' : '2d'}
                                </TextButton>
                            </Show>
                            {/* The mini-graph switcher renders through the same <IconBar> primitive as every
                other icon toolbar in the app (sidebar row, tab-rail actions) — same box, glyph size and
                gap, sized by one setting. No `band` here: this bar sits inside the ViewBar's `facet`
                slot, which already supplies the band. It is deliberately NOT a <SegmentedToggle> here:
                an icon rendered as a segmented control would read as one mystery chip rather than
                plain icon buttons — the one control in the sidebar that didn't look like the sidebar. The
                full-pane graph keeps the real segmented control, where the labels are words. */}
                            {/* Hidden outright (not just disabled) when there's only one brain-mode option to pick
                from — the daemon-off default — since a permanently-selected single-option control
                does nothing. See modeOptions() above. */}
                            <Show when={modeOptions().length > 1}>
                                <Show
                                    when={props.mini}
                                    fallback={
                                        <SegmentedToggle
                                            class={styles['graph-mode-switcher']}
                                            value={props.mode}
                                            onChange={props.setMode}
                                            size="sm"
                                            // "local" is deliberately NOT here — it is not a sibling of the brain views. It is a lens
                                            // on whatever note is open, so it gets its own on/off toggle in the mini-graph's header (config slot).
                                            options={modeOptions().map(id => ({
                                                id,
                                                title: MODE_HINT[id],
                                                label: MODE_SHORT[id],
                                            }))}
                                        />
                                    }
                                >
                                    <IconBar
                                        label="Graph mode"
                                        class={styles['graph-mini-modes']}
                                    >
                                        <For each={modeOptions()}>
                                            {id => (
                                                <IconButton
                                                    icon={MODE_ICON[id]}
                                                    // The mini-graph switcher is ICON-ONLY, so this label IS
                                                    // the entire accessible name and the entire tooltip — the
                                                    // explanatory form matters more here than on the text
                                                    // switcher, not less.
                                                    label={MODE_HINT[id]}
                                                    variant={
                                                        props.mode === id
                                                            ? 'selected'
                                                            : 'unselected'
                                                    }
                                                    onClick={() =>
                                                        props.setMode(id)
                                                    }
                                                />
                                            )}
                                        </For>
                                    </IconBar>
                                </Show>
                            </Show>
                        </>
                    }
                    actions={
                        props.mini ? undefined : (
                        /* One span, not one slot per control: `.graph-vb-right`'s own gap and the
                           `.graph-vb-wide` hide-when-narrow rule both hang off this element, and both
                           are GraphView.module.css's to own. */
                        <Text
                            as="span"
                            inherit
                            class={`${styles['graph-vb-wide']} ${styles['graph-vb-right']}`}
                        >
                            <GraphLayerToggles
                                clusters={clustersOn()}
                                onClusters={on => {
                                    // From no groups at all there is nothing to turn on but the graph's own pick.
                                    if (on && graphDetail() === 'none') setGraphDetail(null)
                                    setGraphClusters(on)
                                }}
                            />
                            <SegmentedToggle
                                value={graphViewMode()}
                                onChange={setViewMode}
                                size="sm"
                                options={[
                                    { id: '2d', title: '2d', label: '2d' },
                                    { id: '3d', title: '3d', label: '3d' },
                                ]}
                            />
                            <Show when={props.fill}>
                                <IconTextButton
                                    icon="Search"
                                    variant={menuOpen() ? 'selected' : 'unselected'}
                                    onClick={() =>
                                        menuOpen() ? closeMenu() : setMenuOpen(true)
                                    }
                                >
                                    find
                                </IconTextButton>
                            </Show>
                        </Text>
                        )
                    }
                    config={
                        /* Mini graph only: the two lenses on what the field shows. They answer "which
                           settings govern this view?" — a config, trailing. Both are ICONS, so the 266px bar
                           holds no words but the one 3d switch (DESIGN.md, "A view bar stays short"): three
                           bubbles for named groups, a crosshair for narrowing to the open note. The
                           accessible names are "clusters" and "local"; the tooltip carries the explanation.
                           LOCAL stays apart from the brain-mode icons because it is a different kind of
                           choice: those pick WHICH graph, this narrows the current one to the open note.
                           Both sit in an <IconBar>, like the mode switcher, so they take its button box,
                           glyph size and gap. */
                        props.mini ? (
                            <IconBar label="Graph lenses">
                                <IconButton
                                    icon="CirclesThree"
                                    label="clusters"
                                    variant={miniClusters() ? 'selected' : 'unselected'}
                                    title={
                                        miniClusters()
                                            ? 'Notes drawn as clusters. Click to show every note'
                                            : 'Every note. Click to draw them as clusters'
                                    }
                                    onClick={() => setMiniClusters(!miniClusters())}
                                />
                                <IconButton
                                    icon="Crosshair"
                                    label="local"
                                    variant={localOn() ? 'selected' : 'unselected'}
                                    title={
                                        localOn()
                                            ? "Showing the open note's neighbourhood — click to show the whole graph"
                                            : 'Show only the open note and what it connects to'
                                    }
                                    onClick={toggleLocal}
                                />
                            </IconBar>
                        ) : scope.stops().length > 1 ? (
                            <Text as="span" inherit data-bar-drop="3" data-bar-menu-label="groups">
                                <StepSlider
                                    label="How many groups"
                                    ends={['groups', `${scope.count()}`]}
                                    stops={scope.stops()}
                                    value={scope.stop()}
                                    onChange={scope.setStop}
                                />
                                <TextButton
                                    variant={scope.auto() ? 'selected' : 'unselected'}
                                    aria-pressed={scope.auto()}
                                    title={scope.auto() ? 'The graph picks how many groups' : 'Let the graph pick how many groups'}
                                    onClick={() => scope.setStop(null)}
                                >
                                    auto
                                </TextButton>
                            </Text>
                        ) : undefined
                    }
                />
            </Show>
            <div
                class={styles['graph-area']}
                style={{
                    ...(props.fill
                        ? { flex: 1, 'min-height': 0 }
                        : { 'aspect-ratio': '1' }),
                }}
            >
                <div class={styles['graph-field']}>
                    <div class={styles['graph-canvas-host']} classList={{ [styles.covered!]: boxed() }} ref={host} />
                    <Show when={boxed()}>
                        <GroupMap
                            nest={scope.nest()}
                            edges={props.graph.edges}
                            top={scope.top()}
                            shown={scope.shown()}
                            colors={colors()}
                            glyph={scope.glyph}
                            lit={lit()}
                            floor={rootTokenPx('--h-control')}
                            onNote={openNode}
                            start={mapPlace}
                            onLeave={place => (mapPlace = place)}
                            onPlace={scope.setSteps}
                            onRoom={setRoom}
                            onZoom={setMapZoom}
                            onHover={what =>
                                setMapHover(
                                    !what
                                        ? null
                                        : 'note' in what
                                          ? noteLabel(what.note)
                                          : `${what.group.group!.name}, ${plural(what.group.group!.nodes.length, 'note')}`,
                                )
                            }
                            controls={c => (mapControls = c)}
                        />
                    </Show>
                </div>
                {/* Atmosphere (phosphor bloom emitted by the node field + depth vignette). Mounts while
            the `graph.gradient` setting is on — off by default, so the field's ground is flat unless
            the vault opts in (.settings, not a ViewBar button).
            No `renderer` prop, on purpose — see GraphAtmosphere.tsx's file-level comment and
            bloomSink above. No DOM label overlay: the renderer draws its labels on its own
            canvas. Unmounting clears `bloomSink.current` (GraphAtmosphere's own onCleanup) so the
            renderer's bloom callback becomes a no-op, and remounting re-registers it. A remount at
            REST (no dirty frame since) still paints immediately: `bloomSink.last` holds the most
            recent field mountRenderer's callback stashed, and GraphAtmosphere replays it on mount
            instead of waiting for the next emitBloom(). */}
                <Show when={settings.graph.gradient && !boxed()}>
                    <GraphAtmosphere sink={bloomSink} mode={props.mode} />
                </Show>
                {/* No floating cluster-legend card — cluster names are drawn IN the field itself
            (zoomed-out labels; see AsciiGraphRenderer's layoutClusterNames), crossfading to file
            names as the camera zooms in. */}
                {/* Find panel: search only. Clusters live in the floating legend card; there's no
            reset-view button here (Escape / toggling Find closes it). */}
                <Show when={props.fill && menuOpen()}>
                    <Popover ref={el => (findPanel = el)} class={styles['graph-find-panel']}>
                        <GraphSearch
                            embedded
                            items={searchItems()}
                            onPreview={id => showMatches([id])}
                            onFly={goToNote}
                            onClose={closeMenu}
                        >
                            <GroupList
                                groups={scope.listed()}
                                colors={listColors()}
                                selected={picked()?.key ?? null}
                                onSelect={group => {
                                    setPicked(group)
                                    if (!boxed()) showMatches((group ?? chosen)?.nodes.map(n => n.id) ?? [])
                                }}
                                onPick={group => {
                                    setPicked(null)
                                    const ids = group.nodes.map(n => n.id)
                                    // A box says which group it is; with no box of its own its notes stay lit.
                                    chosen = boxed() ? null : group
                                    if (boxed()) return showMatches(mapControls?.flyToGroup(group, covered()) ? [] : ids)
                                    showMatches(ids)
                                    renderer.frameSubset(ids, GROUP_FILL, covered())
                                }}
                            />
                        </GraphSearch>
                    </Popover>
                </Show>
                {/* Bottom HUD row. Mini graph: its controls live in the ViewBar now, so the bar only
            exists to carry the fps badge (and is not rendered at all when that is off — no empty
            bar). The full pane keeps its 2D/3D + search cluster here (hidden at >=521px, where the
            ViewBar's own copies show). */}
                <Show
                    when={
                        !props.bare &&
                        (!props.mini ||
                            (settings.graph.showFps && fps() !== null))
                    }
                >
                    <div class={styles['graph-bottom-bar']}>
                        <Show when={!props.mini}>
                            <div class={styles['graph-bottom-narrow']}>
                                <SegmentedToggle
                                    class={styles['graph-bottom-toggle']}
                                    value={graphViewMode()}
                                    onChange={setViewMode}
                                    size="sm"
                                    options={[
                                        { id: '2d', label: '2d' },
                                        { id: '3d', label: '3d' },
                                    ]}
                                />
                                <Show when={props.fill}>
                                    <IconButton
                                        icon="Search"
                                        label="Search graph"
                                        variant={
                                            menuOpen() ? 'selected' : 'unselected'
                                        }
                                        onClick={() =>
                                            menuOpen()
                                                ? closeMenu()
                                                : setMenuOpen(true)
                                        }
                                    />
                                </Show>
                            </div>
                        </Show>
                        <Show when={settings.graph.showFps && fps() !== null}>
                            <Badge
                                class={styles['graph-bottom-fps']}
                                style={{ color: fpsColor(fps()!) }}
                            >
                                {fps()} fps
                            </Badge>
                        </Show>
                    </div>
                </Show>
                {/* The floor's status line — the full pane only; under 521px (and always in the
                sidebar mini-graph) `.graph-status` hides it and the bottom bar's own fps badge
                takes over. */}
                <Show when={!props.mini && !props.bare}>
                    <GraphStatusLine
                        class={styles['graph-status']}
                        hover={hoverText()}
                        nodes={nodeCount()}
                        edges={edgeCount()}
                        mode={modeLabel()}
                        zoom={boxed() ? mapZoom() : zoomPct()}
                        fps={settings.graph.showFps ? fps() : null}
                        settling={props.layoutPending}
                    />
                </Show>
            </div>
        </div>
    )
}
