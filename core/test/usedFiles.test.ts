import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { $ } from 'bun'
import { encodeProjectDir } from '../../memory/src/sessionHistory'
import { gitEnv } from '../src/backup'
import { tempDir } from './tempDirs'
import { buildDenyPaths } from '../src/visibility'
import { formatUsedFiles, rankUsedFiles, USED_HEADING } from '../src/usedFiles'
import { candidatesInLog, gatherUseEvents, useTarget } from '../src/usedFilesEvidence'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-01T12:00:00Z')

test('each source weighs the same whatever its volume, and old events are ignored', () => {
    const chats = [{ path: 'a.md', at: NOW - DAY }]
    const edits = [
        ...Array.from({ length: 9 }, () => ({ path: 'b.md', at: NOW - DAY })),
        { path: 'c.md', at: NOW - DAY },
        { path: 'old.md', at: NOW - 40 * DAY },
    ]
    expect(rankUsedFiles([chats, edits], { now: NOW })).toEqual(['a.md', 'b.md', 'c.md'])
})

test('ties go to the newer file, then by path', () => {
    const ev = [
        { path: 'z.md', at: NOW - 2 * DAY },
        { path: 'y.md', at: NOW - DAY },
        { path: 'b.md', at: NOW - 3 * DAY },
        { path: 'a.md', at: NOW - 3 * DAY },
    ]
    expect(rankUsedFiles([ev], { now: NOW })).toEqual(['y.md', 'z.md', 'a.md', 'b.md'])
})

test('the list keeps whole lines within its budget and is empty when nothing fits', () => {
    const text = formatUsedFiles(['a.md', 'bb.md', 'ccc.md'], USED_HEADING.length + 15)
    expect(text).toBe(`${USED_HEADING}\n- a.md\n- bb.md`)
    expect(formatUsedFiles(['a.md'], 5)).toBe('')
    expect(formatUsedFiles([])).toBe('')
})

test('a companion note counts as its file', () => {
    expect(useTarget('x/paper.pdf.md')).toBe('x/paper.pdf')
    expect(useTarget('x/book.epub.md')).toBe('x/book.epub')
    expect(useTarget('x/photo.heic.md')).toBe('x/photo.heic')
    expect(useTarget('x/note.md')).toBe('x/note.md')
})

const line = (o: unknown) => JSON.stringify(o)
const read = (at: string, input: unknown, name = 'Read') =>
    line({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', name, input }] } })

test('a log yields read paths with times, skipping writes, subagents and cron sessions', () => {
    const vault = '/v'
    const log = [
        line({ type: 'user', message: { content: 'hi' } }),
        read('2026-11-30T00:00:00Z', { file_path: '/v/notes/a.md' }),
        read('2026-11-30T00:00:01Z', { file_path: '/v/notes/b.md' }, 'Write'),
        line({ ...JSON.parse(read('2026-11-30T00:00:02Z', { file_path: '/v/c.md' })), isSidechain: true }),
        read('2026-11-30T00:00:03Z', { command: "cat '/v/my notes/d.md'" }, 'Bash'),
    ].join('\n')
    // Shell words are kept as candidates too; gathering drops those that are not vault files.
    const paths = candidatesInLog(log, vault).map(c => c.path)
    expect(paths).toContain('notes/a.md')
    expect(paths).toContain('my notes/d.md')
    expect(paths.some(p => p.endsWith('b.md') || p.endsWith('c.md'))).toBe(false)
    const cron = [line({ type: 'user', message: { content: '[Cron: daily] go' } }), read('2026-11-30T00:00:00Z', { file_path: '/v/a.md' })]
    expect(candidatesInLog(cron.join('\n'), vault)).toEqual([])
})

test('a Windows path in a tool input is read against a Windows vault', () => {
    const log = read('2026-11-30T00:00:00Z', { file_path: 'C:\\Users\\m\\vault\\notes\\a.md' })
    expect(candidatesInLog(log, 'C:\\Users\\m\\vault').map(c => c.path)).toEqual(['notes/a.md'])
    const lower = read('2026-11-30T00:00:00Z', { file_path: 'c:\\users\\m\\vault\\b.md' })
    expect(candidatesInLog(lower, 'C:\\Users\\m\\vault').map(c => c.path)).toEqual(['b.md'])
})

const tmp = tempDir('used-files-')

test('gathering reads visible chats and the backup history, and keeps only allowed vault files', async () => {
    const vault = join(tmp, 'vault')
    const config = join(tmp, 'claude')
    for (const f of ['a.md', 'b.md', 'hidden.md', 'paper.pdf', 'paper.pdf.md', '.daemon/m.md']) {
        mkdirSync(join(vault, f, '..'), { recursive: true })
        writeFileSync(join(vault, f), f === 'hidden.md' ? '---\nvisibility: hidden\n---\nx' : 'x')
    }
    writeFileSync(join(vault, '.settings'), JSON.stringify({ chatVisibility: { default: 'all', secret: 'hidden' } }))
    const git = (args: string[], date: string) =>
        $`git -C ${vault} ${args}`.env({ ...gitEnv(), GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }).quiet()
    await $`git -C ${vault} init -q`.env(gitEnv()).quiet()
    await $`git -C ${vault} config user.email t@t`.env(gitEnv()).quiet()
    await $`git -C ${vault} config user.name t`.env(gitEnv()).quiet()
    await git(['add', 'a.md', 'b.md', 'hidden.md', 'paper.pdf', 'paper.pdf.md'], '2026-11-29T00:00:00Z')
    await git(['commit', '-qm', 'one'], '2026-11-29T00:00:00Z')
    writeFileSync(join(vault, 'b.md'), 'y')
    await git(['commit', '-qam', 'two'], '2026-11-30T00:00:00Z')

    const dir = join(config, 'projects', encodeProjectDir(vault))
    mkdirSync(dir, { recursive: true })
    const log = (file: string) => read('2026-11-30T00:00:00Z', { file_path: join(vault, file) })
    writeFileSync(join(dir, 'open.jsonl'), [log('a.md'), log('paper.pdf.md'), log('.daemon/m.md'), log('gone.md')].join('\n'))
    writeFileSync(join(dir, 'secret.jsonl'), log('hidden.md'))
    writeFileSync(join(dir, 'daemon-run.jsonl'), log('b.md'))
    writeFileSync(join(vault, '.daemon', 'session-ids'), 'daemon-run\n')

    const prev = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = config
    try {
        const deny = await buildDenyPaths(vault, 'chat')
        const [fetched, edited] = await gatherUseEvents(vault, { channel: 'chat', deny: [], now: NOW, days: 30 })
        expect(fetched!.map(e => e.path).sort()).toEqual(['a.md', 'paper.pdf'])
        expect(edited!.map(e => e.path).sort()).toEqual(['a.md', 'b.md', 'b.md', 'hidden.md', 'paper.pdf', 'paper.pdf'])
        expect(edited!.find(e => e.path === 'a.md')!.at).toBe(Date.parse('2026-11-29T00:00:00Z'))
        const denied = await gatherUseEvents(vault, { channel: 'chat', deny, now: NOW, days: 30 })
        expect(denied[1]!.map(e => e.path).sort()).toEqual(['a.md', 'b.md', 'b.md', 'paper.pdf', 'paper.pdf'])
    } finally {
        if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = prev
    }
})

test('a vault without its own repository has no edits, even inside another repository', async () => {
    const outer = join(tmp, 'outer')
    const vault = join(outer, 'vault')
    mkdirSync(vault, { recursive: true })
    writeFileSync(join(vault, 'a.md'), 'x')
    await $`git -C ${outer} init -q`.env(gitEnv()).quiet()
    await $`git -C ${outer} -c user.email=t@t -c user.name=t add -A`.env(gitEnv()).quiet()
    await $`git -C ${outer} -c user.email=t@t -c user.name=t commit -qm one`.env(gitEnv()).quiet()
    const [, edited] = await gatherUseEvents(vault, { channel: 'chat', deny: [], now: Date.now(), days: 30, rules: { default: 'all', sessions: {} } })
    expect(edited).toEqual([])
})
