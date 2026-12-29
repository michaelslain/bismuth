// app/src/icons/iconMap.ts
//
// canonical icon name -> Phosphor Regular identifier. THIS is the module a future icon-set swap
// replaces (plan §10.1's "very trivial" constraint) — build-icon-svgs.ts and registry.ts are
// written against its SHAPE (PhosphorEntry), not against Phosphor specifically, so swapping sets
// later is: write a new file with this shape, point build-icon-svgs.ts at it, rerun the script.
//
// Three kinds of entry, deliberately not silently conflated:
//   - { kind: 'slug' } — resolved against @iconify-json/ph's icons.json by build-icon-svgs.ts.
//     142 of these, each verified present (`!!data.icons[slug]`) before this file was written.
//   - { kind: 'custom' } — a hand-authored inline SVG body, for the names Phosphor genuinely
//     has no art for but the app cannot leave blank: Regex ('.*') and WholeWord ('[W]'), both
//     visible controls in the editor find panel, and PanelRight, the mirror of PanelLeft. Regex and
//     WholeWord are stroked paths (never text) at Phosphor's native
//     0-256 viewBox and 16-unit stroke so they sit at the same visual weight as their neighbours.
//   - absent from this file entirely — see KNOWN_MISSING below (empty today). A GENUINE gap only.
//
// PROVENANCE. Each slug was chosen by kebab-casing the canonical name, and where that missed,
// grepping the real @iconify-json/ph key list by hand for a semantic equivalent, verifying with
// `!!data.icons[slug]` before it went in the table. See plan §10.2 (the Phosphor migration) for
// the full per-name reasoning, including the ten names that looked like gaps and turned out to be
// mapping misses (BrainCircuit -> head-circuit, etc).
export type PhosphorEntry =
    | { kind: 'slug'; slug: string }
    | { kind: 'custom'; body: string; viewBox: string }

/** The npm package build-icon-svgs.ts resolves `{ kind: 'slug' }` entries against — an iconify-json
 *  collection, so it ships both `icons.json` (the `{icons,width,height}` iconify format) and
 *  `package.json` (for the version stamped into the generated manifest). Read by the build script
 *  as a plain string (not a static import specifier) so a future set swap is genuinely just "write
 *  a new <newSet>Map.ts with its own SOURCE_PACKAGE + entries, rerun `bun run icons:svg`" — the
 *  script itself does not name Phosphor anywhere. */
export const SOURCE_PACKAGE = '@iconify-json/ph'

export const ICON_MAP: Record<string, PhosphorEntry> = {
    AppWindow: { kind: 'slug', slug: 'app-window' },
    Archive: { kind: 'slug', slug: 'archive' },
    ArchiveX: { kind: 'slug', slug: 'file-archive' },
    ArrowDown: { kind: 'slug', slug: 'arrow-down' },
    ArrowLeft: { kind: 'slug', slug: 'arrow-left' },
    ArrowRight: { kind: 'slug', slug: 'arrow-right' },
    ArrowUp: { kind: 'slug', slug: 'arrow-up' },
    AtSign: { kind: 'slug', slug: 'at' },
    Ban: { kind: 'slug', slug: 'prohibit' },
    Blend: { kind: 'slug', slug: 'intersect-three' },
    Bold: { kind: 'slug', slug: 'text-b' },
    Book: { kind: 'slug', slug: 'book' },
    BookOpen: { kind: 'slug', slug: 'book-open' },
    Bookmark: { kind: 'slug', slug: 'bookmark-simple' },
    Bot: { kind: 'slug', slug: 'robot' },
    Box: { kind: 'slug', slug: 'cube' },
    Brain: { kind: 'slug', slug: 'brain' },
    BrainCircuit: { kind: 'slug', slug: 'head-circuit' },
    Bug: { kind: 'slug', slug: 'bug' },
    Calendar: { kind: 'slug', slug: 'calendar' },
    CalendarX: { kind: 'slug', slug: 'calendar-x' },
    CaseSensitive: { kind: 'slug', slug: 'text-aa' },
    ChartColumn: { kind: 'slug', slug: 'chart-bar' },
    ChartLine: { kind: 'slug', slug: 'chart-line' },
    ChatSlash: { kind: 'slug', slug: 'chat-slash' },
    Check: { kind: 'slug', slug: 'check' },
    ChevronDown: { kind: 'slug', slug: 'caret-down' },
    ChevronLeft: { kind: 'slug', slug: 'caret-left' },
    ChevronRight: { kind: 'slug', slug: 'caret-right' },
    ChevronUp: { kind: 'slug', slug: 'caret-up' },
    CircleCheck: { kind: 'slug', slug: 'check-circle' },
    CircleHelp: { kind: 'slug', slug: 'question' },
    CircleX: { kind: 'slug', slug: 'x-circle' },
    CirclesThree: { kind: 'slug', slug: 'circles-three' },
    Clipboard: { kind: 'slug', slug: 'clipboard' },
    ClipboardList: { kind: 'slug', slug: 'clipboard-text' },
    Code: { kind: 'slug', slug: 'code' },
    Columns2: { kind: 'slug', slug: 'square-split-horizontal' },
    Columns3: { kind: 'slug', slug: 'columns' },
    Combine: { kind: 'slug', slug: 'intersect' },
    Copy: { kind: 'slug', slug: 'copy' },
    Crosshair: { kind: 'slug', slug: 'crosshair' },
    Crown: { kind: 'slug', slug: 'crown' },
    Database: { kind: 'slug', slug: 'database' },
    Download: { kind: 'slug', slug: 'download-simple' },
    Eraser: { kind: 'slug', slug: 'eraser' },
    ExternalLink: { kind: 'slug', slug: 'arrow-square-out' },
    Eye: { kind: 'slug', slug: 'eye' },
    EyeSlash: { kind: 'slug', slug: 'eye-slash' },
    File: { kind: 'slug', slug: 'file' },
    FilePlus: { kind: 'slug', slug: 'file-plus' },
    FileText: { kind: 'slug', slug: 'file-text' },
    Flame: { kind: 'slug', slug: 'flame' },
    Folder: { kind: 'slug', slug: 'folder' },
    FolderInput: { kind: 'slug', slug: 'arrow-square-in' },
    FolderOpen: { kind: 'slug', slug: 'folder-open' },
    FolderPlus: { kind: 'slug', slug: 'folder-plus' },
    Gauge: { kind: 'slug', slug: 'gauge' },
    Globe: { kind: 'slug', slug: 'globe' },
    Grid3x3: { kind: 'slug', slug: 'grid-nine' },
    Hash: { kind: 'slug', slug: 'hash' },
    Heading1: { kind: 'slug', slug: 'text-h-one' },
    Heading2: { kind: 'slug', slug: 'text-h-two' },
    Heading3: { kind: 'slug', slug: 'text-h-three' },
    Heart: { kind: 'slug', slug: 'heart' },
    Highlighter: { kind: 'slug', slug: 'highlighter' },
    Image: { kind: 'slug', slug: 'image' },
    ImagePlus: { kind: 'slug', slug: 'image-square' },
    Inbox: { kind: 'slug', slug: 'tray' },
    Info: { kind: 'slug', slug: 'info' },
    Italic: { kind: 'slug', slug: 'text-italic' },
    KeyRound: { kind: 'slug', slug: 'key' },
    Landmark: { kind: 'slug', slug: 'bank' },
    Layers: { kind: 'slug', slug: 'stack' },
    LayoutGrid: { kind: 'slug', slug: 'squares-four' },
    LayoutList: { kind: 'slug', slug: 'rows' },
    Lightbulb: { kind: 'slug', slug: 'lightbulb' },
    Link: { kind: 'slug', slug: 'link' },
    List: { kind: 'slug', slug: 'list' },
    ListChecks: { kind: 'slug', slug: 'list-checks' },
    ListOrdered: { kind: 'slug', slug: 'list-numbers' },
    Loader: { kind: 'slug', slug: 'spinner' },
    Lock: { kind: 'slug', slug: 'lock' },
    Map: { kind: 'slug', slug: 'map-trifold' },
    Megaphone: { kind: 'slug', slug: 'megaphone' },
    Mic: { kind: 'slug', slug: 'microphone' },
    Menu: { kind: 'slug', slug: 'list' },
    MessageSquare: { kind: 'slug', slug: 'chat-circle' },
    MessagesSquare: { kind: 'slug', slug: 'chats' },
    Minus: { kind: 'slug', slug: 'minus' },
    Moon: { kind: 'slug', slug: 'moon' },
    Network: { kind: 'slug', slug: 'network' },
    Notebook: { kind: 'slug', slug: 'notebook' },
    Palette: { kind: 'slug', slug: 'palette' },
    PanelBottom: { kind: 'slug', slug: 'square-half-bottom' },
    PanelLeft: { kind: 'slug', slug: 'sidebar-simple' },
    // Phosphor has only the left-hand `sidebar-simple`; this is its path with the column on the right.
    PanelRight: {
        kind: 'custom',
        viewBox: '0 0 256 256',
        body: '<path fill="currentColor" d="M216 40H40a16 16 0 0 0-16 16v144a16 16 0 0 0 16 16h176a16 16 0 0 0 16-16V56a16 16 0 0 0-16-16M40 56h120v144H40Zm176 144h-40V56h40z"/>',
    },
    Pen: { kind: 'slug', slug: 'pen' },
    Pencil: { kind: 'slug', slug: 'pencil-simple' },
    PenTool: { kind: 'slug', slug: 'pen-nib' },
    Pin: { kind: 'slug', slug: 'push-pin' },
    PinOff: { kind: 'slug', slug: 'push-pin-slash' },
    Play: { kind: 'slug', slug: 'play' },
    Plus: { kind: 'slug', slug: 'plus' },
    Power: { kind: 'slug', slug: 'power' },
    PowerOff: { kind: 'slug', slug: 'plugs' },
    Redo2: { kind: 'slug', slug: 'arrow-clockwise' },
    RefreshCw: { kind: 'slug', slug: 'arrows-clockwise' },
    Repeat: { kind: 'slug', slug: 'repeat' },
    Replace: { kind: 'slug', slug: 'arrows-left-right' },
    Reply: { kind: 'slug', slug: 'arrow-bend-up-left' },
    RotateCcw: { kind: 'slug', slug: 'arrow-counter-clockwise' },
    Scissors: { kind: 'slug', slug: 'scissors' },
    Search: { kind: 'slug', slug: 'magnifying-glass' },
    Send: { kind: 'slug', slug: 'paper-plane-tilt' },
    SeparatorHorizontal: { kind: 'slug', slug: 'square-split-vertical' },
    Server: { kind: 'slug', slug: 'hard-drives' },
    Settings: { kind: 'slug', slug: 'gear' },
    Settings2: { kind: 'slug', slug: 'sliders' },
    Share: { kind: 'slug', slug: 'share' },
    Share2: { kind: 'slug', slug: 'share-network' },
    Shuffle: { kind: 'slug', slug: 'shuffle' },
    Sigma: { kind: 'slug', slug: 'sigma' },
    Smile: { kind: 'slug', slug: 'smiley' },
    Sparkles: { kind: 'slug', slug: 'sparkle' },
    Square: { kind: 'slug', slug: 'square' },
    SquareCheck: { kind: 'slug', slug: 'check-square' },
    SquareKanban: { kind: 'slug', slug: 'kanban' },
    SquarePlus: { kind: 'slug', slug: 'plus-square' },
    SquareSlash: { kind: 'slug', slug: 'square-half' },
    SquareTerminal: { kind: 'slug', slug: 'terminal-window' },
    SquareX: { kind: 'slug', slug: 'x-square' },
    Star: { kind: 'slug', slug: 'star' },
    Table: { kind: 'slug', slug: 'table' },
    Tag: { kind: 'slug', slug: 'tag' },
    TextQuote: { kind: 'slug', slug: 'quotes' },
    Trash2: { kind: 'slug', slug: 'trash' },
    TriangleAlert: { kind: 'slug', slug: 'warning' },
    Undo2: { kind: 'slug', slug: 'arrow-counter-clockwise' },
    Ungroup: { kind: 'slug', slug: 'selection-slash' },
    Users: { kind: 'slug', slug: 'users' },
    Vote: { kind: 'slug', slug: 'check-square-offset' },
    Wrench: { kind: 'slug', slug: 'wrench' },
    X: { kind: 'slug', slug: 'x' },
    Zap: { kind: 'slug', slug: 'lightning' },
    ZoomIn: { kind: 'slug', slug: 'magnifying-glass-plus' },
    ZoomOut: { kind: 'slug', slug: 'magnifying-glass-minus' },
    // Both are STROKED PATHS on the 256 grid at Phosphor Regular's own 16-unit stroke with round
    // caps and joins — never <text>. They used to be a retyped mono stack, which a font can render
    // smaller, lighter and differently from every neighbour (and not at all where it is missing).
    // Regex = a period at the baseline beside a three-armed asterisk; WholeWord = a W between
    // square brackets (a word, bounded).
    Regex: {
        kind: 'custom',
        viewBox: '0 0 256 256',
        body:
            '<g fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M156 33v168M83 75l146 84M229 75L83 159"/></g>' +
            '<circle cx="40" cy="213" r="18" fill="currentColor"/>',
    },
    WholeWord: {
        kind: 'custom',
        viewBox: '0 0 256 256',
        body:
            '<g fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round">' +
            '<path d="M64 32H28v192h36M192 32h36v192h-36M92 84l18 88 18-56 18 56 18-88"/></g>',
    },
}

/** Canonical names with no art at all. EMPTY, and meant to stay that way: the five names that used
 *  to live here (ArchiveX, Blend, FolderInput, Map, Vote) were first recorded as genuine Phosphor
 *  gaps, which they were not — Phosphor has map-trifold, intersect-three, arrow-square-in,
 *  check-square-offset and file-archive, and each now maps to its nearest one above. They had been
 *  rendering the dashed "?" FALLBACK_ART on real surfaces (the map view, "Archive completed tasks
 *  (all notes)"). Kept as an exported list so build-icon-svgs.ts still has somewhere to declare a
 *  deliberate gap should a future set swap ever genuinely need one. */
export const KNOWN_MISSING: string[] = []

/** Where build-icon-svgs.ts reads the set's own NAMES, search TAGS and categories for the full,
 *  pickable icon library (assets/icons/icon-library.json) — Phosphor's own metadata package. Art
 *  still comes from SOURCE_PACKAGE; this one only says which icons exist and what they're about
 *  (`books` is tagged "library", `house` "home"), so the picker's search finds an icon by meaning,
 *  not only by its exact name. A plain string for the same reason SOURCE_PACKAGE is one. */
export const LIBRARY_METADATA_PACKAGE = '@phosphor-icons/core'
