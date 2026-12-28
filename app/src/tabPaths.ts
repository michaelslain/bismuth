// app/src/tabPaths.ts
// What a rename, move or delete does to every stored reference to a path: open pane trees, each
// pane's Back/Forward history and the reopen stack. Pure (no Solid, no DOM).
import { ANNOTATE_PREFIX, EXPORT_PREFIX } from './tabIds'
import { isUnder } from './fileTreeOps'
import { pruneMissing, resolveFocus, type PaneNode } from './panes'
import type { ClosedEntry } from './closedStack'

export type NavHistory = { stack: string[]; idx: number }

/** Content ids that are a prefix followed by a file path. */
const PATH_PREFIXES = [EXPORT_PREFIX, ANNOTATE_PREFIX]

const splitContent = (c: string): [string, string] => {
    const prefix = PATH_PREFIXES.find(p => c.startsWith(p)) ?? ''
    return [prefix, c.slice(prefix.length)]
}

/** Whether `content` shows `path`, or a file beneath it when it is a folder. */
export function showsPath(content: string, path: string): boolean {
    const [, file] = splitContent(content)
    return isUnder(file, path)
}

export function remapContent(content: string, from: string, to: string): string {
    if (!showsPath(content, from)) return content
    const [prefix, file] = splitContent(content)
    return prefix + to + file.slice(from.length)
}

export function remapTree(node: PaneNode, from: string, to: string): PaneNode {
    if (node.kind === 'leaf') {
        const content = remapContent(node.content, from, to)
        return content === node.content ? node : { ...node, content }
    }
    const a = remapTree(node.a, from, to)
    const b = remapTree(node.b, from, to)
    return a === node.a && b === node.b ? node : { ...node, a, b }
}

export function remapHistory(h: NavHistory, from: string, to: string): NavHistory {
    return { stack: h.stack.map(c => remapContent(c, from, to)), idx: h.idx }
}

/** The history without `path`, its position kept on the same entry. Null when nothing is left. */
export function pruneHistory(h: NavHistory, path: string): NavHistory | null {
    const stack: string[] = []
    let idx = 0
    h.stack.forEach((c, i) => {
        if (showsPath(c, path)) return
        if (stack[stack.length - 1] !== c) stack.push(c)
        if (i <= h.idx) idx = stack.length - 1
    })
    return stack.length ? { stack, idx } : null
}

export function remapClosedEntry(e: ClosedEntry, from: string, to: string): ClosedEntry {
    if (e.kind === 'pane') {
        const content = remapContent(e.leaf.content, from, to)
        return content === e.leaf.content ? e : { ...e, leaf: { ...e.leaf, content } }
    }
    const root = remapTree(e.tab.root, from, to)
    return root === e.tab.root ? e : { ...e, tab: { ...e.tab, root } }
}

/** The entry without the panes showing `path`. Null when it has none left to reopen. */
export function pruneClosedEntry(e: ClosedEntry, path: string): ClosedEntry | null {
    if (e.kind === 'pane') return showsPath(e.leaf.content, path) ? null : e
    const root = pruneMissing(e.tab.root, c => !showsPath(c, path))
    if (!root) return null
    if (root === e.tab.root) return e
    return { ...e, tab: { ...e.tab, root, focusId: resolveFocus(root, e.tab.focusId) } }
}
