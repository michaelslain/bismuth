// The component catalogue: every component of the primitive folder, one line each, as the markdown
// committed at design/catalogue.md. A design composes these; the gate fails when the file is stale.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export const CATALOGUE_PATH = 'design/catalogue.md'
const COMPONENT = /^[A-Z][\w]*\.(tsx|jsx|vue|svelte|astro)$/
const NOT_ONE = /\.(stories|test|spec)\.\w+$/

function walk(dir, at = '') {
    let entries
    try {
        entries = readdirSync(join(dir, at), { withFileTypes: true })
    } catch {
        return []
    }
    const out = []
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue
        const rel = at ? `${at}/${e.name}` : e.name
        if (e.isDirectory()) out.push(...walk(dir, rel))
        else if (COMPONENT.test(e.name) && !NOT_ONE.test(e.name)) out.push(rel)
    }
    return out
}

/** The first comment line that says something, past a bare path header. */
export function saidOf(text) {
    const said = [...text.matchAll(/^\s*(?:\/\/|\*|\/\*\*?|<!--)\s*(.+)$/gm)]
        .map(m => m[1].replace(/(\*\/|-->)\s*$/, '').replace(/^(\/\/|\*)\s*/, '').trim())
        .find(l => l.length > 12 && !/^[\w/.-]+\.\w+$/.test(l) && !/^(app|src)\//.test(l))
    return (said ?? '').slice(0, 140)
}

/** The catalogue of `dir` (repo-relative) as markdown, or null when it holds no component. */
export function catalogue(root, dir) {
    const files = walk(join(root, dir))
    if (!files.length) return null
    const lines = [
        '# Component catalogue',
        '',
        `Every component in \`${dir}\`, with the first line of its own comment. Written by the design-system`,
        "gate's `--catalogue`, never by hand: to change a line, change that component's comment. A design is",
        'composed from these; a part it needs and cannot find here is added to the folder, with a story, first.',
    ]
    let folder = null
    for (const f of files) {
        const at = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''
        if (at !== folder) lines.push('', `## ${at ? `${dir}/${at}` : dir}`, '')
        folder = at
        const name = f.slice(f.lastIndexOf('/') + 1).replace(/\.\w+$/, '')
        const said = saidOf(readFileSync(join(root, dir, f), 'utf8'))
        lines.push(said ? `- \`${name}\`: ${said}` : `- \`${name}\``)
    }
    return lines.join('\n') + '\n'
}
