// core/src/mods/types.ts: the mod format, and the protocol between the app host, a mod's worker
// and a mod view's frame. No imports: core, cli, app and the in-process mobile backend all load it.

export const MOD_DIR = '.mods'
export const MANIFEST_FILE = 'mod.json'
/** Last fault per mod id. Dot-named, so mod discovery skips it and copying a mod folder never
 *  carries it. */
export const FAULTS_FILE = '.mods/.faults.json'
/** A mod id, and every command/page/widget id inside a mod: lowercase words joined by `-`. */
export const MOD_ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MOD_COMMAND_PREFIX = 'mod:'
export const MOD_PAGE_PREFIX = '::mod:'
export const MODS_TAB = '::mods'

/** How long a mod may go without answering before it is switched off. Ten seconds is the limit
 *  past which a person stops waiting on an action and treats it as broken (Nielsen, "Response
 *  Times: The 3 Important Limits"), so a mod is switched off at the moment a person would give up
 *  on it, and never before. Time the host spends serving the mod's own calls (a note read, a
 *  network fetch) does not count, and neither does time the host itself was paused (sleep, a
 *  hidden window). */
export const MOD_HANG_MS = 10_000
/** The host pings each loaded worker this often. Half the hang limit means a hang is caught within
 *  one ping cycle of the limit, not up to a full extra cycle late. */
export const MOD_PING_MS = MOD_HANG_MS / 2

export const MOD_PERMISSIONS = ['notes:read', 'notes:write', 'network', 'app'] as const
export type ModPermission = (typeof MOD_PERMISSIONS)[number]
/** The words the toast, the mods page and `bismuth mod list` use for each permission. */
export const PERMISSION_LABELS: Record<ModPermission, string> = {
    'notes:read': 'read notes',
    'notes:write': 'write notes',
    network: 'use the network',
    app: 'run app commands',
}
export const MOD_HOOKS = ['note-open', 'note-save'] as const
export type ModHook = (typeof MOD_HOOKS)[number]

// ---- the manifest (mod.json) ----

export type ModCommandDecl = { id: string; label: string; icon?: string }
/** A toolbar control: runs one of this mod's commands (`command` is the local id). */
export type ModToolbarDecl = {
    command: string
    bar: 'sidebar' | 'tab-rail'
    icon?: string
    tooltip?: string
}
/** A page: a pane with content id `::mod:<mod>:<id>`. `actions` are local command ids drawn as
 *  icon buttons in the page's toolbar. */
export type ModPageDecl = { id: string; title: string; icon?: string; actions?: string[] }
/** A sidebar widget: `rows` whole rows (`--row-h` each) tall, an integer >= 1. */
export type ModWidgetDecl = { id: string; title: string; rows: number }
export type ModManifest = {
    id: string
    name: string
    description: string
    version: string
    /** A `.js` file inside the mod folder, relative to it. */
    entry: string
    permissions: ModPermission[]
    adds: {
        commands?: ModCommandDecl[]
        toolbar?: ModToolbarDecl[]
        pages?: ModPageDecl[]
        widgets?: ModWidgetDecl[]
        hooks?: ModHook[]
    }
}

// ---- what core reports ----

/** `path` is a dotted path into mod.json (`adds.commands[0].id`), or `mod.json` for the file. */
export type ModProblem = { path: string; message: string }
/** `during` names what the mod was doing, in the words the UI shows: `load`, `command add`,
 *  `render of page today`, `note-save`. `at` is an ISO timestamp. */
export type ModFault = { kind: 'threw' | 'hung'; message: string; during: string; at: string }
/** invalid: the manifest has problems. crashed: a fault is recorded (enabling clears it).
 *  on: switched on, valid, no fault. off: everything else. The app loads exactly the `on` mods. */
export type ModState = 'on' | 'off' | 'crashed' | 'invalid'
export type ModListEntry = {
    id: string
    /** Vault-relative folder, `.mods/<id>`. */
    dir: string
    name: string
    description: string
    version: string
    enabled: boolean
    valid: boolean
    state: ModState
    /** It reads notes and is not as the person agreed to it, so it is run without the notes hidden from ai (modGate.ts). */
    limited?: true
    /** It is in a hidden folder and is not as the person agreed to it, so it is not run until they switch it off and on. */
    waits?: true
    /** Why it is limited, where the vault hides notes, or why it waits. */
    reason?: string
    /** What it is made of now, as one hash (modConsent.ts): the app's switch says with it which mod the person saw. */
    made?: string
    problems: ModProblem[]
    lastFault: ModFault | null
    permissions: ModPermission[]
    /** What it adds, in display words, in this order, zero counts left out:
     *  `2 commands`, `1 toolbar control`, `1 page`, `1 widget`, `note-open hook`, `note-save hook`. */
    adds: string[]
    /** Null when mod.json is missing or not JSON. */
    manifest: ModManifest | null
}

// ---- what the app draws (built from the `on` mods' manifests) ----

export type ModCommandContribution = {
    /** `mod:<mod>:<local id>` */
    id: string
    modId: string
    modName: string
    /** `<mod name>: <label>` */
    label: string
    icon: string
}
export type ModToolbarContribution = {
    modId: string
    modName: string
    /** full command id */
    command: string
    bar: 'sidebar' | 'tab-rail'
    icon: string
    tooltip: string
}
export type ModPageContribution = {
    modId: string
    modName: string
    pageId: string
    /** `::mod:<mod>:<page>` */
    contentId: string
    title: string
    icon: string
    actions: ModCommandContribution[]
}
export type ModWidgetContribution = {
    modId: string
    modName: string
    widgetId: string
    title: string
    rows: number
}
export type ModContributions = {
    commands: ModCommandContribution[]
    toolbar: ModToolbarContribution[]
    pages: ModPageContribution[]
    widgets: ModWidgetContribution[]
}
export const EMPTY_CONTRIBUTIONS: ModContributions = {
    commands: [],
    toolbar: [],
    pages: [],
    widgets: [],
}

// ---- views ----

export type ModViewContent = { html: string; css?: string }
export type ModViewTarget = { modId: string; kind: 'page' | 'widget'; viewId: string }
/** What a page or widget host needs from the running mods. */
export interface ModViewSource {
    /** Ask the mod for a view's content. Rejects when the mod is not loaded or its handler fails. */
    render(t: ModViewTarget): Promise<ModViewContent>
    /** Deliver an interaction from the frame (`data-mod-action`) to the mod. */
    action(t: ModViewTarget, action: string, data: Record<string, string>): void
    /** Run one of a mod's commands by its full id. */
    run(commandId: string): void
    /** Called when the mod asks for this view to be drawn again; returns the unsubscribe. */
    onRefresh(t: ModViewTarget, cb: () => void): () => void
}

// ---- host <-> worker ----

export type HostMethod =
    | 'notes.read'
    | 'notes.list'
    | 'notes.write'
    | 'net.fetch'
    | 'app.run'
    | 'app.open'
    | 'ui.toast'
    | 'mod.readFile'
    | 'views.refresh'
/** The permission each host method needs; null needs none. `app.open` shows a note to the person,
 *  not to the mod, so it needs none. */
export const METHOD_PERMISSION: Record<HostMethod, ModPermission | null> = {
    'notes.read': 'notes:read',
    'notes.list': 'notes:read',
    'notes.write': 'notes:write',
    'net.fetch': 'network',
    'app.run': 'app',
    'app.open': null,
    'ui.toast': null,
    'mod.readFile': null,
    'views.refresh': null,
}
export type HostToWorker =
    | { t: 'init'; manifest: ModManifest }
    | { t: 'ping'; n: number }
    | { t: 'command'; call: number; id: string }
    | { t: 'render'; call: number; kind: 'page' | 'widget'; viewId: string }
    | {
          t: 'action'
          call: number
          kind: 'page' | 'widget'
          viewId: string
          action: string
          data: Record<string, string>
      }
    | { t: 'hook'; call: number; hook: ModHook; path: string; text?: string }
    | { t: 'reply'; req: number; ok: true; value: unknown }
    | { t: 'reply'; req: number; ok: false; error: string }
export type WorkerToHost =
    | { t: 'ready' }
    | { t: 'pong'; n: number }
    | { t: 'done'; call: number; ok: true; value?: unknown }
    | { t: 'done'; call: number; ok: false; error: string }
    | { t: 'request'; req: number; method: HostMethod; args: unknown[] }
    | { t: 'fault'; message: string }

/** The global `bismuth` object a mod's entry file sees inside its worker. The agent guide documents
 *  exactly this. Every method returns a Promise; one whose permission is not declared rejects with
 *  `<method> needs the "<permission>" permission in mod.json`. */
export type ModApi = {
    command(id: string, run: () => unknown): void
    page(id: string, render: () => ModViewContent | Promise<ModViewContent>): void
    widget(id: string, render: () => ModViewContent | Promise<ModViewContent>): void
    action(
        viewId: string,
        name: string,
        run: (data: Record<string, string>) => unknown,
    ): void
    hook(hook: ModHook, run: (e: { path: string; text?: string }) => unknown): void
    notes: {
        read(path: string): Promise<string>
        /** Vault-relative `.md` paths, under `folder` when given. */
        list(folder?: string): Promise<string[]>
        write(path: string, text: string): Promise<void>
    }
    fetch(url: string, init?: Omit<ModFetchRequest, 'id' | 'url'>): Promise<ModFetchResponse>
    app: { run(commandId: string): Promise<void>; open(path: string): Promise<void> }
    toast(message: string): Promise<void>
    /** Read a text file inside this mod's own folder. */
    readFile(path: string): Promise<string>
    /** Ask the app to draw a view again (all of this mod's views when no id). */
    refresh(viewId?: string): Promise<void>
}

// ---- host <-> frame ----

/** A face as the app's stylesheet declares it: `descriptors` are its own FontFace descriptors. */
export type ModFontFace = { family: string; descriptors: Record<string, string>; data: ArrayBuffer }
export type HostToFrame =
    | { t: 'content'; html: string; css: string }
    | { t: 'theme'; vars: Record<string, string> }
    | { t: 'fonts'; faces: ModFontFace[] }
/** What a frame sends the host. On the wire each message also carries `k`, the frame's key. */
export type FrameToHost =
    | { t: 'booted' }
    | { t: 'drawn' }
    | { t: 'action'; action: string; data: Record<string, string> }
    | { t: 'open'; path: string }

// ---- network proxy ----

export type ModFetchRequest = {
    id: string
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string
}
export type ModFetchResponse = { status: number; headers: Record<string, string>; text: string }

// ---- ids ----

export function modCommandId(modId: string, localId: string): string {
    return `${MOD_COMMAND_PREFIX}${modId}:${localId}`
}
export function parseModCommandId(id: string): { modId: string; localId: string } | null {
    if (!id.startsWith(MOD_COMMAND_PREFIX)) return null
    const [modId, localId, ...rest] = id.slice(MOD_COMMAND_PREFIX.length).split(':')
    if (rest.length || !modId || !localId) return null
    return MOD_ID_RE.test(modId) && MOD_ID_RE.test(localId) ? { modId, localId } : null
}
export function modPageContentId(modId: string, pageId: string): string {
    return `${MOD_PAGE_PREFIX}${modId}:${pageId}`
}
export function parseModPageContentId(content: string): { modId: string; pageId: string } | null {
    if (!content.startsWith(MOD_PAGE_PREFIX)) return null
    const [modId, pageId, ...rest] = content.slice(MOD_PAGE_PREFIX.length).split(':')
    if (rest.length || !modId || !pageId) return null
    return MOD_ID_RE.test(modId) && MOD_ID_RE.test(pageId) ? { modId, pageId } : null
}

/** In what core says when it cannot tell whether a file of a mod is a hidden note by another name. */
export const MOD_FILE_UNTOLD = 'was not read: it cannot be told now which notes are hidden from ai'
/** In what core says when it refuses a changed file to a mod that reads every note. */
export const MOD_FILE_CHANGED = 'was changed since you switched the mod on: switch it on again in the mods page'
