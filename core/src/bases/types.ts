// ---- The base config (parsed .base YAML) ----
export type { Recurrence, RecurrenceType } from './recurrence'
import type { LinkFixHandle } from '../linkFix/types'
import type { TaskTwin } from '../taskParse'
import type { PartOptions } from './partOptions'

export type FilterNode =
    | string
    | { and: FilterNode[] }
    | { or: FilterNode[] }
    | { not: FilterNode[] }

// All view kinds a view can render. Calendar + flashcards are the unified additions.
// Chart types: bar, line, stat (stat tile), heatmap.
// Single source of truth: ViewType is DERIVED from these values (not maintained as a
// separate hand-written union), so the type and the runtime list can never drift apart.
// VIEW_TYPES itself stays a plain mutable ViewType[] (not the `as const` readonly tuple)
// so every existing `VIEW_TYPES as string[]` cast elsewhere in the codebase keeps compiling.
const VIEW_TYPE_VALUES = [
    'table',
    'cards',
    'list',
    'bullets',
    'tree',
    'kanban',
    'map',
    'calendar',
    'flashcards',
    'book',
    'bar',
    'line',
    'stat',
    'heatmap',
] as const
export type ViewType = (typeof VIEW_TYPE_VALUES)[number]

/** Exhaustive list of valid view type strings. Single source of truth. */
export const VIEW_TYPES: ViewType[] = [...VIEW_TYPE_VALUES]

export function isValidType(t: unknown): t is ViewType {
    return typeof t === 'string' && (VIEW_TYPES as string[]).includes(t)
}

// Where a view's rows come from. Default is { kind: "base" } for a type:base file.
export type SourceSpec =
    | { kind: 'base'; ref?: string } // ref = "[[Other Base]]"; resolves that base's OWN source (composition)
    | { kind: 'notes'; where?: string; from?: string } // vault notes filtered by a Bases expression; from = "[[Base]]" scopes to that base's notes
    | { kind: 'files'; where?: string; from?: string } // every vault file (notes, images, PDFs, any other file) filtered by a Bases expression; from scopes like notes
    | { kind: 'tasks'; where?: string; from?: string } // vault checkbox tasks; from = "[[Base]]" scopes tasks to that base's notes (not the whole vault)
    | { kind: 'links'; where?: string; from?: string } // broken links and lonely notes, one row per problem (linkFix/); from scopes like notes

export interface ViewConfig {
    type: ViewType
    limit?: number
    order?: string[] // property ids to display, e.g. "file.name", "note.age", "formula.ppu"
    sort?: SortSpec[] // sort keys, applied in order
    groupBy?: { property: string; direction?: 'ASC' | 'DESC' }
    summaries?: Record<string, string> // propertyId -> summary name (e.g. "Average")
    cardContent?: 'properties' | 'body' | 'tasks' // cards view: what to render inside each card ("tasks" = body filtered to checklist lines)
    // Cards view: render an image cover from this property instead of the generated
    // text cover. The value may be a full URL (http/https/data/blob) or a vault image
    // path/filename (served via the asset endpoint). When unset, the text cover is used.
    image?: string // property id holding the cover URL/path, e.g. "cover"
    imageFit?: 'cover' | 'contain' // object-fit for the cover image (default "cover")
    imageAspectRatio?: number // cover width÷height (CSS aspect-ratio); default 0.667 (2:3 portrait)
    // Explicit group order for a grouped view: groups appear in this declared order,
    // with any data-only keys appended (ordered by value). Kanban additionally shows
    // every listed key as a column even when empty (so a column doesn't vanish when its
    // last card is dragged out); other view types only show declared groups that have
    // rows. Without this, groups are ordered by the group value (type-aware), not the
    // declared list.
    groupOrder?: string[]
    // Kanban: per-column (group-key) color override, keyed by the group value. A CSS color
    // string (e.g. "#e5484d" or "var(--blue)"). Columns without an entry fall back to a
    // known-status palette, then a distinct auto-assigned palette color. Set by the column
    // header's color picker; persisted via the top-level `groupColors` frontmatter key.
    groupColors?: Record<string, string>
    // Kanban (#105): when true, card meta rows show ONLY the value, no label caption above
    // it. Default false (labels shown) so existing boards are unchanged.
    hideLabels?: boolean
    // DEPRECATED (#103): kanban no longer has a dedicated description slot — `description` is
    // just a normal (typically `type: markdown`) declared property, rendered/edited via the
    // same generic meta-property path as any other. Still parsed (parse.ts) for backward
    // compatibility with old base files, but it is now a no-op — nothing reads it.
    descriptionField?: string
    // Table: per-column pixel widths, keyed by property id (set by drag-resizing headers).
    columnWidths?: Record<string, number>
    // Map view: which property ids carry geo coords. Defaults to bare "lat" / "lng"
    // (matched to frontmatter). Use "note.x" or "formula.y" for custom property
    // namespaces. zoom + center seed the initial framing.
    lat?: string
    lng?: string
    zoom?: number
    center?: { lat: number; lng: number }
    // Calendar view: which columns carry the date/time/recurrence/category fields.
    dateField?: string // default "date"
    startTimeField?: string // default "startTime"
    endTimeField?: string // default "endTime"
    recurrenceField?: string // default "recurrence"
    categoryField?: string // default "category"
    // Calendar view: which register to draw. "events" (default) keeps the event chips and
    // the base file's own event table; "tasks" draws checkbox chips from the resolved rows.
    // Mirrors the cards view's cardContent.
    // SUPERSEDED by `mode: tasks` (below), which asks the same question of every view kind,
    // not only calendar. Still parsed for back-compat with base files already on disk — call
    // `viewMode()` rather than reading this field directly.
    calendarContent?: 'events' | 'tasks'
    // What the rows ARE, independent of the view KIND and of where they come from.
    // "normal" (the default) means the rows can be anything; "tasks" means every row is a
    // task, and the view renders task affordances — a status box, the status menu, field
    // chips, overdue styling.
    //
    // Supersedes `calendarContent: events | tasks`, which was the same question asked of one
    // view kind. It does NOT supersede `cardContent` — that says what renders INSIDE a card
    // whose row is a note, which is a different axis and still applies in either mode.
    mode?: 'normal' | 'tasks'
    // Calendar view, tasks register only: the note a new task is appended to. Without it
    // there is no create action, because a grid cell says which DAY, not which FILE.
    taskFile?: string
    // Calendar view, tasks register only, OWN-ROWS bases (no `source:`) only: the category a
    // grid-created task gets. A scanned base's created tasks derive their category from the
    // source note instead (see app/src/calendar/taskCategory.ts), so this only matters when
    // the base owns its rows and has no source note to fall back on.
    defaultCategory?: string
    // Calendar view: PER-CALENDAR Google Calendar sync (replaces the old GLOBAL
    // googleCalendar.{basePath,calendarId,enabled} settings). Each calendar base declares
    // which Google calendar it syncs with + whether sync is on, so a vault can hold several
    // calendars each two-way-synced with a DIFFERENT Google calendar. Persisted as flat
    // top-level frontmatter keys folded into this default view (like `dateField`).
    googleCalendarId?: string // which Google calendar to sync with (default "primary")
    googleCalendarSync?: boolean // whether two-way sync is enabled for THIS calendar base
    // Flashcards view: which columns carry the card fields + scheduling state.
    frontField?: string // default "front"
    backField?: string // default "back"
    dueField?: string // default "due"
    easeField?: string // default "ease"
    intervalField?: string // default "interval"
    // When true, every card is reviewed in BOTH directions (front→back AND back→front),
    // each direction carrying its own independent schedule. The reverse schedule
    // lives in companion columns: `<dueField>Back` / `<easeField>Back` / `<intervalField>Back`
    // (defaults dueBack / easeBack / intervalBack). Replaces the old `:::` reversed card.
    bidirectional?: boolean
    // Book view: the property holding each row's page file (a wikilink, embed or vault path).
    page?: string // default "page"
    // Book view: two pages side by side, or one page at a time.
    bookLayout?: 'spread' | 'single' // default "spread"
    // Book view: what it shows: the pages, their transcriptions, or each page beside its text.
    // `scroll` is the pages scrolled, read as `pages` with `bookFlow: scroll`.
    bookMode?: 'scroll' | 'pages' | 'text' | 'side' // default "pages"
    // Book view: one long column, or a page at a time.
    bookFlow?: 'scroll' | 'flip' // default "flip" for pages and text, "scroll" for scroll and side
    // Book view: pages drawn dark, as the PDF viewer's dark mode draws them. Default appearance.pdfDarkMode.
    bookDark?: boolean
    // Chart views (bar, line, stat): axis + aggregation config.
    x?: string // property id for the x-axis / category
    y?: string // property id for the y-axis value
    aggregate?: 'sum' | 'avg' | 'count' | 'min' | 'max'
    bin?: 'day' | 'week' | 'month'
    // Stat view: declared metrics, each a metric expression (e.g. "sum(priority)") with its
    // own label. Absent/empty falls back to one synthesized metric (see metrics.ts's
    // defaultMetric) derived from the view's own x/y/aggregate.
    stats?: StatMetric[]
    // How the view is shown on a page; read by partOptions.ts.
    title?: string // shown in place of the base's name
    toolbar?: boolean // false draws a query block without its toolbar
    frame?: boolean // true draws a query block in a titled frame
    // Bar view: what each row's value is measured against, a number or a property id. With it the
    // chart draws one gauge per row.
    max?: number | string
    warn?: number // percent of max past which a gauge turns to the warning color
    stop?: number // percent of max past which a gauge turns to the danger color
    gauge?: 'line' | 'stacked' | 'number' // default "line"
    // Tree view: the property naming each row's parent row, and how the tree is drawn.
    parent?: string // default "parent"
    tree?: 'lines' | 'dots' | 'boxes' // default "lines"
    dot?: string // property whose truth fills the row's dot
}

/** One declared stat-view metric: `value` is the metric expression text
 *  (e.g. "sum(priority)", "count(status == \"done\")"); `label` defaults to `value`. */
export interface StatMetric {
    label: string
    value: string
}

/** A view's mode, with the legacy `calendarContent` spelling folded in. Every consumer calls
 *  this rather than reading `view.mode`, so a base file written before `mode:` existed keeps
 *  working and the back-compat rule lives in exactly one place. An explicit `mode:` wins. */
export function viewMode(view: ViewConfig): 'normal' | 'tasks' {
    if (view.mode) return view.mode
    if (view.calendarContent === 'tasks') return 'tasks'
    return 'normal'
}

export interface SortSpec {
    property: string
    direction?: 'ASC' | 'DESC'
}

/**
 * LEGACY informational type vocabulary (the flat string a `type:` used to carry before
 * #99). Still ACCEPTED as input for backward compat — `parseBasePropertyType`
 * (properties.ts) maps each onto a canonical `BasePropertyType.kind`:
 *   text→text, number→number, checkbox→boolean, date→date, time→datetime, list→list, link→link.
 * Not stored anymore; kept exported so the docs/autocomplete vocabulary has one home.
 */
export type PropertyType =
    'text' | 'number' | 'checkbox' | 'date' | 'time' | 'list' | 'link'

/**
 * The canonical, FUNCTIONAL type a declared base property carries (#99). A discriminated
 * `kind` plus optional carriers for the kinds that need extra config. This is the single
 * source of truth a property declares its type with — it replaces the informational-only
 * string on `BasePropertyDef.type`. Behaviors for the newer kinds (markdown/select/…) are
 * added by later cards; #99 only establishes + parses + exposes the model.
 */
export type BasePropertyKind =
    | 'text' // plain single-line text
    | 'markdown' // rich text / markdown body
    | 'number' // numeric (see `number` format + `unit`)
    | 'boolean' // checkbox
    | 'select' // single choice from `options`
    | 'multiselect' // any subset of `options`
    | 'date' // calendar date (YYYY-MM-DD)
    | 'datetime' // date + time (ISO-8601)
    | 'list' // free list of values
    | 'link' // wikilink to another note
    | 'formula' // computed from `expr`

export const BASE_PROPERTY_KINDS: readonly BasePropertyKind[] = [
    'text',
    'markdown',
    'number',
    'boolean',
    'select',
    'multiselect',
    'date',
    'datetime',
    'list',
    'link',
    'formula',
]

/** How a `number`-kind property is presented. `unit` supplies the label for "unit"
 *  (e.g. "kg") or the currency code for "currency" (e.g. "USD"). */
export type NumberFormat = 'plain' | 'unit' | 'currency' | 'percent'
export const NUMBER_FORMATS: readonly NumberFormat[] = [
    'plain',
    'unit',
    'currency',
    'percent',
]

/** Canonical parsed type of a declared base property. Only the carriers relevant to the
 *  `kind` are ever populated (select/multiselect→`options`, number→`number`+`unit`,
 *  formula→`expr`). */
export interface BasePropertyType {
    kind: BasePropertyKind
    options?: string[] // select / multiselect choices
    number?: NumberFormat // number formatting mode
    unit?: string // unit label / currency code for number
    expr?: string // formula expression
}

/** One entry of a base's `properties:` config. In the MAP form only the metadata fields
 *  (displayName/hidden) mattered historically; the LIST form (per-base declared properties)
 *  additionally carries an optional canonical `type` and a `default` seeded onto new
 *  cards/rows. `type` is undefined when the property declares no type. */
export interface BasePropertyDef {
    displayName?: string
    hidden?: boolean
    type?: BasePropertyType
    default?: unknown
}

export interface BaseConfig {
    filters?: FilterNode
    formulas?: Record<string, string> // name -> expression string
    // Per-property metadata/definitions, keyed by property name. `hidden: true` omits the
    // property from auto-derived columns (table/cards/list/kanban default columns). A view's
    // explicit `order: [...]` still wins — that's the per-view opt-in.
    properties?: Record<string, BasePropertyDef>
    // Set ONLY when `properties:` was written in LIST form: the declared property names in
    // declaration order. Its presence means the base declares its OWN property set — views
    // derive their default columns from this list instead of unioning row frontmatter, and
    // new cards seed each declared `default`. Absent (map form / no properties) keeps the
    // classic behavior: note-reading bases keep reflecting the notes' own frontmatter.
    declaredProperties?: string[]
    // A base has exactly ONE view. Another view of the same rows is another base file whose
    // `source: base` + `ref: [[This Base]]` queries this one.
    view: ViewConfig
    source?: SourceSpec // where the rows come from; absent = the base's own inline rows
    schema?: Record<string, string> // column -> type ("text"|"date"|"time"|"number"|"checkbox"|"list"|"link")
    // Declared calendar categories, straight off frontmatter `categories: [{name, color}]` —
    // the same list the events register already writes (core/src/calendar.ts's Category /
    // categoriesOf). Lets a task's source-derived category resolve a declared colour without
    // building a BaseBackend/EventStore. Absent when the frontmatter carries no array.
    categories?: { name: string; color: string }[]
}

// ---- The data model (one Row per note) ----
export interface FileMeta {
    name: string // basename WITHOUT extension, e.g. "housing"
    basename: string // alias of name (Obsidian parity)
    path: string // vault-relative path, e.g. "reading/housing.md"
    folder: string // folder path, "" for root
    ext: string // "md", "base", ...
    size: number // bytes
    ctime: number // epoch ms
    mtime: number // epoch ms
    tags: string[] // without leading '#'
    links: string[] // wikilink targets (no .md, no #heading, no |alias)
    /** `![[...]]` embed targets, written the way `links` are. Set on vault note rows. */
    embeds?: string[]
    /** Names of the vault notes that link to or embed this file, sorted by path. Set on vault
     *  note rows; built over the whole vault, so a base filtered to a few rows still counts
     *  every note. */
    backlinks?: string[]
}

/** Shared base for synthetic FileMeta rows (base-file rows, not distinct notes). */
export const EMPTY_FILE: Omit<FileMeta, 'name' | 'path' | 'basename'> = {
    folder: '',
    ext: 'md',
    size: 0,
    ctime: 0,
    mtime: 0,
    tags: [],
    links: [],
}

/**
 * Build a synthetic FileMeta for a base-file row (not a distinct note).
 * name/basename are empty so they aren't auto-shown as a meaningless repeated column;
 * path is kept for write-back purposes.
 */
export function syntheticBaseFile(path: string): FileMeta {
    return { ...EMPTY_FILE, name: '', basename: '', path }
}

/** Build a placeholder FileMeta with a real name/basename (unlike EMPTY_FILE/syntheticBaseFile,
 *  which blank those out). Used as a fallback `Row["file"]` when no parsed row exists yet. */
export function placeholderFile(name: string, path: string): FileMeta {
    return { ...EMPTY_FILE, name, basename: name, path }
}

export interface Row {
    file: FileMeta
    note: Record<string, unknown> // frontmatter
    formula: Record<string, unknown> // filled in by the query engine
    // 0-based position of this row in its base file's OWN row table. Present only for a row
    // parsed out of an inline base body — a note row or a task-line row has no position in a
    // base file and leaves it undefined. It is deliberately NOT under `note.*`: everything in
    // `note` is a user-visible column, and this is a write-back handle, not data. `rowUpdate`
    // and `rowDelete` address a row by exactly this number.
    index?: number
    // The `note.*` keys a normalizer FILLED IN rather than read off the stored row —
    // `normalizeStoredTaskRow` is the only producer today. A write-back strips exactly
    // these, which is what keeps two promises at once: a computed value never gets baked
    // into the user's file as a stale column, and a user column that merely happens to
    // share a computed name is never deleted.
    //
    // The list, not a snapshot of the original note, on purpose. It states the RULE ("a
    // write strips what normalization added") rather than a state, and it fails in the safe
    // direction: a row that reaches a write with no `derived` strips nothing, which can at
    // worst persist a computed value. Restoring from a snapshot would instead DISCARD any
    // key the row gained after normalization.
    //
    // Like `index`, a write-back handle rather than data, so it lives on the Row and never
    // under `note` where it would become a user-visible column.
    derived?: readonly string[]
    // Present only on a task line that reads exactly like another one of its note: which of them it is.
    // A write-back handle like `index`.
    twin?: TaskTwin
    // Present only on a row of the `links` source: the row is a problem found in `file`, not the
    // note itself, so nothing may write its columns back. Accept and refuse address it by this.
    linkFix?: LinkFixHandle
}

// ---- Engine output ----
export interface ResultGroup {
    key: string
    rows: Row[]
}
export interface ViewResult {
    view: ViewConfig
    columns: string[] // resolved display order of property ids
    groups: ResultGroup[] // single group with key "" when not grouped
    summaries: Record<string, string> // propertyId -> formatted summary value
}

export interface EvalContext {
    file: FileMeta
    note: Record<string, unknown>
    formula: Record<string, unknown>
    this?: Record<string, unknown> // properties of the embedding/host note (optional)
    scope?: Scope // lambda parameter scope chain
    /** Finds a file among the rows a view runs over, for `asFile()`. */
    files?: FileLookup
}

/** A row's file and frontmatter, found by a link target (`Note`, `folder/Note`, `[[Note]]`). */
export type FileLookup = (
    target: string,
) => { file: FileMeta; note: Record<string, unknown> } | undefined

export interface Scope {
    bindings: Record<string, unknown>
    parent?: Scope
}

// ---- Unified source/view additions ----

// Parsed result of a `type: base` markdown file: its config + its own inline rows
// (rows is empty for a notes/tasks-source base that has no markdown table).
export interface ParsedBase {
    config: BaseConfig
    rows: Row[]
}

// A flat ```query block parsed from a note body. `source` is undefined when the block
// references neither a base (`of:`) nor a task query (`tasks:`) — the host then
// renders an empty state instead of dumping the whole vault. `as` is the render mode
// (set in the block via `view:`, or the legacy `as:`).
export interface QueryBlock {
    source?: SourceSpec
    as: ViewType
    // True when the block names a valid `view:` (or legacy `as:`) itself. `as` always holds a
    // value (a default when none is written), so this is what tells a written layout from a
    // default one: only a written layout overrides the referenced base's own layout.
    layoutGiven?: true
    where?: string
    sort?: SortSpec[]
    group?: string
    limit?: number
    // The part options the block writes (partOptions.ts); absent when it writes none.
    part?: PartOptions
    /** A calendar drawn as a slice of this many days from today, sized to its content. */
    days?: number
    /** A slice's areas: event categories, or a task's folder or note. Empty shows everything. */
    only?: string[]
    /** How a slice draws its days. Absent is `list`. */
    look?: SliceLook
    /** A slice's calendars after the first (`of: [[A]], [[B]]`), as written. */
    with?: string[]
}

/** A slice's looks: a list under each day, a column for each day, or the hours of each day. */
export const SLICE_LOOKS = ['list', 'columns', 'hours'] as const
export type SliceLook = (typeof SLICE_LOOKS)[number]
