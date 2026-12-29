// app/src/FileTree.tsx
import {
    createEffect,
    createMemo,
    createResource,
    createSignal,
    For,
    Show,
    on,
    onCleanup,
} from 'solid-js'
import { api, cacheScope } from './api'
import { readCache, writeCache, scopedKey, TREE_CACHE_KEY } from './viewCache'
import { lastChange } from './serverVersion'
import { refreshVaultTree } from './treeStore'
import { ContextMenu, type MenuItem } from './ui/ContextMenu'
import { plural } from './plural'
import { pushToast, pushFailureToast, dismissToast } from './ui/ToastHost'
import {
    deleteUndo,
    isFolder,
    linksSaid,
    moveMessage,
    moveUndo,
    newUndoId,
    renameMessage,
    undoTarget,
    type TreeUndo,
} from './treeUndo'
import { keepUndos, keptUndos } from './treeUndoKept'
import { MAIN_WINDOW_ID, resolveWindowId } from './windowId'
import { RENAMED, type Renamed } from './renameUndo'
import { moveTargets } from './moveTargets'
import { mountModal } from './ui/mountModal'
import { PaletteModal } from './palette/PaletteModal'
import { fileThemeChoices } from './fileThemeChoices'
import { pickFileTheme } from './fileTheme'
import type { MovedLinks } from '../../core/src/linkFollow'
import {
    renameEntries,
    removeEntries,
    addEntry,
    parentOf,
    joinPath,
    isUnder,
    uniqueChildName,
} from './fileTreeOps'
import { deleteMany } from './deleteMany'
import { newItemName, type CreateKind } from './blankDoc'
import type { TreeEntry } from '../../core/src/graph'
import { SETTINGS_FILE } from './tabIds'
import { Icon } from './icons/Icon'
import { IconPicker } from './icons/IconPicker'
import { BASE_VIEW_KINDS, baseTemplate } from './baseViews'
import { primeNoteCache } from './noteCache'
import { settings, setSettings } from './settings'
import { applyNewNoteTemplate } from '../../core/src/newNoteTemplate'
import { NOTE_EXT_RE } from '../../core/src/pathUtils'
import {
    graphHidden,
    hideInGraph,
    showInGraph,
} from '../../core/src/graphExclude'
import { isCompanionable } from '../../core/src/fileKinds'
import { setPendingCursor } from './pendingCursor'
import { flushBeforeMove, flushEditorsAtOrUnder, flushSidecarsAtOrUnder } from './editorRegistry'
import { moveOpen } from './pendingMoves'
import { createRenameSettleRegistry } from './renameSettle'
import { isTypingTarget } from './editableTarget'
import { matchesKeybinding } from './keybindings'
import Collapsible from './ui/Collapsible'
import VisibilityBadge from './VisibilityBadge'
import { EditableLabel } from './ui/EditableLabel'
import { isAnkiPackage, type AnkiSource } from './ankiImportModel'
import { planTreeUploads, dropFolderFromAttrs } from './fileTreeDrop'
import { pointInDropRect, type NativeDragDetail } from './nativeDrop'
import { claimNativeDrop } from './nativeDropRouting'
// Scoped chrome. Bracket access, not `styles.ftRow`: vite.config.ts sets no
// `css.modules.localsConvention`, so only the literal names exist on this object.
import styles from './FileTree.module.css'
import TreeBranch from './ui/ascii/TreeBranch'
import { treePrefix } from './ui/ascii/treePrefix'
import Text from './ui/Text'
import DropCue from './ui/DropCue'
import { openNote } from './ui/openNote'
import { combinable, combineNotes, MOST_COLUMNS } from './combineNotes'

import { buildTree, reconcileTree, type TreeNode } from './fileTreeModel'

// Extensions hidden in the tree's display labels (and re-applied on rename), just like Obsidian
// hides `.md`. Markdown notes and YAML configs alike. Shared with core (`noteStem`, which derives
// a template's `{{title}}`) so the two can't disagree about where a name ends.
const displayName = (name: string) => name.replace(NOTE_EXT_RE, '')

function sortedChildren(node: TreeNode): TreeNode[] {
    // The system entries — the `.daemon` folder + the `.settings` file — always sink to the bottom
    // of their level, after all the user's notes/folders.
    const isSystem = (n: TreeNode) =>
        !!n.isSystemFolder || n.path === SETTINGS_FILE
    return [...(node.children?.values() ?? [])].sort((a, b) => {
        const asys = isSystem(a),
            bsys = isSystem(b)
        if (asys !== bsys) return asys ? 1 : -1
        const af = !!a.children,
            bf = !!b.children
        if (af !== bf) return af ? -1 : 1
        return a.name.localeCompare(b.name)
    })
}

// Pure SSE-refresh decision logic lives in its own module so it can be unit-tested
// headlessly without importing this component tree (Solid client-only code, CodeMirror, …).
import { decideTreeRefresh } from './fileTreeRefresh'
import holdScrollDuringDrag, { scrollParent } from './holdScrollDuringDrag'
import { recordError } from './recordError'

/** Resolve the OS-drag / native-drop target folder at a viewport point: the nearest ancestor
 *  carrying `data-drop-folder` (a folder row) or `data-drop-root` (the tree's own root), via
 *  `elementFromPoint`. Needed for the Tauri native-drag path in particular — it hands over a
 *  cursor position with no DOM event target of its own, unlike an HTML5 dragover/drop whose
 *  `e.target` already IS the innermost hovered element. '' means the vault root; null means the
 *  point isn't over the tree at all (the caller ignores the drag/drop). Data attributes, not
 *  class names, per CLAUDE.md's hashing trap — see FileTree's own `data-drop-folder`/
 *  `data-drop-root` rows below. */
function folderAt(x: number, y: number): string | null {
    const el = document.elementFromPoint(x, y)
    if (!(el instanceof HTMLElement)) return null
    const hit = el.closest<HTMLElement>('[data-drop-folder], [data-drop-root]')
    if (!hit) return null
    return dropFolderFromAttrs({
        dropFolder: hit.dataset.dropFolder ?? null,
        dropRoot: hit.dataset.dropRoot ?? null,
    })
}

export function FileTree(props: {
    onOpen: (path: string) => void
    /** An Anki package dropped on a folder ('' = the vault root): it is imported, never copied in. */
    onImportAnki?: (drop: { source: AnkiSource; into: string }) => void
    activeFile?: string | null
    // Sidebar rows drag through App's shared pointer-drag controller (dnd/viewDrag) — native HTML5
    // drag doesn't fire from synthetic/WKWebView pointers, which silently no-op'd every move (Row 73).
    startItemDrag: (
        e: PointerEvent,
        kind: 'note' | 'folder',
        path: string,
        label: string,
    ) => void
    // The folder path currently under a sidebar drag ("" = the tree root), for the drop highlight.
    dropHighlight: () => string | null
    // File-level actions App owns (Export…), added to every file's menu — the sidebar row's and,
    // through `bismuth-file-menu`, the tab's — so both surfaces list the same file actions.
    fileActions?: (path: string) => MenuItem[]
}) {
    // Guards an optimistic edit against a /tree fetch that was ALREADY in flight when
    // the edit happened. Solid's `mutate` is a raw signal setter: it does not clear the
    // resource's pending promise, and `loadEnd` only discards fetches that are
    // out-of-ORDER (a newer fetch superseding an older one) — never one that a
    // mutation overtook. So a response that left the server before the delete/rename
    // landed would still be applied on arrival, resurrecting the row the user just
    // removed. `optimisticEpoch` bumps on every optimistic edit; a fetch that started
    // under an older epoch resolves to the optimistic tree instead of its own stale
    // snapshot. The reconciling refetch still arrives once pendingOps settles
    // (see decideTreeRefresh), so this defers to the server rather than fighting it.
    let optimisticEpoch = 0
    let optimisticTree: TreeEntry[] | null = null
    // Seed from the last good tree so the sidebar paints instantly on boot; the fetch
    // still runs and reconciles. Persist every fresh, non-error response for next launch.
    const [files, { refetch, mutate }] = createResource(
        async () => {
            const epoch = optimisticEpoch
            const fetched = await refreshVaultTree()
            if (epoch !== optimisticEpoch && optimisticTree)
                return optimisticTree
            optimisticTree = null // reconciled with the server; nothing left to protect
            return fetched
        },
        {
            initialValue: readCache<TreeEntry[]>(
                scopedKey(TREE_CACHE_KEY, cacheScope()),
            ),
        },
    )
    // Persistent-identity tree root: rebuild from the flat entries on every files() change, then
    // reconcile against the previous root so untouched subtrees keep their object identity — the
    // reference-keyed <For> in Level preserves those rows (DOM + handlers) instead of disposing and
    // recreating the whole visible tree on every structural edit. Any real change still busts the
    // spine of references up to the root (see reconcileTree), so updates render exactly as before.
    let prevRoot: TreeNode | undefined
    const treeRoot = createMemo(() => {
        const next = reconcileTree(prevRoot, buildTree(files() ?? []))
        prevRoot = next
        return next
    })
    const [editing, setEditing] = createSignal<string | null>(null)
    // Count of optimistic ops (move/rename/create/delete) whose server round-trip
    // is still outstanding. While > 0, the optimistic tree is the source of truth
    // and an SSE-driven refetch could clobber it with a stale snapshot taken
    // before the mutation landed. Signal (not a plain ref) so the refresh effect
    // re-runs and picks up any deferred change once the op settles back to 0.
    const [pendingOps, setPendingOps] = createSignal(0)
    // Run an optimistic op's server call, holding off SSE refetches until it settles.
    // Returns the call's result so callers (e.g. delete → trashPath) stay intact.
    const trackPending = async <T,>(fn: () => Promise<T>): Promise<T> => {
        setPendingOps(n => n + 1)
        try {
            return await fn()
        } finally {
            setPendingOps(n => n - 1)
        }
    }
    // In-flight create requests. A new file drops straight into tree-rename mode, but
    // `api.create` is still round-tripping; if the user types a name and hits Enter fast, the
    // rename's `api.move(from,…)` could reach the server BEFORE the create lands (move 404s →
    // spurious "Rename failed" + revert). `awaitCreate(path)` lets the rename commit wait for the
    // matching create first. Keyed by a per-invocation token (a fresh Symbol), NOT the path, so two
    // concurrent creates never share a key — one's finally-cleanup can't drop the other's promise.
    // awaitCreate resolves by matching the in-flight path (now unique per uniqueChildName).
    const pendingCreate = new Map<
        symbol,
        { path: string; promise: Promise<unknown> }
    >()
    const awaitCreate = async (path: string) => {
        for (const { path: p, promise } of pendingCreate.values()) {
            if (p === path) {
                try {
                    await promise
                } catch {
                    /* create failure is handled by doCreate */
                }
                return
            }
        }
    }
    // Where a just-created row FINALLY lands (renameSettle.ts). A new note is created under a
    // placeholder name ("Untitled.md") and drops straight into inline rename, so its create-time
    // path is almost never the path it keeps — and the new-note template's {{title}}/{{cursor}}/
    // note-cache entry must all bind to the kept one (core/src/newNoteTemplate.ts). doCreate parks
    // a waiter here keyed by the CREATE path; EditableLabel reports the settled path once its
    // rename is over. Per-instance, not module-global, so two windows never share waiters.
    const renameSettle = createRenameSettleRegistry()
    // Rows just made and not named yet: that first naming is nothing to undo.
    const unnamed = new Set<string>()
    // Persist the last good tree so the sidebar paints instantly next launch. Skip while an
    // optimistic op is in flight (pendingOps > 0) so we never cache un-confirmed state; the
    // effect re-runs and writes the settled tree once pendingOps drops back to 0.
    createEffect(() => {
        if (files.loading || files.error || pendingOps() > 0) return
        const f = files()
        if (f) writeCache(scopedKey(TREE_CACHE_KEY, cacheScope()), f)
    })
    // React to server changes instead of blind polling. The effect tracks
    // editing()/pendingOps() so it re-runs (and applies any deferred change) once an
    // in-flight edit/optimistic op clears — see decideTreeRefresh for the gating rationale
    // (B3). A sidebar drag no longer needs to gate a refetch: the pointer-drag controller
    // resolves its target from the live DOM on every move (elementFromPoint), and no
    // optimistic edit exists until the drop lands, so a mid-drag tree rebuild is harmless.
    let lastSeen = 0
    // Whether a structural (or unknown-extent) change was seen while a refetch was deferred —
    // threaded across effect runs the same way `lastSeen` is, so a structural change followed
    // by a content-only one before the guard clears is not lost behind the later change (see
    // decideTreeRefresh).
    let pendingStructural = false
    createEffect(() => {
        const {
            refetch: doFetch,
            nextLastSeen,
            nextPendingStructural,
        } = decideTreeRefresh({
            change: lastChange(),
            lastSeen,
            editing: editing() !== null,
            pendingOps: pendingOps(),
            pendingStructural,
        })
        lastSeen = nextLastSeen
        pendingStructural = nextPendingStructural
        if (doFetch) refetch()
    })

    const [open, setOpen] = createSignal<Set<string>>(new Set())
    const toggle = (p: string) =>
        setOpen(prev => {
            const n = new Set(prev)
            n.has(p) ? n.delete(p) : n.add(p)
            return n
        })

    // The folder under the cursor during an OS file drag (HTML5 or Tauri native) — '' for the
    // root, null when no OS drag is in flight. Separate from `props.dropHighlight` (the SIDEBAR
    // pointer-drag controller's own highlight, owned by App): the two drags never overlap, but
    // FileTree owns this one outright since App has no reach into an OS drag at all. Combined
    // with `props.dropHighlight` at the render sites below so one ui/DropCue serves both.
    const [osDropFolder, setOsDropFolder] = createSignal<string | null>(null)
    const dropTargetFolder = (): string | null =>
        osDropFolder() ?? props.dropHighlight()

    // Multi-select for batch actions (delete). cmd/ctrl-click toggles a row; shift-click
    // extends a contiguous range from the last-clicked anchor (in visible display order);
    // a plain click clears the selection. Kept as a path set so it survives tree refreshes.
    const [selected, setSelected] = createSignal<Set<string>>(new Set())
    const [anchor, setAnchor] = createSignal<string | null>(null)

    // Flattened visible row order (honoring open folders), for shift-click range select.
    const visibleOrder = (): string[] => {
        const out: string[] = []
        const walk = (node: TreeNode) => {
            for (const c of sortedChildren(node)) {
                out.push(c.path)
                if (c.children && open().has(c.path)) walk(c)
            }
        }
        walk(treeRoot())
        return out
    }

    // Returns true if the click was consumed by selection (so the row skips open/toggle).
    const onRowClick = (node: TreeNode, e: MouseEvent): boolean => {
        if (node.isSystemFolder || node.path === SETTINGS_FILE) return false
        if (e.metaKey || e.ctrlKey) {
            e.stopPropagation()
            setSelected(prev => {
                const n = new Set(prev)
                n.has(node.path) ? n.delete(node.path) : n.add(node.path)
                return n
            })
            setAnchor(node.path)
            return true
        }
        if (e.shiftKey && (anchor() || selected().size > 0)) {
            e.stopPropagation()
            const order = visibleOrder()
            const a = order.indexOf(anchor() ?? node.path)
            const b = order.indexOf(node.path)
            if (a >= 0 && b >= 0) {
                const [lo, hi] = a < b ? [a, b] : [b, a]
                setSelected(prev => {
                    const n = new Set(prev)
                    for (let i = lo; i <= hi; i++) n.add(order[i])
                    return n
                })
            }
            return true
        }
        if (selected().size > 0) setSelected(new Set<string>())
        setAnchor(node.path)
        return false
    }

    // Drop any selected path whose ancestor folder is also selected — deleting the
    // ancestor already removes it, so a separate api.del would 404 on a gone child.
    const pruneNested = (paths: string[]): string[] =>
        paths.filter(p => !paths.some(q => q !== p && isUnder(p, q)))

    async function doDeleteMany(paths: string[]) {
        const targets = pruneNested(paths)
        for (const p of targets) optimisticRemove(p) // instant; reverted via refresh() on failure
        setSelected(new Set<string>())
        try {
            // Flush every target's pending autosave BEFORE closing any tab below — closing a
            // tab tears down its editor (and the editor's flush registration in
            // editorRegistry.ts), so a flush attempted after that point silently no-ops.
            // Without this, a delete landing inside the autosave debounce discards the
            // just-typed edit; Undo would then restore the note without it. Inside this try
            // so a flush failure takes the same revert + toast path as a failed api.del below,
            // instead of rejecting doDeleteMany before any tab closes or any delete runs.
            // ALSO flush non-CodeMirror sidecar writers (PageInk's ink, CompanionFrontmatter's
            // tags) registered under any of these paths — same B6 hazard, different writer
            // (chunk-1 review).
            await Promise.all(
                targets.flatMap(p => [
                    flushEditorsAtOrUnder(p),
                    flushSidecarsAtOrUnder(p),
                ]),
            )
            for (const p of targets)
                window.dispatchEvent(
                    new CustomEvent('bismuth-deleted', { detail: p }),
                )
            const { entries, failures } = await trackPending(() =>
                deleteMany(targets, p => api.del(p)),
            )
            if (entries.length > 0) {
                const undos = entries.map(en => deleteUndo(newUndoId(), en.name, en.trashPath, en.to))
                pushUndo(...undos)
                pushToast(`Deleted ${entries.length} item${entries.length === 1 ? '' : 's'}`, {
                    action: {
                        label: 'Undo',
                        onClick: () => undos.forEach(u => void undoEntry(u.id)),
                    },
                })
            }
            if (failures.length > 0) {
                await refetch()
                const [{ path, error }] = failures
                const what =
                    failures.length === 1 ? path : `${failures.length} items`
                pushFailureToast(
                    `Delete failed for ${what}: ${(error as Error).message}`,
                    error,
                )
            }
        } catch (e) {
            await refetch()
            pushFailureToast(`Delete failed: ${(e as Error).message}`, e)
        }
    }

    const [menu, setMenu] = createSignal<{
        x: number
        y: number
        items: MenuItem[]
    } | null>(null)
    const [iconPicker, setIconPicker] = createSignal<{
        node: TreeNode
        isDir: boolean
    } | null>(null)

    const refresh = () => refetch()

    // Set (or clear, when `icon` is "") a node's icon. Files store it in their
    // `icon:` frontmatter (clearing removes the key entirely); folders have none,
    // so theirs lives in settings.yaml (clearing removes that entry).
    async function applyIcon(node: TreeNode, isDir: boolean, icon: string) {
        try {
            if (isDir) await api.setFolderIcon(node.path, icon)
            else if (icon === '') await api.deleteProperty(node.path, 'icon')
            else await api.setProperty(node.path, 'icon', icon)
            await refresh()
        } catch (e) {
            pushFailureToast(`Set icon failed: ${(e as Error).message}`, e)
        }
    }

    // Set (or clear, when `visibility` is null) a node's AI visibility. Files store it in
    // their `visibility:` frontmatter (clearing removes the key — "inherit", not "visible");
    // folders have none, so theirs lives in settings.yaml (clearing removes that entry).
    // This restricts the daemon + in-app chat's own tool calls, never the vault owner — see
    // docs/vault/visibility.md.
    async function applyVisibility(
        node: TreeNode,
        isDir: boolean,
        visibility: 'chat-only' | 'hidden' | null,
    ) {
        try {
            if (isDir) await api.setFolderVisibility(node.path, visibility)
            else if (visibility === null)
                await api.deleteProperty(node.path, 'visibility')
            else await api.setProperty(node.path, 'visibility', visibility)
            await refresh()
        } catch (e) {
            pushFailureToast(`Set visibility failed: ${(e as Error).message}`, e)
        }
    }

    /** Look up a node in the current tree by its full path (root when path is ""). */
    function findNode(path: string): TreeNode | undefined {
        if (!path) return treeRoot()
        let cur: TreeNode | undefined = treeRoot()
        for (const seg of path.split('/')) {
            cur = cur?.children?.get(seg)
            if (!cur) return undefined
        }
        return cur
    }

    // The nearest ancestor FOLDER (deepest first, strictly above `path`) that carries its
    // own explicit visibility override — a file's own value always wins outright, so its
    // effective visibility can only diverge from its own (absent) value because of one of
    // these; same for a folder with no override of its own. Used to name the responsible
    // folder in the context menu's "Effective: …" row so it never lies about why.
    function nearestAncestorOverride(
        path: string,
    ): { path: string; visibility: 'chat-only' | 'hidden' } | null {
        const parts = path.split('/').slice(0, -1)
        for (let i = parts.length; i > 0; i--) {
            const folderPath = parts.slice(0, i).join('/')
            const v = findNode(folderPath)?.ownVisibility
            if (v) return { path: folderPath, visibility: v }
        }
        return null
    }

    // Optimistic local edits: apply the change to the tree instantly so the UI
    // reflects it without waiting for a /tree round-trip (which contends with the
    // server's graph rebuild). The op's own success path needs no refetch — the
    // optimistic state already matches the server; we only refresh() to *revert*
    // if the server call fails.
    // Every optimistic edit goes through here so it both updates the resource AND
    // records the epoch/tree the fetcher above needs to reject a pre-edit response.
    const applyOptimistic = (fn: (cur: TreeEntry[]) => TreeEntry[]) => {
        optimisticEpoch++
        mutate(cur => (optimisticTree = fn(cur ?? [])))
    }
    const optimisticRename = (from: string, to: string) =>
        applyOptimistic(cur => renameEntries(cur, from, to))
    const optimisticRemove = (path: string) =>
        applyOptimistic(cur => removeEntries(cur, path))
    const optimisticAdd = (path: string, kind: 'file' | 'dir') =>
        applyOptimistic(cur => addEntry(cur, path, kind))

    // LIFO stack of undoable deletes and moves (most-recent first). A second window has its own.
    const undoScope = resolveWindowId() === MAIN_WINDOW_ID ? cacheScope() : `${resolveWindowId()}::${cacheScope()}`
    const [undoStack, setUndoStack] = createSignal<TreeUndo[]>(keptUndos(undoScope))
    // The ones of an earlier launch. What became of their items since is not known, so one whose item is not
    // where it was left is passed over.
    const earlier = new Set(undoStack().map(u => u.id))
    // A move's toast can stay up until it is dismissed, so taking the move back takes it down.
    const moveToasts = new Map<number, number>()
    // Moves still on their way to the disk: taking one back waits for it to land.
    const landings = new Map<number, Promise<MovedLinks | false>>()
    // Undos that were refused, and whether the tree shows what is in the way: the key goes past them
    // while it is there, and for good when only the disk knows why. The toast can always try again.
    const blocked = new Map<number, boolean>()

    /** Write the stack down for the next launch, without the moves that may still be refused. */
    const keepUndoStack = () => keepUndos(undoScope, undoStack().filter(u => !landings.has(u.id)))
    createEffect(on(undoStack, keepUndoStack, { defer: true }))
    // a later move takes the paths of earlier entries along. After the trail (editor/moveTrail.ts) heard of it
    const onPathsMoved = () => queueMicrotask(keepUndoStack)
    window.addEventListener('bismuth-moved', onPathsMoved)
    onCleanup(() => window.removeEventListener('bismuth-moved', onPathsMoved))

    /** Say where a move went, with the undo that takes it back. */
    function announceMove(id: number, message: string, stays: boolean) {
        const toast = pushToast(message, {
            action: { label: 'Undo', onClick: () => void undoEntry(id) },
            ...(stays ? { ttl: 0 } : {}),
        })
        moveToasts.set(id, toast)
    }

    /** Put these on the undo stack. */
    const pushUndo = (...entries: TreeUndo[]) => void setUndoStack(s => [...entries, ...s])

    /** Take one delete or move back, once: restore from the trash, or move to where it was. Shared by
     *  the Cmd+Z handler and the toasts' "Undo" buttons. */
    async function undoEntry(id: number) {
        if (landings.has(id) && !(await landings.get(id))) return
        const entry = undoStack().find(u => u.id === id)
        if (!entry) return
        const at = undoStack().indexOf(entry)
        setUndoStack(s => s.filter(u => u.id !== id))
        const toast = moveToasts.get(id)
        if (toast !== undefined) dismissToast(toast)
        moveToasts.delete(id)
        if (entry.kind === 'move') {
            const back = undoTarget(entry)
            if (back === entry.to) return // it is back where it was already
            const name = back.split('/').pop()!
            const current = entry.to.split('/').pop()!
            const landed = await movePath(entry.to, back)
            if (landed) {
                // the links that went back are not news; those that could not are
                const said = linksSaid({ notes: [], left: landed.left })
                pushToast(entry.rename ? `Renamed ${current} back to ${name}${said}` : `Moved ${name} back${said}`)
                return
            }
            // Still undoable once what is in the way is cleared, unless the item is gone for good.
            const inTrash = undoStack().some(u => u.kind === 'delete' && isUnder(entry.to, u.to))
            if (!findNode(entry.to) && !inTrash) return
            setUndoStack(s => [...s.slice(0, at), entry, ...s.slice(at)])
            blocked.set(id, !!findNode(back))
            const folder = parentOf(entry.to)
            const stayed = entry.rename
                ? `${current} keeps its name`
                : `${name} is still in ${folder || 'the top level'}`
            announceMove(id, stayed, true)
            return
        }
        try {
            await api.restore(entry.trashPath, entry.to)
            await refetch()
            pushToast(`Restored ${entry.name}`)
        } catch (e) {
            pushFailureToast(`Restore failed: ${(e as Error).message}`, e)
        }
    }

    function undoLast() {
        const open = undoStack().filter(
            u => u.kind === 'delete' || landings.has(u.id) || (undoTarget(u) !== u.to && !(earlier.has(u.id) && !findNode(u.to))),
        )
        const stuck = (u: TreeUndo) =>
            u.kind === 'move' && blocked.has(u.id) && (!blocked.get(u.id) || !!findNode(undoTarget(u)))
        const last = open.find(u => !stuck(u)) ?? open[0]
        if (last) void undoEntry(last.id)
    }

    // The undo key outside a text field is the tree's when it holds focus. With no focus anywhere,
    // whatever is on screen answers first (a book's last highlight), then the tree: a listener added
    // in the capture phase runs after every other one on the window. It claims the key wherever focus
    // is, or the engine's own undo would take back the last words typed in a note nobody is in.
    // `matchesKeybinding` matches modifiers exactly, so a redo (Mod+Shift+Z) is never taken for it.
    const onKeyCapture = (e: KeyboardEvent) => {
        if (isTypingTarget(e.target) || !matchesKeybinding(e, settings.keybindings['undo-delete'])) return
        const focus = document.activeElement
        if (focus && rootEl?.contains(focus)) {
            e.preventDefault()
            undoLast()
            return
        }
        const unfocused = !focus || focus === document.body
        const last = (ev: KeyboardEvent) => {
            if (ev !== e || ev.defaultPrevented) return
            ev.preventDefault()
            if (unfocused) undoLast()
        }
        window.addEventListener('keydown', last, { once: true })
    }
    window.addEventListener('keydown', onKeyCapture, true)
    onCleanup(() => window.removeEventListener('keydown', onKeyCapture, true))

    const onKey = (e: KeyboardEvent) => {
        const typing = isTypingTarget(e.target)
        const kb = settings.keybindings
        // Delete/Backspace removes the current multi-selection (undoable via the toast / Cmd+Z).
        if (
            !typing &&
            matchesKeybinding(e, kb['delete-selection']) &&
            selected().size > 0
        ) {
            e.preventDefault()
            doDeleteMany([...selected()])
        }
    }
    window.addEventListener('keydown', onKey)
    onCleanup(() => window.removeEventListener('keydown', onKey))

    // Header "New note" / "New folder" buttons (in App.tsx) create at the vault root. Taking the event
    // (preventDefault) tells App the tree has it; with no tree on screen App creates the item itself.
    const onNew = (e: Event) => {
        const detail = (e as CustomEvent).detail ?? {}
        const kind = detail.kind as CreateKind
        if (
            kind === 'file' ||
            kind === 'dir' ||
            kind === 'base' ||
            kind === 'sheet' ||
            kind === 'draw'
        ) {
            e.preventDefault()
            doCreate('', kind, detail.view)
        }
    }
    window.addEventListener('bismuth-new', onNew)
    onCleanup(() => window.removeEventListener('bismuth-new', onNew))

    async function doDelete(node: TreeNode) {
        optimisticRemove(node.path) // instant; reverted via refresh() on failure
        try {
            // Flush any pending autosave for this note (or every note under this folder)
            // BEFORE closing its tab below — closing the tab tears down the editor (and the
            // editor's flush registration in editorRegistry.ts), so a flush attempted after
            // that point silently no-ops. Without this, a delete landing inside the autosave
            // debounce discards the just-typed edit; Undo would then restore the note without
            // it. Inside this try so a flush failure takes the same revert + toast path as a
            // failed api.del below, instead of rejecting doDelete before the tab closes or
            // api.del ever runs. ALSO flush non-CodeMirror sidecar writers registered under this
            // path (chunk-1 review) — same hazard, different writer.
            await Promise.all([
                flushEditorsAtOrUnder(node.path),
                flushSidecarsAtOrUnder(node.path),
            ])
            // Close any open tab for the deleted file (or files under a deleted folder).
            window.dispatchEvent(
                new CustomEvent('bismuth-deleted', { detail: node.path }),
            )
            const { trashPath } = await trackPending(() => api.del(node.path))
            const undo = newUndoId()
            pushUndo(deleteUndo(undo, node.name, trashPath, node.path))
            pushToast(`Deleted ${node.name}`, {
                action: { label: 'Undo', onClick: () => void undoEntry(undo) },
            })
        } catch (e) {
            await refetch()
            pushFailureToast(`Delete failed: ${(e as Error).message}`, e)
        }
    }

    /** Make one new note that shows `notes` whole, and open it. */
    async function doCombine(notes: string[], beside: boolean) {
        const entries = files() ?? []
        const ids = entries.filter(e => e.path.endsWith('.md')).map(e => e.path.slice(0, -3))
        const { dir, name, text } = combineNotes(notes, ids, beside)
        const path = joinPath(dir, uniqueChildName(entries, dir, name))
        optimisticAdd(path, 'file')
        setSelected(new Set<string>())
        try {
            await trackPending(() => api.create(path, 'file'))
            await trackPending(() => api.write(path, text))
            openNote(path)
        } catch (e) {
            optimisticRemove(path)
            await refetch()
            pushFailureToast(`Combine failed: ${(e as Error).message}`, e)
        }
    }

    async function doCreate(
        parentDir: string,
        kind: CreateKind,
        view?: string,
    ) {
        const fsKind: 'file' | 'dir' = kind === 'dir' ? 'dir' : 'file' // backend only knows file|dir
        // Disambiguate against the (optimistic) tree so two fast creates don't both resolve to the
        // same path — a collision dedups the 2nd optimistic add to a no-op and 409s the 2nd POST
        // /create, yanking the 1st row's inline-rename box. The 1st create's optimisticAdd already
        // shows in files(), so the 2nd call here deterministically picks the next free name.
        // For a base, the chosen view (table/calendar/kanban/…) drives both the default
        // name and the seeded template; absent a view it falls back to a plain table base.
        const name = newItemName(kind, files() ?? [], parentDir, view)
        const path = joinPath(parentDir, name)
        optimisticAdd(path, fsKind) // instant; reverted via refresh() on failure
        if (parentDir) setOpen(prev => new Set(prev).add(parentDir))
        // A base is a `.base.jsonl` whose line 1 is its config, so create the
        // file (api.create is collision-safe — it errors instead of clobbering an existing
        // file, unlike api.write/PUT) then seed the view's template. Open it in a new tab so
        // the view shows immediately (like New spreadsheet/drawing) rather than sitting in
        // tree-rename — a base in rename mode would just look like a blank row. `bismuth-open`
        // always opens a fresh tab now (#56), so this needs no flag to get that.
        if (kind === 'base') {
            try {
                await trackPending(() => api.create(path, 'file'))
                await trackPending(() =>
                    api.write(path, baseTemplate(view ?? 'table')),
                )
                openNote(path)
            } catch (e) {
                optimisticRemove(path)
                await refetch()
                pushFailureToast(`Create failed: ${(e as Error).message}`, e)
            }
            return
        }
        // Register the settle waiter BEFORE handing the row to inline rename: a fast Enter can commit
        // (and report) before the create round-trip even resolves, and an unregistered report is
        // silently dropped. Only a plain note is templated — sheet/draw/base seed their own content.
        const settledPath = kind === 'file' ? renameSettle.waitFor(path) : null
        // Snapshot the template config + clock at CREATE time, not at settle time: {{date}}/{{time}}
        // should read as the moment the note came into existence, however long the user then spends
        // deciding on its name.
        const templatePath = settings.templates.newNote
        const createdAt = new Date()
        unnamed.add(path)
        setEditing(path)
        // Seed the cache with the (empty) body BEFORE the round-trip so an immediate open
        // is a guaranteed instant cache hit instead of a GET /file that could race the
        // create (briefly flashing a spinner or 404). Dirs have no body; only prime files.
        if (fsKind === 'file') primeNoteCache(path, '')
        const createP = trackPending(() => api.create(path, fsKind))
        // Expose the in-flight create so a fast rename-on-Enter can wait for it (see awaitCreate).
        // Keyed by a fresh per-invocation token so a concurrent create can't clobber this entry.
        const token = Symbol()
        pendingCreate.set(token, { path, promise: createP })
        try {
            await createP
        } catch (e) {
            // Only tear down THIS create's own inline-rename box — a concurrent fast create now yields a
            // distinct row that may be mid-edit, and an unconditional setEditing(null) would blur-commit it.
            if (editing() === path) setEditing(null)
            unnamed.delete(path)
            renameSettle.cancel(path) // nothing to template — the note never made it to disk
            await refetch()
            pushFailureToast(`Create failed: ${(e as Error).message}`, e)
            return
        } finally {
            pendingCreate.delete(token)
        }
        if (!settledPath) return
        // A plain new note can be pre-filled from a configured template (settings.templates.newNote →
        // core/src/newNoteTemplate.ts), mirroring the daily-note template pattern (dailyNote.ts).
        // The template READ starts as soon as the create lands (overlapping the user typing a name),
        // but the expand + write wait for `settledPath` — the note's post-rename resting place — so
        // {{title}} is the name the user actually typed, and the write, the note-cache prime and the
        // caret offset all land on a path that still exists. Nothing here gates the create or the
        // rename: both have already resolved by this line.
        try {
            await applyNewNoteTemplate({
                templatePath,
                now: createdAt,
                settledPath,
                io: {
                    readTemplate: p => api.read(p),
                    write: (p, text) =>
                        api.write(p, text).then(() => undefined),
                    primeCache: primeNoteCache,
                    setCursor: setPendingCursor,
                },
            })
        } catch (e) {
            // The note exists and is usable (just empty); only the template body failed to land.
            pushFailureToast(`Template failed: ${(e as Error).message}`, e)
        }
    }

    function visibilityMenuIcon(resolved: TreeNode['visibility']): string {
        return resolved === 'hidden'
            ? 'EyeSlash'
            : resolved === 'chat-only'
              ? 'ChatSlash'
              : 'Eye'
    }

    // The three explicit states a node can be set to from the menu. `null` clears the
    // override (delete the frontmatter key / folderVisibility entry) — the plan's "Visible
    // to Daemon + Chat" row never writes an explicit "all", matching Set Icon's clear pattern.
    const VISIBILITY_ROWS: {
        value: 'chat-only' | 'hidden' | null
        label: string
    }[] = [
        { value: null, label: 'Visible to Daemon + Chat' },
        { value: 'chat-only', label: 'Chat only' },
        { value: 'hidden', label: 'Hidden from both' },
    ]

    function buildVisibilitySubmenu(
        node: TreeNode,
        isDir: boolean,
    ): MenuItem[] {
        const own = node.ownVisibility ?? null
        const submenu: MenuItem[] = []
        // The node's own setting is absent yet its EFFECTIVE visibility is restricted — an
        // ancestor folder is forcing it. Name that folder so the menu never lies about why
        // picking "Visible to Daemon + Chat" here won't actually expose it.
        if (!own && node.visibility) {
            const forced = nearestAncestorOverride(node.path)
            if (forced) {
                const label =
                    forced.visibility === 'hidden' ? 'Hidden' : 'Chat only'
                submenu.push({
                    label: `Effective: ${label} — inherited from '${forced.path}/'`,
                    disabled: true,
                })
            }
        }
        for (const row of VISIBILITY_ROWS) {
            const active = own === row.value
            submenu.push({
                label: row.label,
                icon: active ? 'Check' : undefined,
                onSelect: () => applyVisibility(node, isDir, row.value),
            })
        }
        return submenu
    }

    function graphMenuItem(path: string, isDir: boolean): MenuItem {
        const list = settings.graph.exclude ?? []
        const state = graphHidden(list, path, isDir)
        if (state.own)
            return {
                label: 'Show in Graph',
                icon: 'Network',
                onSelect: () =>
                    setSettings(
                        'graph',
                        'exclude',
                        showInGraph(list, path, isDir),
                    ),
            }
        if (state.byFolder)
            return {
                label: `Hidden from Graph by '${state.byFolder}'`,
                icon: 'Network',
                disabled: true,
            }
        return {
            label: 'Hide from Graph',
            icon: 'Network',
            onSelect: () =>
                setSettings('graph', 'exclude', hideInGraph(list, path, isDir)),
        }
    }

    function buildMenuItems(node: TreeNode): MenuItem[] {
        // Right-clicking inside a multi-selection offers a single batch delete for the lot.
        const sel = selected()
        if (sel.size > 1 && sel.has(node.path)) {
            const paths = [...sel]
            const notes = combinable(paths)
            return [
                ...(notes.length > 1
                    ? [
                          {
                              label: 'Combine into one note',
                              icon: 'FileText',
                              submenu: [
                                  { label: 'One under the other', icon: 'ArrowDown', onSelect: () => doCombine(notes, false) },
                                  ...(notes.length <= MOST_COLUMNS
                                      ? [{ label: 'Side by side', icon: 'Columns2', onSelect: () => doCombine(notes, true) }]
                                      : []),
                              ],
                          },
                      ]
                    : []),
                {
                    label: 'Move to…',
                    icon: 'FolderInput',
                    onSelect: () => openMovePicker(pruneNested(paths)),
                },
                {
                    label: `Delete ${paths.length} items`,
                    keybinding: 'delete-selection',
                    icon: 'Trash2',
                    danger: true,
                    onSelect: () => doDeleteMany(paths),
                },
            ]
        }
        const isDir = !!node.children
        const items: MenuItem[] = []
        if (isDir) {
            items.push({
                label: 'New File',
                icon: 'FilePlus',
                onSelect: () => doCreate(node.path, 'file'),
            })
            items.push({
                label: 'New Folder',
                icon: 'FolderPlus',
                onSelect: () => doCreate(node.path, 'dir'),
            })
            items.push({
                label: 'New Base',
                icon: 'Database',
                submenu: BASE_VIEW_KINDS.map(v => ({
                    label: v.label,
                    icon: v.icon,
                    onSelect: () => doCreate(node.path, 'base', v.view),
                })),
            })
            items.push({
                label: 'New Spreadsheet',
                icon: 'Table',
                onSelect: () => doCreate(node.path, 'sheet'),
            })
            items.push({
                label: 'New Drawing',
                icon: 'PenTool',
                onSelect: () => doCreate(node.path, 'draw'),
            })
        }
        // The `.settings` config file + the .daemon system folder are runtime-managed: block
        // rename/delete/set-icon so they can't be broken from the tree (the create actions above
        // stay, for hand-adding crons/memory).
        if (!node.isSystemFolder && node.path !== SETTINGS_FILE) {
            items.push({
                label: 'Set Icon…',
                icon: 'Image',
                onSelect: () => setIconPicker({ node, isDir }),
            })
            items.push({
                label: 'Visibility',
                icon: visibilityMenuIcon(node.visibility),
                submenu: buildVisibilitySubmenu(node, isDir),
            })
            if (!isDir)
                items.push({
                    label: 'Theme',
                    icon: 'Palette',
                    submenu: fileThemeChoices(node.path).map(c => ({
                        label: c.label,
                        icon: c.current ? 'Check' : undefined,
                        onSelect: () => void pickFileTheme(node.path, c.theme),
                    })),
                })
            // Notes, folders and images/PDFs (whose companion note is their graph node) toggle
            // their own entry in `graph.exclude`. Sheets, bases and drawings are never graph nodes,
            // so they carry no row. One hidden by an ancestor folder's entry says which folder.
            if (
                isDir ||
                node.path.endsWith('.md') ||
                isCompanionable(node.path)
            )
                items.push(graphMenuItem(node.path, isDir))
            items.push({
                label: 'Rename',
                icon: 'Pencil',
                // The inline rename box lives in the row, which may sit under a collapsed
                // folder when the menu comes from a tab.
                onSelect: () => {
                    revealAncestors(node.path)
                    setEditing(node.path)
                },
            })
            items.push({
                label: 'Move to…',
                icon: 'FolderInput',
                onSelect: () => openMovePicker([node.path]),
            })
            if (!isDir) items.push(...(props.fileActions?.(node.path) ?? []))
            items.push({
                label: 'Delete',
                // the key deletes what is selected, which need not be the row under the pointer
                keybinding: sel.has(node.path) ? 'delete-selection' : undefined,
                icon: 'Trash2',
                danger: true,
                separatorBefore: true,
                onSelect: () => doDelete(node),
            })
        }
        return items
    }

    function openMenuFor(node: TreeNode, e: MouseEvent) {
        e.preventDefault()
        e.stopPropagation()
        // A row with no actions (the `.settings` file) opens no menu rather than an empty box.
        const items = buildMenuItems(node)
        if (items.length === 0) return
        beforeMenu = document.activeElement as HTMLElement | null
        // Native OS menu in the Tauri build; HTML ContextMenu fallback in the browser.
        setMenu({ x: e.clientX, y: e.clientY, items })
    }

    /** The tab bar's right-click on a tab holding a vault file: open THIS menu for that file, so a
     *  note gets the same actions from its tab as from its tree row. `extra` carries the tab-only
     *  actions (pin, tab name, export), appended after a separator. */
    const onFileMenu = (ev: Event) => {
        const { path, x, y, extra } = (ev as CustomEvent).detail as {
            path: string
            x: number
            y: number
            extra: MenuItem[]
        }
        const node = findNode(path)
        if (!node) return
        ev.preventDefault()
        beforeMenu = document.activeElement as HTMLElement | null
        const items = buildMenuItems(node)
        const tail = extra.map((it, i) =>
            i === 0 && items.length ? { ...it, separatorBefore: true } : it,
        )
        setMenu({ x, y, items: [...items, ...tail] })
    }
    window.addEventListener('bismuth-file-menu', onFileMenu)
    onCleanup(() => window.removeEventListener('bismuth-file-menu', onFileMenu))

    // A clicked `[[Folder/]]` link (ui/openNote's revealFolder): expand the folder and its
    // ancestors, select its row, and scroll it into view once the rows exist.
    const onRevealFolder = (ev: Event) => {
        const path = (ev as CustomEvent<string>).detail
        if (!path || !findNode(path)) return
        revealAncestors(path)
        setOpen(prev => new Set(prev).add(path))
        setSelected(new Set([path]))
        setAnchor(path)
        scrollToRow(path)
    }
    window.addEventListener('bismuth-reveal-folder', onRevealFolder)
    onCleanup(() =>
        window.removeEventListener('bismuth-reveal-folder', onRevealFolder),
    )

    // A file to show (ui/openNote's revealFile, e.g. a daily note): open its folders now, and
    // scroll to the row once the tree holds it, which for a file just made is after a refetch.
    const [revealing, setRevealing] = createSignal<string | null>(null)
    const onRevealFile = (ev: Event) => {
        const path = (ev as CustomEvent<string>).detail
        revealAncestors(path)
        setRevealing(path)
    }
    window.addEventListener('bismuth-reveal-file', onRevealFile)
    onCleanup(() =>
        window.removeEventListener('bismuth-reveal-file', onRevealFile),
    )
    createEffect(() => {
        const path = revealing()
        if (!path || !findNode(path)) return
        setRevealing(null)
        scrollToRow(path)
    })

    /** Scroll to a row once the folders above it have slid open: until then it is clipped inside
     *  a box still growing from nothing, and there is nowhere to scroll to. */
    function scrollToRow(path: string) {
        // two frames: a folder (ui/Collapsible) starts to open on the frame after it is told to
        requestAnimationFrame(() =>
            requestAnimationFrame(() => {
                const sliding = (rootEl?.getAnimations({ subtree: true }) ?? []).filter(
                    a => a instanceof CSSTransition,
                )
                void Promise.allSettled(sliding.map(a => a.finished)).then(() =>
                    rows()
                        .find(el => el.dataset.ftPath === path)
                        ?.scrollIntoView({ block: 'nearest' }),
                )
            }),
        )
    }

    function revealAncestors(path: string) {
        const segs = path.split('/').slice(0, -1)
        setOpen(prev => {
            const n = new Set(prev)
            segs.forEach((_, i) => n.add(segs.slice(0, i + 1).join('/')))
            return n
        })
    }

    /** Move `from` into `targetDir` ("" = vault root). Guards no-op and into-self. Driven by the
     *  shared drag controller: App resolves a sidebar folder/root drop and dispatches
     *  `bismuth-move-into`, keeping all the optimistic-tree machinery (rename + retarget open tab +
     *  revert-on-failure) here where it belongs. This is the on-disk MOVE that Row 73 was missing —
     *  native HTML5 drag never fired the old handler under WKWebView/synthetic pointers. */
    async function moveIntoFrom(from: string, targetDir: string) {
        if (!from) return
        if (parentOf(from) === targetDir) return // already there
        if (isUnder(targetDir, from)) return // into itself/descendant
        const name = from.split('/').pop()!
        const to = joinPath(targetDir, name)
        const before = files() ?? []
        // Made before the move is asked for, which it then follows like any other.
        const undo = newUndoId()
        pushUndo(moveUndo(undo, from))
        const landing = movePath(from, to)
        landings.set(undo, landing)
        const landed = await landing
        landings.delete(undo)
        keepUndoStack()
        if (!landed) {
            setUndoStack(s => s.filter(u => u.id !== undo))
            return
        }
        if (!undoStack().some(u => u.id === undo)) return // already taken back
        // A top-level folder carries the most and is the easiest to miss once it is gone from its
        // place, so its line stays until it is dismissed.
        const stays = isFolder(before, from) && !parentOf(from)
        announceMove(undo, moveMessage(before, from, targetDir, landed), stays)
    }

    // A rename from a tree row or a note's title (renameUndo.ts). Taking the event tells them the tree has
    // it: the undo goes on this stack, so the toast's undo and the undo key are one and the same.
    const onRenamed = (e: Event) => {
        const { undo, links } = (e as CustomEvent<Renamed>).detail
        e.preventDefault()
        pushUndo(undo)
        if (linksSaid(links)) announceMove(undo.id, renameMessage(undo.from, undo.to, links), false)
    }
    window.addEventListener(RENAMED, onRenamed)
    onCleanup(() => window.removeEventListener(RENAMED, onRenamed))

    // ── Move to… ──────────────────────────────────────────────────────────────────────────────
    // What had focus when the menu was asked for, which closing the picker goes back to.
    let beforeMenu: HTMLElement | null = null
    let closePicker: (() => void) | undefined
    onCleanup(() => closePicker?.())

    function openMovePicker(paths: string[]) {
        const targets = moveTargets(files() ?? [], paths)
        const what = paths.length === 1 ? paths[0].split('/').pop()!.replace(NOTE_EXT_RE, '') : `${paths.length} items`
        const items = targets.map(t => ({ id: t.path, label: t.label, icon: 'Folder' }))
        const back = beforeMenu
        const inTree = !!back && !!rootEl?.contains(back)
        const focusBack = (path: string) => {
            if (back?.isConnected && back !== document.body) back.focus()
            else if (inTree) focusRow(rows().find(el => el.dataset.ftPath === path) ?? entryRow())
        }
        const move = async (targetDir: string) => {
            setSelected(new Set<string>())
            focusBack(paths[0])
            // one at a time: each has its own line and its own undo
            for (const from of paths) await moveIntoFrom(from, targetDir)
            // the row is a new one in its new folder, or its folder is shut
            const landed = joinPath(targetDir, paths[0].split('/').pop()!)
            if (inTree && !rootEl?.contains(document.activeElement))
                requestAnimationFrame(() => focusBack(landed))
        }
        closePicker?.()
        closePicker = mountModal(close => (
            <PaletteModal
                placeholder={`move ${what} to…`}
                emptyText="no folder of that name"
                items={items}
                onSelect={item => {
                    close()
                    void move(item.id)
                }}
                onClose={() => {
                    close()
                    focusBack(paths[0])
                }}
            />
        ))
    }

    /** Move `from` to `to` on disk, in the tree and in every open tab. Answers what became of the links in
     *  other notes, or false when it failed, with the tree and the tabs back as they were and a toast saying
     *  why. */
    async function movePath(from: string, to: string): Promise<MovedLinks | false> {
        // Refused before anything is retargeted: a tab open on the item already there stays on it.
        if (findNode(to)) {
            pushFailureToast(`Move failed: ${to} already exists`)
            return false
        }
        // Persist any unsaved edits and AWAIT it BEFORE moving: those of every open note, since the
        // move rewrites links in other notes too, and first of all those under `from` — or the editor's path-change cleanup stray-writes to the old path AFTER
        // the move, re-creating it as an orphan (B6). Must land before the dispatch below: that
        // event is what retargets the tab and triggers the Editor's path-change cleanup. ALSO
        // flush non-CodeMirror sidecar writers registered under `from` (chunk-1 review) — same
        // hazard, for PageInk's ink and CompanionFrontmatter's tags.
        try {
            await flushBeforeMove(from)
        } catch (e) {
            pushFailureToast(`Move failed: ${(e as Error).message}`, e)
            return false
        }
        optimisticRename(from, to) // instant; reverted via refresh() on failure
        if (parentOf(to)) setOpen(prev => new Set(prev).add(parentOf(to)))
        try {
            // Keeps any open tab pointing at the moved path (incl. files under a moved folder).
            let links: MovedLinks = { notes: [], left: [] }
            await moveOpen(from, to, async () => (links = await trackPending(() => api.move(from, to))))
            return links
        } catch (e) {
            await refetch()
            pushFailureToast(`Move failed: ${(e as Error).message}`, e)
            return false
        }
    }

    const onMoveInto = (e: Event) => {
        const d = (e as CustomEvent).detail as
            { from?: string; targetDir?: string } | undefined
        if (!d?.from) return
        void moveIntoFrom(d.from, d.targetDir ?? '')
    }
    window.addEventListener('bismuth-move-into', onMoveInto)
    onCleanup(() => window.removeEventListener('bismuth-move-into', onMoveInto))

    // NoteTitle's inline rename (editing the `# heading` at the top of a note, not a tree row) fires
    // this same `bismuth-moved` event but owns none of this file's optimistic-tree machinery, so
    // without a listener here the row stayed at its OLD path until the next SSE-gated refetch landed
    // — `child.path === props.activeFile` (Level, below) matched nothing in between, and the active-
    // file highlight vanished from every row for that whole gap. Re-applying `optimisticRename` here
    // is a harmless no-op for FileTree's OWN move/rename paths above (moveIntoFrom, EditableLabel's
    // commit) — they already called it before dispatching, and renameEntries only rewrites entries
    // still sitting at `from`.
    const onMoved = (e: Event) => {
        const { from, to, outside } = (e as CustomEvent<{ from: string; to: string; outside?: boolean }>).detail
        // Renamed outside the app: another file may already sit at the old name, so only disk knows the rows.
        if (outside) return void refetch()
        optimisticRename(from, to) // instant; the reconciling refetch still lands once settled
    }
    window.addEventListener('bismuth-moved', onMoved)
    onCleanup(() => window.removeEventListener('bismuth-moved', onMoved))

    // ── Keyboard navigation ───────────────────────────────────────────────────────────────────
    // The tree was previously nested <div>s with click handlers and nothing else: three Tab presses
    // from a fresh story landed on BODY, i.e. the vault's primary navigation was unreachable without
    // a mouse. The container is focused by click, never by Tab (rows are all tabindex=-1); arrows move a roving
    // focus between rows from here, which is the standard tree pattern and keeps Tab from walking
    // every file in the vault.
    //
    // Rows are addressed by `[role=treeitem]` and read back through `data-ft-*`. That is a DOM query
    // from inside a component, which CLAUDE.md normally forbids — but the ban is on matching CLASS
    // names (CSS Modules hash them, so the string silently matches nothing). Role and data
    // attributes are never hashed, and the rule names exactly this as the correct escape hatch when
    // a ref cannot reach. A ref genuinely cannot reach here: the rows are rendered by a recursive
    // <Level> whose depth is unbounded.
    let rootEl: HTMLDivElement | undefined
    const rows = () =>
        rootEl
            ? ([
                  ...rootEl.querySelectorAll('[role="treeitem"]'),
              ] as HTMLElement[])
            : []
    /** The row focus should land on when focus enters the tree: the open file, else the first row. */
    const entryRow = () => {
        const all = rows()
        return all.find(el => el.dataset.ftPath === props.activeFile) ?? all[0]
    }
    const focusRow = (el: HTMLElement | undefined) => {
        if (!el) return
        el.focus()
        // Keep the focused row on screen — without this, arrowing past the fold moves focus to a row
        // the user cannot see, which reads as the keys having stopped working.
        el.scrollIntoView({ block: 'nearest' })
    }
    const onTreeKeyDown = (e: KeyboardEvent) => {
        // THE RENAME BOX IS INSIDE THIS CONTAINER, so its keystrokes bubble here. Without this
        // guard the `i < 0` branch below read "activeElement is not one of my rows" as "focus is
        // still on the container" — because an <input> in a row is not a row — and moved focus to
        // one. That blurs the input, and the input commits on blur: typing a space in a filename
        // ended the rename mid-word. Space was just the most obvious of the set; Home, End and the
        // arrows were being taken from the caret the same way.
        if (isTypingTarget(e.target)) return
        const all = rows()
        if (!all.length) return
        const active = document.activeElement as HTMLElement | null
        const i = active ? all.indexOf(active) : -1
        // Focus is still on the container itself (the user just tabbed in): every key that means
        // "go somewhere" should first put focus on a real row.
        if (i < 0) {
            if (
                ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(
                    e.key,
                )
            ) {
                e.preventDefault()
                focusRow(entryRow())
            }
            return
        }
        const path = active!.dataset.ftPath
        const isFolder = active!.dataset.ftKind === 'folder'
        switch (e.key) {
            case 'ArrowDown':
                e.preventDefault()
                focusRow(all[Math.min(i + 1, all.length - 1)])
                break
            case 'ArrowUp':
                e.preventDefault()
                focusRow(all[Math.max(i - 1, 0)])
                break
            case 'Home':
                e.preventDefault()
                focusRow(all[0])
                break
            case 'End':
                e.preventDefault()
                focusRow(all[all.length - 1])
                break
            case 'ArrowRight':
                // Open a closed folder; step INTO an already-open one. On a file, do nothing rather
                // than swallowing the key.
                if (!isFolder || !path) return
                e.preventDefault()
                if (!open().has(path)) toggle(path)
                else focusRow(all[Math.min(i + 1, all.length - 1)])
                break
            case 'ArrowLeft':
                // Collapse an open folder; otherwise walk out to the parent row.
                if (!path) return
                e.preventDefault()
                if (isFolder && open().has(path)) toggle(path)
                else {
                    const parent = parentOf(path)
                    focusRow(all.find(el => el.dataset.ftPath === parent))
                }
                break
            case 'Enter':
            case ' ':
                // Reuse the row's own click path rather than duplicating open/toggle/selection
                // logic — those handlers already own multi-select, rename guards and system-folder
                // rules, and a second copy here would drift from them.
                e.preventDefault()
                active!.click()
                break
        }
    }

    // ── OS file drop onto the tree ───────────────────────────────────────────────────────────
    // Drop OS files (HTML5 `drop`, browser build) or native OS paths (`bismuth-native-drag`,
    // Tauri) directly onto the tree to create vault files in the folder under the cursor (or the
    // root). Routing/rejection is the pure `planTreeUploads` (fileTreeDrop.ts); this is just the
    // I/O around it — read bytes, convert HEIC, upload, refetch, toast, select the first created row.
    async function uploadDroppedEntries(
        targetDir: string,
        entries: { name: string; readBytes: () => Promise<ArrayBuffer> }[],
    ) {
        const plan = planTreeUploads(
            targetDir,
            entries.map(e => e.name),
        )
        const createdPaths: string[] = []
        const failed: string[] = []
        for (const a of plan.accepted) {
            // By INDEX, not by name — two dropped entries can share a basename (e.g. /a/photo.png
            // and /b/photo.png), and a name-keyed lookup would collapse both onto one entry,
            // silently dropping the other and uploading the survivor twice (chunk-1 review).
            const entry = entries[a.index]
            if (!entry) continue
            try {
                let bytes = await entry.readBytes()
                if (a.convertHeic) bytes = await api.convertHeic(bytes)
                createdPaths.push(await api.uploadAsset(a.target, bytes))
            } catch (e) {
                console.error('tree drop upload failed', a.name, e)
                recordError(`tree drop upload failed ${a.name}`, e)
                failed.push(a.name)
            }
        }
        if (createdPaths.length) await refetch()
        const skipped = [...plan.rejected, ...failed]
        const parts: string[] = []
        if (createdPaths.length)
            parts.push(
                `Added ${plural(createdPaths.length, 'file')}`,
            )
        if (skipped.length) parts.push(`skipped ${skipped.join(', ')}`)
        if (parts.length) pushToast(parts.join(' — '))
        if (createdPaths.length) setSelected(new Set([createdPaths[0]]))
    }

    /** Browser build: dropped `File`s carry only a basename (never a real filesystem path), so
     *  bytes come from `File.arrayBuffer()`. */
    const onlyOneDeck = (names: string[]) => {
        if (names.filter(isAnkiPackage).length > 1)
            pushToast('Anki decks import one at a time, so only the first was opened')
    }
    const uploadDroppedFiles = (targetDir: string, files: File[]) => {
        const deck = files.find(f => isAnkiPackage(f.name))
        if (deck)
            props.onImportAnki?.({
                source: { name: deck.name, bytes: () => deck.arrayBuffer() },
                into: targetDir,
            })
        onlyOneDeck(files.map(f => f.name))
        const rest = files.filter(f => !isAnkiPackage(f.name))
        if (!rest.length) return
        return uploadDroppedEntries(
            targetDir,
            rest.map(f => ({
                name: f.name,
                readBytes: () => f.arrayBuffer(),
            })),
        )
    }

    /** Tauri native drag: `paths` are REAL absolute on-disk paths (nativeDrop.ts), read via the fs
     *  plugin the same way Editor.tsx's `embedNativePaths` does — dynamically imported so the
     *  browser build never pulls it in. A path that fails to read is treated as skipped (folded
     *  into the toast) rather than aborting the rest of the drop. */
    async function uploadNativePaths(targetDir: string, dropped: string[]) {
        const deck = dropped.find(isAnkiPackage)
        if (deck)
            props.onImportAnki?.({
                source: { name: deck.split('/').pop() ?? deck, path: deck },
                into: targetDir,
            })
        onlyOneDeck(dropped)
        const paths = dropped.filter(p => !isAnkiPackage(p))
        if (!paths.length) return
        let readFile: (p: string) => Promise<Uint8Array>
        try {
            ;({ readFile } = await import('@tauri-apps/plugin-fs'))
        } catch (e) {
            pushFailureToast("Couldn't read dropped files — see console", e)
            console.error('fs plugin import failed', e)
            recordError('fs plugin import failed', e)
            return
        }
        await uploadDroppedEntries(
            targetDir,
            paths.map(p => ({
                name: p.split('/').pop() ?? p,
                readBytes: async () => {
                    const bytes = await readFile(p)
                    return bytes.buffer.slice(
                        bytes.byteOffset,
                        bytes.byteOffset + bytes.byteLength,
                    ) as ArrayBuffer
                },
            })),
        )
    }

    // Tauri intercepts the webview's own HTML5 `drop` for external OS files (nativeDrop.ts's
    // header explains why), so on desktop this window-level event is the ONLY signal for an OS
    // drop; the HTML5 handlers below remain the browser build's path (and still serve internal
    // drags there, which is fine — this component never starts one). `pointInDropRect` decides
    // whether the drag belongs to the TREE at all, exactly like Editor.tsx/Terminal.tsx's own
    // listeners; a hidden sidebar's 0×0 rect is never "inside" (see pointInDropRect's own doc).
    const onNativeDrag = (e: Event) => {
        const d = (e as CustomEvent<NativeDragDetail>).detail
        if (!rootEl) return
        const inside = pointInDropRect(rootEl.getBoundingClientRect(), d.x, d.y)
        if (d.type === 'drop') {
            setOsDropFolder(null)
            if (!inside || d.paths.length === 0) return
            const folder = folderAt(d.x, d.y)
            // Claim like every other surface, so a drop another surface already took (an overlay
            // above the sidebar, a chat) is never ALSO uploaded into the vault.
            if (folder === null || !claimNativeDrop(d)) return
            void uploadNativePaths(folder, d.paths)
            return
        }
        if (!inside) {
            setOsDropFolder(null)
            return
        }
        setOsDropFolder(folderAt(d.x, d.y))
    }
    window.addEventListener('bismuth-native-drag', onNativeDrag)
    onCleanup(() =>
        window.removeEventListener('bismuth-native-drag', onNativeDrag),
    )

    return (
        <div
            class={styles['ft-root']}
            data-drop-root="true"
            ref={el => {
                rootEl = el
                // Capture phase: a row's own pointerdown stops propagation (nested rows), so this
                // is the only place that sees every press before the drag controller takes over.
                el.addEventListener(
                    'pointerdown',
                    e => {
                        if (e.button !== 0) return
                        const sc = scrollParent(el)
                        if (sc) holdScrollDuringDrag(sc)
                    },
                    true,
                )
            }}
            role="tree"
            aria-label="Vault files"
            tabindex="-1"
            onKeyDown={onTreeKeyDown}
            onClick={e => {
                if (e.target === e.currentTarget && selected().size > 0)
                    setSelected(new Set<string>())
            }}
            // Browser build's OS-file drop: only claim the drag when it carries `Files` (an
            // internal sidebar drag never fires a native HTML5 drag at all — it's the pointer
            // controller in dnd/viewDrag, see FileTree's props doc above — so this never competes
            // with it). Resolved via the same `folderAt` elementFromPoint lookup the Tauri
            // native-drag path uses below, so the two drags share one folder-resolution rule.
            onDragOver={e => {
                if (!e.dataTransfer?.types?.includes('Files')) return
                e.preventDefault()
                setOsDropFolder(folderAt(e.clientX, e.clientY))
            }}
            onDragLeave={e => {
                if (
                    e.relatedTarget &&
                    rootEl?.contains(e.relatedTarget as Node)
                )
                    return
                setOsDropFolder(null)
            }}
            onDrop={e => {
                if (!e.dataTransfer?.types?.includes('Files')) return
                e.preventDefault()
                const folder = folderAt(e.clientX, e.clientY)
                setOsDropFolder(null)
                const files = [...(e.dataTransfer?.files ?? [])]
                if (folder !== null && files.length)
                    void uploadDroppedFiles(folder, files)
            }}
        >
            {/* Dropping on the vault root (the empty space below the last row) is a drop target
          too — the one drop cue every host shares, laid over `.ft-root`. */}
            <DropCue active={dropTargetFolder() === ''} />
            <Level
                node={treeRoot()}
                depth={0}
                ancestorsLast={[]}
                open={open()}
                toggle={toggle}
                onOpen={props.onOpen}
                activeFile={props.activeFile}
                onMenu={openMenuFor}
                editing={editing()}
                setEditing={setEditing}
                refresh={refetch}
                optimisticRename={optimisticRename}
                trackPending={trackPending}
                awaitCreate={awaitCreate}
                onSettled={(createPath, finalPath) => {
                    unnamed.delete(createPath)
                    renameSettle.report(createPath, finalPath)
                }}
                fresh={path => unnamed.has(path)}
                taken={path => !!findNode(path)}
                selected={selected()}
                onRowClick={onRowClick}
                startItemDrag={props.startItemDrag}
                dropHighlight={dropTargetFolder}
            />
            <Show when={menu()}>
                {m => (
                    <ContextMenu
                        x={m().x}
                        y={m().y}
                        items={m().items}
                        onClose={() => setMenu(null)}
                    />
                )}
            </Show>
            <Show when={iconPicker()}>
                {p => (
                    <IconPicker
                        title={`Set icon or emoji — ${p().node.name}`}
                        current={p().node.icon}
                        onPick={name => applyIcon(p().node, p().isDir, name)}
                        onClear={() => applyIcon(p().node, p().isDir, '')}
                        onClose={() => setIconPicker(null)}
                    />
                )}
            </Show>
        </div>
    )
}

// Smoothly slides a folder's children open/closed via the CSS grid-rows 0fr↔1fr trick
// (animates to content height with no measuring). `mounted` keeps the subtree in the DOM
// through the close animation; `expanded` drives the transition and is flipped a frame
// after mount so the very first open animates from 0 rather than snapping. Solid keeps
// `props.children` lazy, so a never-opened folder's subtree is never built.
function Level(props: {
    node: TreeNode
    depth: number
    /** `ancestorsLast[k]`: was the ancestor folder at depth `k` the last child of its parent? A last
     *  ancestor draws a blank connector column, not a `|` running under its `` `-- `` terminator. */
    ancestorsLast: boolean[]
    open: Set<string>
    toggle: (p: string) => void
    onOpen: (p: string) => void
    activeFile?: string | null
    onMenu: (node: TreeNode, e: MouseEvent) => void
    editing: string | null
    setEditing: (p: string | null) => void
    refresh: () => void
    optimisticRename: (from: string, to: string) => void
    trackPending: <T>(fn: () => Promise<T>) => Promise<T>
    awaitCreate: (path: string) => Promise<void>
    onSettled: (createPath: string, finalPath: string) => void
    taken: (path: string) => boolean
    fresh: (path: string) => boolean
    selected: Set<string>
    onRowClick: (node: TreeNode, e: MouseEvent) => boolean
    startItemDrag: (
        e: PointerEvent,
        kind: 'note' | 'folder',
        path: string,
        label: string,
    ) => void
    dropHighlight: () => string | null
}) {
    // Begin a pointer-drag of a row (unless it's being renamed or is a protected system node). The
    // native tap (open/toggle/select) stays on the row's onClick; a real drag swallows that click.
    const onRowPointerDown = (
        e: PointerEvent,
        node: TreeNode,
        kind: 'note' | 'folder',
        label: string,
    ) => {
        if (e.button !== 0) return
        if (props.editing === node.path) return
        if (node.isSystemFolder || node.path === SETTINGS_FILE) return
        // The rename input (when open) stops its own pointerdown from reaching here — see its
        // onPointerDown — so a press placing the caret can never be misread as a row-drag start.
        e.stopPropagation() // don't let a nested row's press bubble to an ancestor row
        props.startItemDrag(e, kind, node.path, label)
    }
    // MUST stay a memo, not a captured array. A Solid component body runs ONCE, so a plain
    // `const kids = sortedChildren(props.node)` freezes <For>'s list at whatever the first paint
    // had — every later tree change (a new note, a new folder, a delete) updates files() and
    // treeRoot() but never reaches the DOM, and the sidebar only "catches up" on next launch when
    // it re-seeds from the cached tree. That was github issue #8. Reading kids() inside the JSX
    // keeps `each` a call expression, so Solid wraps it in a getter and the list tracks props.node.
    // <For>'s (item, index) pair still needs the sibling count to know whether a row is the LAST
    // child (picks `|--` vs `` `-- `` in the connector prefix below — bismuth-design/ascii/README.md
    // "Components", ascii-tree.card.html); the connector string itself encodes indentation.
    const kids = createMemo(() => sortedChildren(props.node))
    const prefixFor = (i: number) =>
        treePrefix(props.depth, i === kids().length - 1, props.ancestorsLast)
    return (
        <For each={kids()}>
            {(child, i) => {
                return child.children ? (
                    <div>
                        <div
                            class={styles['ft-row']}
                            classList={{
                                [styles['system']]: !!child.isSystemFolder,
                                [styles['selected']]: props.selected.has(
                                    child.path,
                                ),
                            }}
                            data-drop-folder={
                                child.isSystemFolder ? undefined : child.path
                            }
                            // Tree semantics. `tabindex=-1` on every row is deliberate: the
                            // `role="tree"` container in FileTree (focused by click, never by Tab) is the only focus target, which moves focus in
                            // here on arrow keys (the standard roving pattern). Per-row tabindex=0
                            // would make Tab walk every file in the vault.
                            // `data-ft-*` rather than a class, because the container reads these
                            // back — CSS Modules hash class names to nothing, so a class-keyed
                            // lookup silently matches zero rows at runtime (CLAUDE.md's documented
                            // trap); attributes are never hashed.
                            role="treeitem"
                            tabindex="-1"
                            aria-expanded={props.open.has(child.path)}
                            aria-selected={props.selected.has(child.path)}
                            data-ft-path={child.path}
                            data-ft-kind="folder"
                            onPointerDown={e =>
                                onRowPointerDown(
                                    e,
                                    child,
                                    'folder',
                                    child.label ?? child.name,
                                )
                            }
                            onClick={e => {
                                if (props.editing === child.path) return
                                if (props.onRowClick(child, e)) return
                                props.toggle(child.path)
                            }}
                            onContextMenu={e => props.onMenu(child, e)}
                        >
                            <DropCue
                                active={props.dropHighlight() === child.path}
                                className={styles['ft-row-cue']}
                                edges={['top', 'bottom']}
                            />
                            <TreeBranch prefix={prefixFor(i())} />
                            {/* One glyph, not two: the folder icon's own shape IS the disclosure state (Folder "▸" /
                  FolderOpen "▾" — see icons/registry.ts), so there is no separate chevron icon here.
                  A bare ChevronRight/ChevronDown alongside it drew the same triangle twice. */}
                            <Icon
                                value={child.icon}
                                fallback={
                                    child.isSystemFolder
                                        ? 'Settings2'
                                        : props.open.has(child.path)
                                          ? 'FolderOpen'
                                          : 'Folder'
                                }
                                class={styles['ft-icon']}
                            />
                            <VisibilityBadge visibility={child.visibility} />
                            <Show
                                when={props.editing === child.path}
                                fallback={
                                    <Text as="span" inherit truncate>
                                        {child.label ?? child.name}
                                    </Text>
                                }
                            >
                                <EditableLabel
                                    node={child}
                                    isDir={true}
                                    setEditing={props.setEditing}
                                    refresh={props.refresh}
                                    optimisticRename={props.optimisticRename}
                                    trackPending={props.trackPending}
                                    awaitCreate={props.awaitCreate}
                                    onSettled={props.onSettled}
                                    taken={props.taken}
                                    fresh={props.fresh(child.path)}
                                />
                            </Show>
                        </div>
                        <Collapsible open={props.open.has(child.path)}>
                            <Level
                                node={child}
                                depth={props.depth + 1}
                                ancestorsLast={[
                                    ...props.ancestorsLast,
                                    i() === kids().length - 1,
                                ]}
                                open={props.open}
                                toggle={props.toggle}
                                onOpen={props.onOpen}
                                activeFile={props.activeFile}
                                onMenu={props.onMenu}
                                editing={props.editing}
                                setEditing={props.setEditing}
                                refresh={props.refresh}
                                optimisticRename={props.optimisticRename}
                                trackPending={props.trackPending}
                                awaitCreate={props.awaitCreate}
                                onSettled={props.onSettled}
                                taken={props.taken}
                                fresh={props.fresh}
                                selected={props.selected}
                                onRowClick={props.onRowClick}
                                startItemDrag={props.startItemDrag}
                                dropHighlight={props.dropHighlight}
                            />
                        </Collapsible>
                    </div>
                ) : (
                    <div
                        class={`${styles['ft-row']} file`}
                        classList={{
                            [styles['active']]: child.path === props.activeFile,
                            [styles['system']]: child.path === SETTINGS_FILE,
                            [styles['selected']]: props.selected.has(
                                child.path,
                            ),
                        }}
                        // See the folder row above for why role/tabindex/data-ft-* are shaped this
                        // way. `aria-current` (not just aria-selected) marks the OPEN file: a
                        // screen reader otherwise has no way to tell which note the editor is
                        // showing, since that was previously conveyed by colour alone.
                        role="treeitem"
                        tabindex="-1"
                        aria-selected={props.selected.has(child.path)}
                        aria-current={
                            child.path === props.activeFile ? 'true' : undefined
                        }
                        data-ft-path={child.path}
                        data-ft-kind="file"
                        onPointerDown={e =>
                            onRowPointerDown(
                                e,
                                child,
                                'note',
                                child.label ?? displayName(child.name),
                            )
                        }
                        onClick={e => {
                            if (props.editing === child.path) return
                            if (props.onRowClick(child, e)) return
                            props.onOpen(child.path)
                        }}
                        onContextMenu={e => props.onMenu(child, e)}
                    >
                        <TreeBranch prefix={prefixFor(i())} />
                        <Icon
                            value={child.icon}
                            fallback={
                                child.name.endsWith('.sheet')
                                    ? 'Table'
                                    : child.name.endsWith('.epub')
                                      ? 'BookOpen'
                                      : 'FileText'
                            }
                            class={styles['ft-icon']}
                        />
                        <VisibilityBadge visibility={child.visibility} />
                        <Show
                            when={props.editing === child.path}
                            fallback={
                                <Text as="span" inherit truncate>
                                    {child.label ?? displayName(child.name)}
                                </Text>
                            }
                        >
                            <EditableLabel
                                node={child}
                                isDir={false}
                                setEditing={props.setEditing}
                                refresh={props.refresh}
                                optimisticRename={props.optimisticRename}
                                trackPending={props.trackPending}
                                awaitCreate={props.awaitCreate}
                                onSettled={props.onSettled}
                                taken={props.taken}
                                fresh={props.fresh(child.path)}
                            />
                        </Show>
                    </div>
                )
            }}
        </For>
    )
}
