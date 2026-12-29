import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { checkPage } from '../src/pageCheck'
import { runCli } from './visibilityLeak'

const DOCS = join(import.meta.dir, '..', '..', 'docs', 'editor')

const LOG = '{"type":"base","view":"table","x":"date","y":"pages"}\n{"date":"2026-03-02","pages":24}\n'
const CAL = '{"type":"base","view":"calendar"}\n{"id":"a","title":"exam","date":"2026-03-02"}\n'
const vault = makeVault({
    '.settings': '',
    'Log.base.jsonl': LOG,
    'Cal.base.jsonl': CAL,
    'Jobs.base.jsonl': '{"type":"base","mode":"tasks","view":"bar","x":"status"}\n{"description":"a"}\n',
    'Old.md': '---\ntype: base\nview: table\n---\n',
    'Sub/Friend.md': '# Friend\n\n- [ ] call\n',
    'pics/a.png': 'x',
    'Page.md': '',
})

const check = (...lines: string[]) => checkPage(vault, 'Page.md', lines.join('\n'))
/** Each error as `line part: message`. */
const errors = async (...lines: string[]) =>
    (await check(...lines)).errors.map(e => `${e.line} ${e.part}: ${e.message}`)
const block = (lang: string, ...body: string[]) => [`\`\`\`${lang}`, ...body, '```']

/** The bases and the page a guide tells its reader to save, so a guide cannot teach a broken page. */
function exampleOf(doc: string, names: string[]): { files: Record<string, string>; page: string } {
    const text = readFileSync(join(DOCS, doc), 'utf-8')
    const bases = [...text.matchAll(/^```json\n(\{"type":"base"[\s\S]*?)^```$/gm)].map(m => m[1]!)
    expect(bases.length).toBe(names.length)
    return {
        files: Object.fromEntries(names.map((n, i) => [`${n}.base.jsonl`, bases[i]!])),
        page: /^````markdown\n(---\n[\s\S]*?)^````$/m.exec(text)![1]!,
    }
}

test.each([
    ['page-authoring.md', ['Reading Log'], 4],
    ['page-parts.md', ['Reading Log', 'Choir Parts', 'Programme'], 9],
] as const)('the page %s teaches has nothing wrong in it', async (doc, names, parts) => {
    const { files, page } = exampleOf(doc, [...names])
    const root = makeVault({ '.settings': '', ...files, 'Reading.md': page })
    expect(await checkPage(root, 'Reading.md', page)).toEqual({ parts, errors: [], warnings: [] })
})

test('an ordinary note is no page and has nothing wrong', async () => {
    expect(
        await check('# Plan', '', 'the columns here, `<!-- column 2 -->`, [[Not written yet]]', '', ...block('ts', 'const a = 1'), '', '````markdown', '```base', '```', '````'),
    ).toEqual({ parts: 0, errors: [], warnings: [] })
})

test('names each broken part with its own line of the note', async () => {
    expect(await errors('---', 'tags: [a]', 'page-width: big', '---', 'hi')).toEqual([
        '3 page-width: big is not wide, full or a number of pixels, so the note keeps its ordinary width',
    ])
    expect(await errors('a', ...block('query', 'of: [[Nope]]', '', 'lat: date'))).toEqual([
        '3 query: of: no base called Nope',
        '5 query: lat: is not read in a block, set it in the base',
    ])
    expect(await errors(...block('query', '', 'of: [[Log]]', 'view: bar', 'max: goal'))).toEqual(['5 query: max: no row has "goal"'])
    expect(await errors(...block('query', 'of: [[Log]]', 'days: 3'))).toEqual(['3 query: days: [[Log]] is not a calendar'])
    expect(await errors(...block('query', 'of: [[Cal]]', 'days: 3'))).toEqual([])
    expect(await errors(...block('query', 'tasks: not done', 'from: [[Nope]]'))).toEqual(['3 query: from: no base called Nope'])
    expect((await errors('', ...block('query', 'source: notes', 'view: cardz')))[0]).toContain('"cardz" is not a valid view type')
    expect(await errors(...block('live-graph', 'around: [[Nope]]', 'frame: maybe'))).toEqual([
        '2 live-graph: frame: maybe is not true or false',
        '2 live-graph: around: there is no note called Nope',
    ])
    expect(await errors(...block('live-graph', 'around: [[Friend]]'))).toEqual([])
    expect(await errors(...block('button', 'label: go', 'command: no-such'))).toEqual(['2 button: unknown command no-such'])
    expect((await errors(...block('graph', 'a -> b', 'a -> ')))[0]).toStartWith('3 graph: ')
    expect((await errors(...block('vega-lite', '{"data":{"base":"[[Nope]]"},"mark":"bar"}')))[0]).toContain('no base called Nope')
    expect(await errors('![[Friend]] ![[gone.png]]', '![[Log]] ![[Old]]', '![[Nope|300]] ![[Page]] ![[ink.draw]]')).toEqual([
        '1 embed: there is no file called gone.png',
        '3 embed: there is no note called Nope',
        '3 embed: this is the page itself, which cannot be shown inside itself',
        '3 embed: ink.draw cannot be shown inside a note',
    ])
    expect(await errors('## Goals', 'Swim.', '![[Page#Goals]]', '## Again', '![[Page#Goals]]', '![[Page#Nope]] ![[Page#^b1]]')).toEqual([
        '3 embed: this is the section itself, which cannot be shown inside itself',
        '6 embed: there is no section called Nope in Page',
        '6 embed: there is no block marked ^b1 in Page',
    ])
    expect((await errors('<button>go</button>'))[0]).toStartWith('1 html: <button> does nothing here')
})

test('a part that draws is never named', async () => {
    const clean = async (...lines: string[]) => expect(await errors(...lines), lines.join('\n')).toEqual([])
    // A stored task row has the status the app gives it.
    await clean(...block('query', 'of: [[Jobs]]'))
    // A count reads no y, and a new heatmap has none yet.
    await clean(...block('query', 'source: base', 'ref: "[[Log]]"', 'view: bar', 'y: nope', 'aggregate: count'))
    await clean(...block('query', 'source: base', 'ref: "[[Log]]"', 'view: heatmap', 'y: slept'))
    await clean(...block('query', 'of: [[Log]]', 'view: calendar', 'days: 3'))
    await clean(...block('query', 'source: tasks', 'where: status == "todo"'))
    await clean('  ```button', '  label: a', '  command: open-inbox', '  ```')
    await clean('~~~button', 'label: a', 'command: open-inbox', '~~~')
    await clean('<!-- columns 2:1 -->', 'a', '<!-- column -->', 'b', '<!-- column -->', 'c', '<!-- /columns -->')
    await clean('![[old/a.png|200]] ![[Friend#Friend]] ![[#Part]] ![[{{date}}]]')
})

test('text that is not the page is not read as it', async () => {
    expect(
        await check(
            'write `![[Log]]` or `<button>` here', '<!-- <button>old</button> ![[gone.png]] -->', '<!--', '<iframe src="x">', '<style>', '-->',
            'a word %%try <button> and ![[gone.png]] here%%', '%% <!-- column 2 --> %%', '%%', '<!-- columns 1fr -->', '%%',
            '> ```html', '> <button>x</button>', '> <!-- column 2 -->', '> ```', '<!-- the column order matters -->',
        ),
    ).toEqual({ parts: 0, errors: [], warnings: [] })
})

test('a callout draws its diagrams, and inline fence marks hide nothing under them', async () => {
    expect(await errors('> [!note] Plot', '> ```vega-lite', '> {}', '> ```', '', '<!--', '> ```query', '> ```', '-->')).toEqual([])
    expect(await errors('> intro', '> [!note]', '> ```mermaid', '> a', '> ```')).toEqual([])
    expect(await errors('> [!note] A', '> ```query', '> of: [[Log]]', '> ```')).toEqual(['2 query: shows as code inside a quote, move it out'])
    expect((await errors('```ls``` lists files.', '<button>go</button>'))[0]).toStartWith('2 html: ')
})

test('a filter whose end is dropped is named once, on its own line', async () => {
    expect(await errors(...block('query', 'source: notes', 'filters:', '  and:', '    - a > 1', '    - b > 1 c'))).toEqual([
        '6 query: filters.and[1]: "b > 1 c": "c" is dropped: the expression ends before it',
    ])
    expect(await errors(...block('query', 'source: notes where n > 1 and n < 2'))).toEqual([])
})

test('a filter that is no filter is named, not thrown', async () => {
    for (const filters of ['filters: 5', 'filters: {and: a > 1}', 'filters: {and: [{status: done}]}', 'filters: {foo: bar}'])
        expect((await errors(...block('query', 'source: notes', 'view: bar', 'x: nope', filters)))[0]).toContain('is not a filter')
    for (const filters of ['filters:', 'filters: []', 'filters: {}', 'filters: {and: [null]}'])
        expect(await errors(...block('query', 'source: notes', 'view: table', filters))).toEqual([])
})

test('names a chart whose property no row has, whatever its rows come from', async () => {
    expect(await errors(...block('query', 'source: notes', 'view: bar', 'x: nope', 'y: zip'))).toEqual([
        '4 query: x: no row has "nope"',
        '5 query: y: no row has "zip"',
    ])
    expect(await errors(...block('query', 'tasks:', 'view: bar', 'max: goal'))).toEqual(['4 query: max: no row has "goal"'])
    expect(await errors(...block('query', 'of: [[Cal]]', 'view: list', 'days: 3'))).toEqual(['4 query: days: [[Cal]] is not a calendar'])
})

test('a flat block\'s own x and y are checked against the rows of the base it draws', async () => {
    expect(await errors(...block('query', 'of: [[Log]]', 'view: bar', 'x: nope', 'y: zip'))).toEqual([
        '4 query: x: no row has "nope"',
        '5 query: y: no row has "zip"',
    ])
    expect(await errors(...block('query', 'of: [[Log]]', 'view: bar', 'x: note.date', 'y: pages', 'aggregate: avg', 'bin: week'))).toEqual([])
    expect(await errors(...block('query', 'of: [[Log]]', 'view: bar', 'y: zip', 'aggregate: count'))).toEqual([])
    expect(await errors(...block('query', 'of: [[Log]]', 'view: table', 'x: nope'))).toEqual([])
})

test('a whole base in a block is named on the line of the key', async () => {
    const lines = ['a', ...block('query', 'source: notes', 'limit: 3', 'view: nope')]
    const { errors: found } = await checkPage(vault, 'Page.md', lines.join('\r\n'))
    expect(found.map(e => e.line)).toEqual([5])
})

test('names a block that shows as code', async () => {
    expect(await errors(...block('dataview', 'x'))).toEqual(['1 dataview: ```dataview is not a part and shows as code, write ```query'])
    expect(await errors('> ```query', '> of: [[Log]]', '> ```')).toEqual(['1 query: shows as code inside a quote, move it out'])
    expect((await errors(...block('live graph', 'show: notes')))[0]).toContain('write ```live-graph')
    expect((await errors('  ```query', 'of: [[Log]]', '  ```'))[0]).toStartWith('1 query: shows as code')
    expect((await errors('```query wide', 'of: [[Log]]', '```'))[0]).toStartWith('1 query: shows as code')
    expect((await errors('a', '```query', 'of: [[Log]]'))[0]).toStartWith('2 query: nothing closes this block')
})

test('names columns that do not close, or lines that only look like them', async () => {
    const [open, next, end] = ['<!-- columns -->', '<!-- column -->', '<!-- /columns -->']
    expect(await errors(open, 'a', next, 'b', end)).toEqual([])
    expect(await errors(open, 'a', next, 'b')).toEqual(['1 columns: nothing closes these columns, add <!-- /columns --> under them'])
    expect(await errors('a', next)).toEqual(['2 columns: <!-- column --> has no <!-- columns --> line above it'])
    expect(await errors('<!-- columns 1:2:3 -->', 'a', next, 'b', end)).toEqual(['1 columns: 3 widths for 2 columns, write one for each'])
    for (const line of ['<!-- column 2 -->', '<!-- columns 1fr 2fr -->', '<!-- column left -->', '<!-- end columns -->', '<!-- columns two -->'])
        expect((await errors(line))[0]).toStartWith(`1 columns: ${line} is not a columns line`)
    // A part inside a column is still read, at its line of the note.
    expect(await errors(open, 'a', next, 'b', ...block('query', 'of: [[Nope]]'), end)).toEqual(['6 query: of: no base called Nope'])
})

test('the memory graph needs the daemon', async () => {
    expect((await errors(...block('live-graph', 'show: memory')))[0]).toContain('needs the daemon')
    const on = makeVault({ '.settings': 'daemon:\n  enabled: true\n' })
    expect((await checkPage(on, 'P.md', '```live-graph\nshow: memory\n```')).errors).toEqual([])
})

test('the command prints the report, and exits 1 only for an error', async () => {
    const root = makeVault({
        '.settings': '',
        'Bad.md': '```query\nof: [[Nope]]\n```\n',
        'Look.md': '<b style="color: red">x</b>\n',
    })
    const bad = await runCli(['note', 'check', 'Bad', '--vault', root], { channel: 'owner' })
    expect(bad.code).toBe(1)
    expect(JSON.parse(bad.stdout)).toEqual({
        ok: false, path: 'Bad.md', parts: 1, warnings: [],
        errors: [{ line: 2, part: 'query', message: 'of: no base called Nope' }],
    })
    const look = await runCli(['note', 'check', 'Look.md', '--vault', root], { channel: 'owner' })
    expect(look.code).toBe(0)
    expect(JSON.parse(look.stdout)).toMatchObject({ ok: true, errors: [], warnings: [{ line: 1, part: 'html' }] })
})

// Two vaults that differ only in whether the names exist: the agent's answer must be the same.
test.each(['cli', 'mcp'] as const)('via %s, a hidden base, note or row reads as one that does not exist', async via => {
    const page = [
        ...block('query', 'of: [[Hush]]', 'view: bar', 'max: goal'),
        ...block('query', 'of: [[Over Hush]]'),
        ...block('query', 'tasks: not done', 'from: [[Hush]]'),
        ...block('query', 'source: base', 'ref: "[[Hush]]"', 'view: bar', 'x: SECRETCOL'),
        ...block('query', 'of: [[All]]', 'view: bar', 'max: SECRETCOL'),
        ...block('live-graph', 'around: [[Quiet]]'),
        ...block('vega-lite', '{"data":{"base":"[[Hush]]"},"mark":"bar"}'),
        '![[Hush]] ![[Quiet]]',
        // Visible bases that read something hidden.
        ...block('query', 'of: [[Reads]]'),
        ...block('query', 'of: [[Reads Reads]]'),
        ...block('query', 'of: [[Tasks]]'),
        ...block('query', 'tasks: not done', 'from: [[Reads]]'),
        ...block('query', 'source: base', 'ref: "[[Reads]]"'),
        ...block('query', 'of: [[Cal]], [[Reads]]', 'days: 3'),
        ...block('vega-lite', '{"data":{"base":"[[Reads]]"},"mark":"bar"}'),
        // A hidden name in front of a visible one.
        ...block('query', 'of: [[Twin]]'),
        // Hidden links to a visible note, and links to a hidden one.
        ...block('query', 'source: base', 'ref: "[[All]]"', 'view: bar', 'x: ZZZ', `filters: 'file.name == "Open" && file.backlinks.contains("Quiet")'`),
        ...block('query', 'source: files', 'view: bar', 'x: ZZZ', `filters: 'file.name == "Open" && file.backlinks.length > 0'`),
        ...block('query', 'source: links', 'view: bar', 'x: ZZZ', `filters: 'link == "Quiet"'`),
        ...block('query', 'source: links', 'view: bar', 'x: ZZZ', `filters: 'file.name == "Open"'`),
        ...block('query', 'source: tasks', 'from: "[[All]]"', 'taskFile: "[[Quiet]]"'),
        ...block('query', 'source: tasks', 'from: "[[Hush]]"', 'taskFile: "[[Open]]"'),
    ].join('\n')
    const shared = {
        '.settings': 'folderVisibility:\n  Private: hidden\n',
        'Page.md': page,
        'Open.md': '---\nn: 1\n---\n',
        // Both vaults hide something, so both runs are gated.
        'Private/Other.md': 'x\n',
        'Links.md': '[[Quiet]]\n',
        'Cal.base.jsonl': CAL,
        'Reads.base.jsonl': '{"type":"base","source":"base","ref":"[[Hush]]","view":"table"}\n',
        'Reads Reads.base.jsonl': '{"type":"base","source":"base","ref":"[[Reads]]","view":"table"}\n',
        'Tasks.base.jsonl': '{"type":"base","source":"tasks","from":"[[Hush]]","view":"list"}\n',
        'Deep/er/Twin.base.jsonl': LOG,
        'All.base.jsonl': '{"type":"base","source":"notes","view":"table","x":"n"}\n',
    }
    const hidden = makeVault({
        ...shared,
        'Private/Hush.base.jsonl': '{"type":"base","view":"table"}\n{"SECRETCOL":1}\n',
        'Private/Over Hush.base.jsonl': '{"type":"base","source":"base","ref":"[[Hush]]","view":"nonsense"}\n',
        'Private/Quiet.md': '---\nSECRETCOL: 3\n---\n[[Open]]\n\n- [ ] SECRETTASK\n',
        'Private/Twin.base.jsonl': LOG,
    })
    const missing = makeVault(shared)
    const run = (root: string, channel: 'owner' | 'daemon') =>
        runCli(['note', 'check', 'Page', '--vault', root], { channel, via })
    const [a, b, owner] = await Promise.all([run(hidden, 'daemon'), run(missing, 'daemon'), run(hidden, 'owner')])
    expect(a.stdout).toBe(b.stdout)
    expect(a.code).toBe(1)
    expect(owner.stdout).not.toBe(a.stdout)

    const refused = await runCli(['note', 'check', 'Private/Quiet', '--vault', hidden], { channel: 'daemon', via })
    expect(refused.code).not.toBe(0)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain('off-limits')
})
