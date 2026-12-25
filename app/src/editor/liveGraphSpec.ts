// app/src/editor/liveGraphSpec.ts
// Reads a ```live-graph fence's body: one `key: value` a line, every key optional. Pure, so it
// runs under `bun test`.
import { splitWikilinkInner } from '../../../core/src/wikilinkParts'
import { noteId } from '../../../core/src/pathUtils'
import { readPartOptions, unquoted } from '../../../core/src/bases/partOptions'
import type { GraphData } from '../../../core/src/graph'
import type { GraphMode } from '../commands'

export const LIVE_GRAPH_LANG = 'live-graph'

export const LIVE_GRAPH_SHOW: Record<string, GraphMode> = {
    notes: '2nd',
    memory: '3rd',
    both: 'both',
}

const HEIGHT = 320
const MIN_HEIGHT = 120
const KEYS = ['show', 'around', 'height', 'title', 'frame']

export type LiveGraphSpec = {
    mode: GraphMode
    /** The note the graph is narrowed to, as written: a name or a path, without `.md`. */
    around?: string
    /** Pixels. */
    height: number
    title?: string
    frame: boolean
    /** What is wrong with the block, said in its place. */
    error?: string
}

/** `hostPath` is the note the block stands in, which `around: this` means. */
export function readLiveGraph(body: string, hostPath: string | null): LiveGraphSpec {
    const raw: Record<string, string> = {}
    const errors: string[] = []
    for (const line of body.split('\n')) {
        if (!line.trim()) continue
        const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line)
        if (!m || !KEYS.includes(m[1]!)) errors.push(`${line.trim()}: not one of ${KEYS.join(', ')}`)
        else if (m[2]) raw[m[1]!] = unquoted(m[2])
    }
    const mode = LIVE_GRAPH_SHOW[raw.show ?? 'notes']
    if (!mode) errors.push(`show: ${raw.show} is not one of ${Object.keys(LIVE_GRAPH_SHOW).join(', ')}`)
    const height = raw.height === undefined ? HEIGHT : Number(raw.height.replace(/px$/, ''))
    if (!Number.isFinite(height)) errors.push(`height: ${raw.height} is not a number of pixels`)

    let around: string | undefined
    if (raw.around === 'this') {
        if (hostPath) around = noteId(hostPath)
    } else if (raw.around) {
        const link = /^!?\[\[([^\]]*)\]\]$/.exec(raw.around)
        around = noteId(link ? splitWikilinkInner(link[1]!).target : raw.around)
    }
    const { title, frame } = readPartOptions(raw)
    return {
        mode: mode ?? '2nd',
        ...(around ? { around } : {}),
        height: Number.isFinite(height) ? Math.max(MIN_HEIGHT, height) : HEIGHT,
        ...(title ? { title } : {}),
        frame: frame ?? false,
        ...(errors.length ? { error: errors[0] } : {}),
    }
}

/** The graph id of the note `target` names, by path or by name alone, in any case. */
export function findNote(graph: GraphData, target: string): string | undefined {
    const want = target.toLowerCase()
    const notes = graph.nodes.filter(n => n.kind === 'note')
    return (
        notes.find(n => n.id.toLowerCase() === want) ??
        notes.find(n => n.id.toLowerCase().split('/').pop() === want)
    )?.id
}
