import { test, expect } from 'bun:test'
import { $ } from 'bun'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeVault } from './helpers'
import { tasksMutatingRoutes } from '../src/routes/tasks'
import { commitVault } from '../src/backup'
import { readNote, fileExists } from '../src/files'
import type { RouteContext } from '../src/routes/context'

/** The task write routes on `vault`, without a server: a handler's error reaches the caller. */
function post(vault: string, route: string, body: unknown): Promise<Response> {
    const routes = tasksMutatingRoutes({
        cfg: { vault },
        writeRefusedFor: async () => () => false,
        hiddenNow: async () => false,
        mutatingHandler: (run: unknown) => run,
    } as unknown as RouteContext)
    const req = new Request(`http://localhost${route}`, {
        method: 'POST',
        body: JSON.stringify(body),
    })
    return (routes[`POST ${route}`] as (r: Request) => Promise<Response>)(req)
}

const SOURCE = '- [ ] parent\n    - [ ] child\n- [ ] other\n'

test('/tasks/move appends the block to the destination and removes it from the source', async () => {
    const vault = makeVault({ 'a.md': SOURCE, 'b.md': 'x' })
    await post(vault, '/tasks/move', { path: 'a.md', line: 0, to: 'b' })
    expect(await readNote(vault, 'a.md')).toBe('- [ ] other\n')
    expect(await readNote(vault, 'b.md')).toBe(
        'x\n- [ ] parent\n    - [ ] child\n',
    )
})

test('/tasks/move and /tasks/delete take a child code block whole', async () => {
    const task = '- [ ] a\n\t```\n\tx\n\n  - [ ] less indented\n\t```\n'
    const vault = makeVault({ 'a.md': `${task}- [ ] b\n`, 'b.md': '', 'c.md': `${task}- [ ] b\n` })
    await post(vault, '/tasks/move', { path: 'a.md', line: 0, to: 'b' })
    expect(await readNote(vault, 'a.md')).toBe('- [ ] b\n')
    expect(await readNote(vault, 'b.md')).toBe(task)
    await post(vault, '/tasks/delete', { path: 'c.md', line: 0 })
    expect(await readNote(vault, 'c.md')).toBe('- [ ] b\n')
})

test('two moves running opposite ways both finish', async () => {
    const vault = makeVault({ 'a.md': '- [ ] from a\n', 'b.md': '- [ ] from b\n' })
    await Promise.all([
        post(vault, '/tasks/move', { path: 'a.md', line: 0, to: 'b' }),
        post(vault, '/tasks/move', { path: 'b.md', line: 0, to: 'a' }),
    ])
    const all = (await readNote(vault, 'a.md')) + (await readNote(vault, 'b.md'))
    expect(all).toContain('from a')
    expect(all).toContain('from b')
})

test('a move onto another spelling of the same note keeps the task once', async () => {
    const vault = makeVault({ 'a.md': SOURCE })
    await post(vault, '/tasks/move', { path: './a.md', line: 0, to: 'a' })
    expect(await readNote(vault, 'a.md')).toBe(
        '- [ ] other\n- [ ] parent\n    - [ ] child\n',
    )
})

for (const to of ['[[../x]]', 'blocker/x']) {
    test(`a move that cannot write ${to} leaves the task in the source`, async () => {
        const vault = makeVault({ 'a.md': SOURCE })
        writeFileSync(join(vault, 'blocker'), 'a file where a folder would go')
        await expect(
            post(vault, '/tasks/move', { path: 'a.md', line: 0, to }),
        ).rejects.toThrow()
        expect(await readNote(vault, 'a.md')).toBe(SOURCE)
        expect(fileExists(vault, 'blocker/x.md')).toBe(false)
    })
}

for (const [name, body] of [
    ['one note', { path: 'a.md' }],
    ['the whole vault', {}],
] as const) {
    test(`archiving ${name} snapshots the lines before removing them`, async () => {
        const before = '- [ ] keep\n- [x] written since the last snapshot\n'
        const vault = makeVault({ 'a.md': before })
        await post(vault, '/tasks/archive', body)
        expect(await readNote(vault, 'a.md')).toBe('- [ ] keep\n')
        expect(await $`git -C ${vault} show HEAD:a.md`.text()).toBe(before)
    })
}

test('archive removes nothing when the snapshot fails', async () => {
    const before = '- [x] done\n'
    const vault = makeVault({ 'a.md': before })
    await commitVault(vault, 'first')
    writeFileSync(join(vault, '.git/index.lock'), '')
    await expect(post(vault, '/tasks/archive', {})).rejects.toThrow(
        'nothing archived',
    )
    expect(await readNote(vault, 'a.md')).toBe(before)
})

// The removed lines live only in the snapshot, so without one nothing is removed, and the answer says why.
for (const backups of [true, false]) {
    const settings: Record<string, string> = backups ? {} : { '.settings/settings.yaml': 'vault:\n  backupOnSave: false\n' }

    test(`a failing commit refuses the archive (backups ${backups ? 'on' : 'off'})`, async () => {
        const before = '- [x] done\n'
        const vault = makeVault({ 'a.md': before, ...settings })
        await commitVault(vault, 'first')
        writeFileSync(join(vault, '.git/index.lock'), '')
        await expect(post(vault, '/tasks/archive', { path: 'a.md' })).rejects.toMatchObject({
            statusCode: 409,
            message: expect.stringMatching(/^nothing archived.*snapshot failed.*index\.lock/s),
        })
        expect(await readNote(vault, 'a.md')).toBe(before)
    })
}

for (const repo of ['no repo yet', 'a repo']) {
    test(`with no git installed (${repo}) the archive is refused, saying so`, async () => {
        const before = '- [x] done\n'
        const vault = makeVault({ 'a.md': before })
        if (repo === 'a repo') await commitVault(vault, 'first')
        const path = process.env.PATH
        process.env.PATH = vault // holds no git
        try {
            await expect(post(vault, '/tasks/archive', {})).rejects.toMatchObject({
                statusCode: 409,
                message: expect.stringMatching(/^nothing archived.*git is not installed/),
            })
        } finally {
            process.env.PATH = path
        }
        expect(await readNote(vault, 'a.md')).toBe(before)
    })
}
