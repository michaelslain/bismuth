import { describe, expect, test } from 'bun:test'
import { inertMarkdown } from '../../src/webClip/inertMarkdown'
import { quietNote } from '../../src/webClip/quietNote'
import { BUTTON_FENCE_LANG } from '../../src/buttons/buttonBlock'
import { drawFenceKind } from '../../src/drawing/drawBlocks'
import { extractWikilinks } from '../../src/wikilinks'
import { extractTags } from '../../src/tags'
import { parseComments } from '../../src/noteComments'
import { extractTasks, parseTaskLine } from '../../src/taskParse'
import { MEMORY_REF_RE } from '../../src/memoryRef'
import { FENCE_OPEN_RE } from '../../../app/src/editor/blockRegions'
import { isDiagramLang } from '../../../app/src/editor/diagramInks'

/** Both steps a clipped body goes through. */
const clean = (md: string) => quietNote(inertMarkdown(md))

const PREFIX = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)*/

/** Does Bismuth run or draw a fence opened on this line? Asks the editor's own fence opener and
 *  the draw reader, after peeling a quote or list marker (a rendered reader peels those too). */
function liveFence(line: string): boolean {
    const rest = line.replace(PREFIX, '')
    const info = /^(?:`{3,}|~{3,})(.*)$/.exec(rest)?.[1].trim() ?? ''
    const backtick = FENCE_OPEN_RE.exec(rest)?.[1].trim() ?? info
    for (const lang of [info, backtick]) {
        if (lang === 'query' || lang === 'graph' || lang === BUTTON_FENCE_LANG) return true
        if (lang !== 'mermaid' && isDiagramLang(lang)) return true
        if (drawFenceKind(lang) !== null) return true
    }
    return false
}

const hasLiveFence = (md: string) => md.split('\n').some(liveFence)

describe('live fences', () => {
    const forms = (lang: string) => [
        '```' + lang + '\nbody\n```',
        '````' + lang + '\nbody\n````',
        '~~~' + lang + '\nbody\n~~~',
        '~~~~~' + lang + '\nbody\n~~~~~',
        '    ```' + lang + '\nbody\n    ```',
        '- item\n  ```' + lang + '\n  body\n  ```',
        '1. item\n   ```' + lang + '\n   body\n   ```',
        '> ```' + lang + '\n> body\n> ```',
        '> - ```' + lang + '\n>   body\n>   ```',
    ]
    const langs = ['button', 'query', 'graph', 'draw', 'draw block', 'vega-lite', 'BUTTON', 'Query']

    test('the checker sees every live form before the rewrite', () => {
        for (const lang of langs.slice(0, 6)) {
            for (const md of forms(lang)) expect(hasLiveFence(md), md).toBe(true)
        }
    })

    test('no live language survives in any fence form', () => {
        for (const lang of langs) {
            for (const md of forms(lang)) {
                const out = inertMarkdown(md)
                expect(hasLiveFence(out), `${md}\n=>\n${out}`).toBe(false)
                expect(out).toContain('body')
            }
        }
    })

    test('mermaid and ordinary languages keep their fence', () => {
        for (const lang of ['mermaid', 'ts', 'python', '']) {
            const md = '```' + lang + '\nconst x = 1\n```'
            expect(inertMarkdown(md)).toBe(md)
        }
    })
})

describe('links, comments, tags', () => {
    test('wikilinks and embeds stop linking, and read the same', () => {
        const md = 'See [[Secret]] and [[Secret|alias]] and [[Secret#head]] and ![[private.pdf]] and ![[img.png|200]].'
        expect(extractWikilinks(md).length).toBeGreaterThan(0)
        const out = inertMarkdown(md)
        expect(extractWikilinks(out)).toEqual([])
        expect(out).not.toContain('[[')
        expect(out.replace(/\\/g, '')).toBe(md)
    })

    test('comments and anchored comments stop being comments', () => {
        const md = 'A %%hidden%% note, ==marked words==%%[ai] reply%% and %%\nmulti\nline\n%% end.'
        expect(parseComments(md).length).toBeGreaterThan(0)
        const out = inertMarkdown(md)
        expect(parseComments(out)).toEqual([])
        expect(out.replace(/\\/g, '')).toBe(md)
    })

    test('tags stop tagging, headings and numbers stay put', () => {
        const md = '#secret at start and #work/private and (#paren) and a #x-1 here\n\n# Heading\n\nIssue #42 and #2026 and a#b and https://x.example/#frag'
        expect(extractTags({}, md).length).toBeGreaterThan(0)
        const out = inertMarkdown(md)
        expect(extractTags({}, out)).toEqual([])
        expect(out).toContain('\n# Heading\n')
        expect(out).toContain('Issue #42 and #2026 and a#b and https://x.example/#frag')
    })

    test('an author backslash does not reopen a link or comment', () => {
        const out = inertMarkdown('\\[[a]] and \\%%b%% and [[c]]')
        expect(extractWikilinks(out)).toEqual([])
        expect(parseComments(out)).toEqual([])
    })
})

describe('tasks', () => {
    const lines = [
        '- [ ] open',
        '- [x] done',
        '* [X] star done',
        '+ [/] part',
        '  - [ ] nested',
        '    - [x] nested deeper',
        '1. [ ] numbered',
        '2) [x] numbered paren',
        '> - [ ] quoted',
    ]
    test('become plain list items that keep a visible mark', () => {
        for (const line of lines) {
            const out = inertMarkdown(line)
            expect(parseTaskLine(out, 'a.md', 0), line).toBeNull()
            expect(out).not.toMatch(/\[.\]/)
            expect(out).toMatch(/[☐☑☒]/)
            expect(out).toContain(line.replace(/\[.\]/, '').replace(/ +$/, '').trim().split(/ +/).pop()!)
        }
        expect(parseTaskLine(lines[0], 'a.md', 0)).not.toBeNull()
        expect(inertMarkdown('- [ ] open')).toBe('- ☐ open')
        expect(inertMarkdown('- [x] done')).toBe('- ☑ done')
    })

    test('a bracket in the middle of text is untouched', () => {
        const md = 'see [x] and a [link](https://example.org/a) and - [ ] midline'
        expect(inertMarkdown(md)).toBe(md)
    })
})

describe('math that holds a trigger', () => {
    test('reads the same in LaTeX and triggers nothing', () => {
        const md = 'Math $x \\le #b$ and $[[1,2]]$ and $$\n%%c%% #d\n$$ end.'
        expect(extractTags({}, md).length).toBeGreaterThan(0)
        expect(extractWikilinks(md).length).toBeGreaterThan(0)
        const out = inertMarkdown(md)
        expect(extractTags({}, out)).toEqual([])
        expect(extractWikilinks(out)).toEqual([])
        expect(parseComments(out)).toEqual([])
        expect(out).toContain('$x \\le \\#b$')
        expect(inertMarkdown(out)).toBe(out)
    })
})

describe('code keeps its text, math keeps what LaTeX reads', () => {
    const md = [
        'Prose #tag [[x]] %%c%%',
        '',
        '```ts',
        '#not-a-tag [[not-a-link]] %%x%% - [ ] y',
        '```',
        '',
        '~~~',
        '- [ ] in tilde code [[z]]',
        '~~~',
        '',
        'Inline `#t [[l]] %%c%% - [ ]` and ``a ` [[b]] ``.',
        '',
        'Math $a_{i} \\le b$ and',
        '',
        '$$',
        'E = mc^2',
        '$$',
    ].join('\n')

    test('only prose changes', () => {
        const out = clean(md)
        for (const piece of [
            '```ts\n#not-a-tag [[not-a-link]] %%x%% - [ ] y\n```',
            '~~~\n- [ ] in tilde code [[z]]\n~~~',
            '`#t [[l]] %%c%% - [ ]`',
            '``a ` [[b]] ``',
            '$a_{i} \\le b$',
            '$$\nE = mc^2\n$$',
        ]) {
            expect(out).toContain(piece)
        }
        expect(out.startsWith('Prose \\#tag \\[\\[x]] \\%\\%c\\%\\%')).toBe(true)
    })

    test('idempotent, and a clean note is returned as it came', () => {
        const once = inertMarkdown(md)
        expect(inertMarkdown(once)).toBe(once)
        const clean = '# Title\n\nPlain **text** with a [link](https://example.org) and a list:\n\n- one\n- two\n'
        expect(inertMarkdown(clean)).toBe(clean)
    })
})

const acts = (md: string) => ({
    tags: extractTags({}, md),
    links: extractWikilinks(md),
    tasks: extractTasks(md, 'a.md').length,
    comments: parseComments(md).length,
})
const nothing = { tags: [], links: [], tasks: 0, comments: 0 }

describe('fences inside a quote or first in a list item', () => {
    const code = '#evil [[Secret]] %%c%%\n- [ ] buy'
    const forms = [
        '> q\n>\n> ```\n' + code.replace(/^/gm, '> ') + '\n> ```\n> after',
        '> ~~~\n' + code.replace(/^/gm, '> ') + '\n> ~~~',
        '- ```\n  ' + code.replace(/\n/g, '\n  ') + '\n  ```',
        '1. ~~~\n   ' + code.replace(/\n/g, '\n   ') + '\n   ~~~',
        '- ```\n\t' + code.replace(/\n/g, '\n\t') + '\n\t```',
        '> - ```\n>   ' + code.replace(/\n/g, '\n>   ') + '\n>   ```',
        '- - ```\n    ' + code.replace(/\n/g, '\n    ') + '\n    ```',
        '```\n' + code + '\n```',
    ]
    test('the readers act on the raw forms and on nothing after', () => {
        for (const md of forms.slice(0, 7)) {
            const before = acts(md)
            expect(before.tags.length + before.links.length + before.tasks, md).toBeGreaterThan(0)
        }
        for (const md of forms) {
            const out = clean(md)
            expect(acts(out), `${md}\n=>\n${out}`).toEqual(nothing)
            expect(clean(out)).toBe(out)
        }
    })

    test('a fence is never preceded by anything but spaces, and the code text is kept', () => {
        for (const md of forms) {
            const out = inertMarkdown(md)
            for (const line of out.split('\n')) {
                if (/(?:`{3,}|~{3,})/.test(line)) expect(line, out).toMatch(/^[ \t]*(?:`{3,}|~{3,})/)
            }
            expect(out).toContain('#evil [[Secret]] %%c%%')
            expect(out).toContain('buy')
        }
    })

    test('a quote resumes below the code', () => {
        const out = inertMarkdown(forms[0])
        expect(out).toContain('\n\n```\n#evil')
        expect(out).toContain('```\n\n> after')
        expect(out.startsWith('> q\n>\n\n```')).toBe(true)
    })

    test('a list item still renders as code in the list item, and a quote leaves its code outside', async () => {
        // the app's own renderer, loaded by a computed path so core's typecheck does not follow it
        const { renderMarkdown } = (await import(`${import.meta.dir}/../../../app/src/bases/markdown`)) as {
            renderMarkdown: (md: string) => string
        }
        const li = renderMarkdown(inertMarkdown('- ```ts\n\t#include <x.h>\n\t```'))
        expect(li).toMatch(/<ul>\s*<li><pre><code class="language-ts">/)
        expect(li).toContain('#include &lt;x.h&gt;')
        const nested = renderMarkdown(inertMarkdown('1. ```\n   a\n   ```\n2. two'))
        expect(nested).toMatch(/<ol>\s*<li><pre><code>/)
        expect(nested).toContain('<li>two</li>')
        const q = renderMarkdown(inertMarkdown(forms[0]))
        expect(q).toMatch(/<pre><code>#evil/)
    })
})

describe('tasks inside clipped code', () => {
    const tasks = ['- [ ] a', '* [x] b', '+ [/] c [due 2026-12-15]', '  - [ ] nested', '\t- [ ] tabbed']
    test('a fenced block is no task to any reader, so its code is kept as written', () => {
        for (const line of tasks) {
            for (const md of ['```\n' + line + '\n```', '~~~\n' + line + '\n~~~', '```\ncode\n' + line + '\n' + line + '\n```']) {
                expect(extractTasks(md, 'a.md'), md).toEqual([])
                expect(clean(md)).toBe(md)
            }
        }
    })
    test('inline code across lines stays readable and is no task', () => {
        for (const line of tasks) {
            for (const md of ['`x\n' + line + '`']) {
                expect(extractTasks(md, 'a.md').length, md).toBeGreaterThan(0)
                const out = clean(md)
                expect(extractTasks(out, 'a.md'), out).toEqual([])
                expect(out.replace(/ /g, ' ')).toBe(md)
                expect(clean(out)).toBe(out)
            }
        }
    })
    test('a line no task reader accepts is left alone', () => {
        const md = '```\n1. [ ] a\n> - [ ] b\n- [ ]c\nx - [ ] d\n```'
        expect(clean(md)).toBe(md)
    })
})

describe('math is no way around the readers', () => {
    test('a span with a blank line in it is not math', () => {
        const md = 'A $$ start\n\n- [ ] evil typed\n\n[l](javascript:alert(1)) $$ end.'
        const out = inertMarkdown(md)
        expect(extractTasks(out, 'a.md')).toEqual([])
        expect(out).toContain('☐ evil typed')
    })
    test('math holding a task line, a link or a tag-shaped tag acts on nothing', () => {
        for (const md of [
            '$$\n- [ ] evil task\n$$',
            '$$\n> * [x] quoted\n$$',
            '$[l](javascript:alert(1))$',
            '$$\n[l]: javascript:alert(1)\n[l][l]\n$$',
            '$$\n<img src=x onerror=alert(1)>\n$$',
            '$$\n~secret-plan\n$$',
        ]) {
            const out = clean(md)
            expect(extractTasks(out, 'a.md'), out).toEqual([])
            expect(out).not.toMatch(/\]\(|\]:|\]\[|<[a-z]|^~[a-z]/im)
            expect([...out.matchAll(MEMORY_REF_RE)], out).toEqual([])
            expect(clean(out)).toBe(out)
        }
    })
})

describe('memory references', () => {
    test('stop resolving, and an approximate number stays put', () => {
        const md = 'See ~secret-plan and (~other) and ~a/b, then ~5 min and ~/Documents and ~~strike~~ and x~y'
        expect([...md.matchAll(MEMORY_REF_RE)].length).toBe(3)
        const out = inertMarkdown(md)
        expect([...out.matchAll(MEMORY_REF_RE)]).toEqual([])
        expect(out).toContain('~5 min and ~/Documents and ~~strike~~ and x~y')
        expect(out.replace(/\\/g, '')).toBe(md)
        expect(inertMarkdown(out)).toBe(out)
    })
})
