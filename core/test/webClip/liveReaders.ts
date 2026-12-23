import { fenceReader } from '../../../app/src/editor/fences'
import { isDiagramLang } from '../../../app/src/editor/diagramInks'
import { findQueryFences } from '../../src/bases/migrateQueries'
import { BUTTON_FENCE_LANG, scanButtonFences } from '../../src/buttons/buttonBlock'
import { drawFenceKind, scanDrawBlocks } from '../../src/drawing/drawBlocks'
import { extractEmbeds } from '../../src/embeds'
import { MEMORY_REF_RE } from '../../src/memoryRef'
import { parseComments } from '../../src/noteComments'
import { extractTags } from '../../src/tags'
import { extractTasks } from '../../src/taskParse'
import { extractWikilinks, stripCode } from '../../src/wikilinks'

/** The languages of the fences the editor would run or draw, read the way its block pass reads. */
function editorFences(note: string): string[] {
    const read = fenceReader()
    const out: string[] = []
    for (const line of note.split('\n')) {
        if (read(line) !== 'open') continue
        const lang = line.trim().replace(/^(`+|~+)/, '').trim()
        const live = lang === 'query' || lang === 'graph' || lang === BUTTON_FENCE_LANG || drawFenceKind(lang) !== null
        if (live || (lang !== 'mermaid' && isDiagramLang(lang))) out.push(lang)
    }
    return out
}

/** Everything Bismuth's real readers would act on in a whole note file, one line each. */
export function liveThings(note: string): string[] {
    const lineStart = (lang: string) => new RegExp(`^\`\`\`${lang}[ \\t]*\\n`, 'm').test(note)
    return [
        ...extractTags({}, note).map(t => `tag ${t}`),
        ...extractWikilinks(note).map(t => `link ${t}`),
        ...extractEmbeds(note).map(t => `embed ${t}`),
        ...extractTasks(note, 'a.md').map(t => `task ${t.raw}`),
        ...parseComments(note).map(c => `comment ${note.slice(c.from, c.to)}`),
        ...[...stripCode(note).matchAll(MEMORY_REF_RE)].map(m => `memory ${m[2]}`),
        ...scanButtonFences(note).map(f => `button ${f.body}`),
        ...scanDrawBlocks(note).map(b => `draw on line ${b.fromLine}`),
        ...findQueryFences(note).map(f => `query ${f.body}`),
        ...editorFences(note).map(l => `editor fence ${l}`),
        ...['query', 'graph'].filter(lineStart).map(l => `fence ${l}`),
    ]
}
