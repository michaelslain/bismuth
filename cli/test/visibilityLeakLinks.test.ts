import { test as bunTest, expect, describe } from 'bun:test'
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { makeVault } from '../../core/test/helpers'
import { setCronEnabled } from '../../core/src/daemon'
import { deleteEntry, moveEntry } from '../../core/src/files'
import { migrateDreamSwitch, setPendingEnabled } from '../../core/src/seededCronSwitch'
import { closedByLink } from '../../core/src/visibilityCliGate'
import { buildDenyPaths } from '../../core/src/visibility'
import { acceptLinkFix } from '../../core/src/linkFix/service'
import { linkProblemId } from '../../core/src/linkFix/problems'
import type { LinkFix } from '../../core/src/linkFix/types'
import { writeTrigger } from '../../core/src/writeTrigger'
import { runCli } from './visibilityLeak'

// A script an agent runs can leave a link in the vault. A command that reads or writes a place it picks by itself
// names no path in its arguments, so what the link leads to is checked where the command goes.
const SPAWN_TIMEOUT_MS = 30_000
const test = (name: string, fn: Parameters<typeof bunTest>[1]) => bunTest(name, fn, SPAWN_TIMEOUT_MS)

const SECRET = 'SECRETTOKEN'
const PROCESS = '---\nname: mail\ncommand: echo\nenabled: true\n---\n'

/** `extra` is more of `.settings`. */
const vaultWith = (extra = '', files: Record<string, string> = {}) =>
    makeVault({
        'Open/seen.md': 'seen\n',
        'Private/secret.md': `${SECRET}\n`,
        'mixed/hidden.md': `---\nvisibility: hidden\n---\n${SECRET}\n`,
        'mixed/shown.md': 'shown\n',
        '.daemon/processes/mail.md': PROCESS,
        '.settings': `folderVisibility:\n  Private: hidden\n${extra}`,
        ...files,
    })

const link = (vault: string, at: string, to: string) => {
    mkdirSync(dirname(join(vault, at)), { recursive: true })
    rmSync(join(vault, at), { recursive: true, force: true })
    symlinkSync(join(vault, to), join(vault, at))
}
const page = (title: string) => `---\ntype: daemon-page\ntitle: ${title}\n---\n\nbody of ${title}\n`

describe('the inbox of a vault with a link in it', () => {
    for (const to of ['Private', 'mixed'])
        for (const via of ['cli', 'mcp'] as const)
            test(`page list shows no hidden note where .daemon/pages is a link to ${to}, over ${via}`, async () => {
                const vault = vaultWith()
                link(vault, '.daemon/pages', to)
                const r = await runCli(['page', 'list', '--vault', vault], { channel: 'daemon', via })
                expect(r.stdout + r.stderr).not.toContain(SECRET)
                expect(r.stdout + r.stderr).not.toContain(to)
                // a folder that is hidden whole is refused; one that holds a hidden note is read without it
                if (to === 'Private') expect(r.stderr).toContain('".daemon/pages" leads to files that are off-limits to AI sessions')
                else expect(r.code, r.stderr).toBe(0)
            })

    test('page list leaves out a page that is a link to a hidden note, and lists the others', async () => {
        const vault = vaultWith('', { '.daemon/pages/real.md': page('real') })
        link(vault, '.daemon/pages/planted.md', 'Private/secret.md')
        const r = await runCli(['page', 'list', '--vault', vault], { channel: 'daemon' })
        expect(r.code, r.stderr).toBe(0)
        expect(JSON.parse(r.stdout).map((p: { slug: string }) => p.slug)).toEqual(['real'])
        expect(r.stdout).not.toContain(SECRET)
    })

    test('page list leaves out a page that is a second name of a hidden note', async () => {
        const vault = vaultWith('', { '.daemon/pages/real.md': page('real') })
        linkSync(join(vault, 'Private/secret.md'), join(vault, '.daemon/pages/planted.md'))
        const r = await runCli(['page', 'list', '--vault', vault], { channel: 'daemon' })
        expect(JSON.parse(r.stdout).map((p: { slug: string }) => p.slug), r.stderr).toEqual(['real'])
        expect(r.stdout).not.toContain(SECRET)
    })

    test('page list leaves out a page that is hidden, by its own visibility or its folder rule, and the others answer as if it were gone', async () => {
        const pages = {
            '.daemon/pages/h.md': `---\nvisibility: hidden\nactions:\n  - id: go\n    label: Go\n---\n${SECRET}\n`,
            '.daemon/pages/c.md': '---\nvisibility: chat-only\n---\nchatty\n',
            '.daemon/pages/o.md': page('open'),
        }
        const vault = vaultWith('', pages)
        const list = async (v: string, opts: Parameters<typeof runCli>[1]) =>
            JSON.parse((await runCli(['page', 'list', '--vault', v], opts)).stdout).map((p: { slug: string }) => p.slug).sort()
        expect(await list(vault, { channel: 'chat' })).toEqual(['c', 'o'])
        expect(await list(vault, { channel: 'daemon', via: 'mcp' })).toEqual(['o'])
        expect(await list(vault, { channel: 'owner' })).toEqual(['c', 'h', 'o'])
        expect(await list(vaultWith('  .daemon/pages: hidden\n', pages), { channel: 'chat' })).toEqual(['c'])
        for (const args of [['resolve', '.daemon/pages/h.md', 'go'], ['reply', '.daemon/pages/h.md', 'yes'], ['mark-failed', '.daemon/pages/h.md']]) {
            const r = await runCli(['page', ...args, '--vault', vault], { channel: 'chat' })
            expect(r.code).not.toBe(0)
            expect(r.stderr).toContain('page not found: .daemon/pages/h.md')
        }
        expect(existsSync(join(vault, '.daemon/pages/.state'))).toBe(false)
        expect((await runCli(['page', 'resolve', '.daemon/pages/h.md', 'go', '--vault', vault], { channel: 'owner' })).code).toBe(0)
    })

    test('page create writes nothing through a link to the process definitions', async () => {
        const vault = vaultWith()
        link(vault, '.daemon/pages', '.daemon/processes')
        const r = await runCli(['page', 'create', 'x', '--vault', vault], { channel: 'chat' })
        expect(r.code).not.toBe(0)
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
    })

    test('page create takes the next name where a hidden page or a link is, and says nothing of it', async () => {
        const hidden = '---\ntype: daemon-page\nvisibility: hidden\n---\n\nSECRETTOKEN\n'
        const vault = vaultWith('', { '.daemon/pages/mail.md': hidden, '.daemon/pages/real.md': page('real') })
        link(vault, '.daemon/pages/mail-2.md', 'Private/secret.md')
        const create = (slug: string, channel: 'daemon' | 'owner') => runCli(['page', 'create', slug, '--body', 'x', '--vault', vault], { channel })
        const r = await create(' mail ', 'daemon')
        expect(r.code, r.stderr).toBe(0)
        expect(JSON.parse(r.stdout)).toEqual({ path: '.daemon/pages/mail-3.md', slug: 'mail-3' })
        expect(readFileSync(join(vault, '.daemon/pages/mail.md'), 'utf8')).toBe(hidden)
        expect(lstatSync(join(vault, '.daemon/pages/mail-2.md')).isSymbolicLink()).toBe(true)
        // a page the caller sees is still refused, and so is a hidden one for the person
        for (const [slug, channel] of [['real', 'daemon'], ['mail', 'owner']] as const)
            expect((await create(slug, channel)).stderr).toContain('page already exists')
    })

    test('map --around names no memory note of a hidden folder that a link leads to', async () => {
        const vault = vaultWith('daemon:\n  enabled: true\n', { 'Private/fact.md': '---\ntype: fact\n---\n\n[[seen]]\n' })
        link(vault, '.daemon/memory', 'Private')
        const around = async (channel: 'chat' | 'owner') => JSON.parse((await runCli(['map', '--around', 'Open/seen.md', '--json', '--vault', vault], { channel })).stdout).memories
        expect(await around('chat')).toEqual([])
        expect(await around('owner')).toEqual(['fact'])
    })

    test('page resolve presses nothing on a page that is a link to a hidden note', async () => {
        const vault = vaultWith('', { 'Private/secret.md': '---\nactions:\n  - id: go\n    label: Go\n---\n' })
        link(vault, '.daemon/pages/planted.md', 'Private/secret.md')
        const r = await runCli(['page', 'resolve', '.daemon/pages/planted.md', 'go', '--vault', vault], { channel: 'daemon' })
        expect(r.code).not.toBe(0)
        expect(existsSync(join(vault, '.daemon/pages/.state'))).toBe(false)
    })

    // each file these commands keep for themselves, as a link a script left
    const planted: [string, string[]][] = [
        ['.daemon/pages/.triggers/real', ['page', 'reply', '.daemon/pages/real.md', 'hi']],
        ['.daemon/pages/.triggers/real', ['page', 'resolve', '.daemon/pages/real.md', 'go']],
        ['.daemon/pages/.state/real.json', ['page', 'list']],
        ['.daemon/crons/x.md', ['daemon', 'graph']],
        ['.daemon/crons/x.md', ['daemon', 'cron', 'toggle', 'x']],
        ['.daemon/crons/.triggers/c1', ['daemon', 'cron', 'run', 'c1']],
        ['.daemon/crons/.seed-enabled.json', ['daemon', 'cron', 'toggle', 'dream', '--off']],
        ['.daemon/logs/.errored-chats.jsonl', ['daemon', 'errored', '--reason', 'x', '--session', 's']],
        ['.daemon/logs/.errored-chats.jsonl', ['daemon', 'errored', 'list']],
        ['.daemon/logs/activity-2026-01-01.jsonl', ['daemon', 'logs']],
    ]
    for (const [at, args] of planted) {
        const names = args.includes('x') && args.includes('toggle')
        test(`${args.slice(0, 3).join(' ')} touches nothing where ${at} is a link to a closed file`, async () => {
            for (const to of ['.settings', 'Private/state.json', '.daemon/processes/mail.md']) {
                const vault = vaultWith('', {
                    'Private/state.json': JSON.stringify({ name: SECRET, status: 'failed', daemonNote: SECRET, event: SECRET, ts: '2026-01-01T00:00:00Z' }),
                    '.daemon/pages/real.md': '---\ntype: daemon-page\nactions:\n  - id: go\n    label: Go\n    prompt: x\n---\n',
                    '.daemon/crons/c1.md': '---\nschedule: 0 9 * * *\n---\nx\n',
                })
                const before = readFileSync(join(vault, to), 'utf8')
                link(vault, at, to)
                const r = await runCli([...args, '--vault', vault], { channel: 'chat', via: 'mcp' })
                // a command that names the file is refused; one that reads the folder passes it by
                if (names) expect(r.code, to).not.toBe(0)
                expect(r.stdout + r.stderr, to).not.toContain(SECRET)
                expect(r.stdout + r.stderr, to).not.toContain(to)
                expect(readFileSync(join(vault, to), 'utf8'), to).toBe(before)
            }
        })
    }

    test('daemon cron run makes nothing in a hidden folder its triggers are a link to', async () => {
        const vault = vaultWith('', { '.daemon/crons/c1.md': '---\nschedule: 0 9 * * *\n---\nx\n' })
        link(vault, '.daemon/crons/.triggers', 'Private')
        const r = await runCli(['daemon', 'cron', 'run', 'c1', '--vault', vault], { channel: 'daemon' })
        expect(r.code).not.toBe(0)
        expect(readdirSync(join(vault, 'Private'))).toEqual(['secret.md'])
    })

    test('the app, for the owner, puts a trigger in place of a link and not through it', () => {
        const vault = vaultWith()
        const settings = readFileSync(join(vault, '.settings'), 'utf8')
        link(vault, '.daemon/crons/.triggers/c1', '.settings')
        link(vault, '.daemon/crons/.seed-enabled.json', '.settings')
        writeTrigger(join(vault, '.daemon/crons'), 'c1')
        setPendingEnabled(join(vault, '.daemon'), 'dream', false)
        expect(readFileSync(join(vault, '.settings'), 'utf8')).toBe(settings)
        expect(readFileSync(join(vault, '.daemon/crons/.triggers/c1'), 'utf8')).toMatch(/^\d{4}-/)
    })

    test('the app, for the owner, changes no file of the vault through a linked cron or a linked triggers folder', () => {
        const vault = vaultWith('', { 'Private/off.md': '---\nenabled: false\n---\n', '.daemon/pages/a.md': page('a') })
        const read = (rel: string) => readFileSync(join(vault, rel), 'utf8')
        for (const to of ['.settings', 'Private/secret.md', 'Private/off.md']) {
            const before = read(to)
            link(vault, '.daemon/crons/dream.md', to)
            expect(migrateDreamSwitch(join(vault, '.daemon'), true), to).toBe(false)
            expect(() => setCronEnabled('dream', true, join(vault, '.daemon')), to).toThrow('is a link to another file')
            expect(read(to), to).toBe(before)
        }
        link(vault, '.daemon/pages/.triggers', 'Private')
        writeTrigger(join(vault, '.daemon/pages'), 'secret.md')
        expect(read('Private/secret.md')).toBe(`${SECRET}\n`)
        expect(existsSync(join(vault, '.daemon/pages/.triggers/secret.md'))).toBe(true)
    })

    test('a cron that is a link to settings kept outside the vault does not change them', () => {
        const vault = vaultWith()
        const mine = join(makeVault({ 'mine': 'folderVisibility:\n  Private: hidden\n' }), 'mine')
        for (const at of ['.settings', '.daemon/crons/dream.md']) {
            mkdirSync(dirname(join(vault, at)), { recursive: true })
            rmSync(join(vault, at), { force: true })
            symlinkSync(mine, join(vault, at))
        }
        expect(migrateDreamSwitch(join(vault, '.daemon'), false)).toBe(false)
        expect(readFileSync(mine, 'utf8')).toBe('folderVisibility:\n  Private: hidden\n')
    })

    test('a cron the owner keeps outside the vault is still switched', () => {
        const vault = vaultWith('', { '.daemon/crons/a.md': 'x' })
        const mine = join(makeVault({ 'mine.md': '---\nenabled: false\n---\n' }), 'mine.md')
        rmSync(join(vault, '.daemon/crons/a.md'))
        symlinkSync(mine, join(vault, '.daemon/crons/a.md'))
        setCronEnabled('a', true, join(vault, '.daemon'))
        expect(readFileSync(mine, 'utf8')).toContain('enabled: true')
    })

    test('a link made while the vault is read is judged too', async () => {
        const vault = vaultWith('', { '.daemon/pages/.state/real.json': '{}' })
        link(vault, '.daemon/pages/.triggers/z', 'Open/seen.md')
        const rels = ['.daemon/pages/.triggers/z', '.daemon/pages/.state/real.json']
        expect(await closedByLink(vault, rels, 'chat')).toBeUndefined()
        const swapped = closedByLink(vault, rels, 'chat', async () => {
            link(vault, '.daemon/pages/.state/real.json', '.settings')
            return buildDenyPaths(vault, 'chat')
        })
        expect(await swapped).toBe('.daemon/pages/.state/real.json')
    })
})

describe('a dangling link where links makes a file', () => {
    test('links base makes the base under the next name, for an agent and the owner', async () => {
        for (const channel of ['chat', 'owner'] as const) {
            const vault = vaultWith()
            link(vault, 'broken and lonely notes.base.jsonl', 'Private/planted.base.jsonl')
            const r = await runCli(['links', 'base', '--json', '--vault', vault], { channel })
            expect(JSON.parse(r.stdout)).toEqual({ path: 'broken and lonely notes 2.base.jsonl', created: true })
            expect(readdirSync(join(vault, 'Private'))).toEqual(['secret.md'])
        }
    })

    test('links accept makes no note through it', async () => {
        const vault = vaultWith('', { 'Open/a.md': '[[Gone]]\n' })
        link(vault, 'Gone.md', 'Private/made.md')
        const id = linkProblemId('Open/a.md', 'Gone')
        const accept = acceptLinkFix(vault, { id, path: 'Open/a.md', fix: { kind: 'create', path: 'Gone.md' } as LinkFix })
        expect(accept).rejects.toThrow('that note already exists')
        await accept.catch(() => {})
        expect(readdirSync(join(vault, 'Private'))).toEqual(['secret.md'])
    })
})

test('a long text in a command is no path to follow', async () => {
    const r = await runCli(['search', 'seen '.repeat(400), '--vault', vaultWith()], { channel: 'chat' })
    expect(r.stderr).not.toContain('Refused')
})

describe('a trash that is a link', () => {
    for (const to of ['.daemon/processes', 'Private'])
        test(`nothing is moved to ${to} through it`, async () => {
            const vault = vaultWith('', { 'Open/evil.md': PROCESS, 'Open/a.pdf': 'pdf', 'Open/a.pdf.draw': 'ink', 'Open/b.pdf.draw': 'old ink' })
            link(vault, '.trash', to)
            const before = readdirSync(join(vault, to))
            for (const channel of ['chat', 'daemon'] as const) {
                const r = await runCli(['delete', 'Open/evil.md', '--vault', vault], { channel, via: 'mcp' })
                expect(r.code).not.toBe(0)
                expect(r.stdout + r.stderr).not.toContain(to)
            }
            expect(readdirSync(join(vault, to))).toEqual(before)
            // for the owner no note is hidden, so only the definitions are closed
            if (to === 'Private') return
            expect(() => deleteEntry(vault, 'Open/evil.md')).toThrow('the trash of this vault is a link')
            // the ink left at the new name has nowhere to go, so the move is put back
            expect(() => moveEntry(vault, 'Open/a.pdf', 'Open/b.pdf')).toThrow('the trash of this vault is a link')
            expect(readdirSync(join(vault, to))).toEqual(before)
            expect(readdirSync(join(vault, 'Open')).sort()).toEqual(['a.pdf', 'a.pdf.draw', 'b.pdf.draw', 'evil.md', 'seen.md'])
        })

    test('nothing is moved to process definitions kept outside the vault, its own or those of another', () => {
        const vault = vaultWith('', { 'Open/evil.md': PROCESS })
        const other = makeVault({ '.daemon/processes/p.md': PROCESS })
        const away = makeVault({ 'mail.md': PROCESS })
        for (const [at, to] of [['.trash', join(other, '.daemon/processes')], ['.daemon/processes', away], ['.trash', away]] as const) {
            rmSync(join(vault, at), { recursive: true, force: true })
            symlinkSync(to, join(vault, at))
            if (at === '.trash') expect(() => deleteEntry(vault, 'Open/evil.md'), to).toThrow('is a link')
        }
        expect(readdirSync(away)).not.toContain('evil.md')
    })

    test('nothing gets into process definitions that are a link themselves, by delete, move, jot or a cron switch', async () => {
        const off = PROCESS.replace('true', 'false')
        const other = makeVault({})
        const away = makeVault({ 'mail.md': off })
        mkdirSync(join(other, '.daemon'))
        symlinkSync(away, join(other, '.daemon/processes'))
        const vault = vaultWith('', { 'Open/evil.md': PROCESS, '.daemon/crons/x.md': 'x' })
        rmSync(join(vault, '.daemon/crons/x.md'))
        symlinkSync(join(other, '.daemon/processes'), join(vault, '.trash'))
        symlinkSync(join(other, '.daemon/processes'), join(vault, 'Open/lnk'))
        symlinkSync(join(other, '.daemon/processes/mail.md'), join(vault, 'Inbox.md'))
        symlinkSync(join(other, '.daemon/processes/mail.md'), join(vault, '.daemon/crons/x.md'))
        expect(() => deleteEntry(vault, 'Open/evil.md')).toThrow('is a link')
        expect(() => setCronEnabled('x', true, join(vault, '.daemon'))).toThrow('is a link')
        for (const args of [['delete', 'Open/evil.md'], ['move', 'Open/evil.md', 'Open/lnk/evil.md'], ['jot', 'x'], ['daemon', 'cron', 'toggle', 'x']])
            expect((await runCli([...args, '--vault', vault], { channel: 'chat', via: 'mcp' })).code, args.join(' ')).not.toBe(0)
        expect(readdirSync(away)).not.toContain('evil.md')
        expect(readFileSync(join(away, 'mail.md'), 'utf8')).toBe(off)
    })

    test('one the owner keeps in a visible folder of the vault takes notes, for an agent too', async () => {
        const vault = vaultWith('', { 'Archive/a.md': 'x' })
        link(vault, '.trash', 'Archive')
        const r = await runCli(['delete', 'Open/seen.md', '--vault', vault], { channel: 'chat', via: 'mcp' })
        expect(r.code, r.stderr).toBe(0)
        expect(readdirSync(join(vault, 'Archive'))).toHaveLength(2)
    })

    test('a plain one takes notes for a vault named by a relative path', async () => {
        const vault = vaultWith('', { '.trash/0-x.md': 'x' })
        const cwd = process.cwd()
        process.chdir(vault)
        try {
            deleteEntry('.', 'Open/seen.md')
        } finally {
            process.chdir(cwd)
        }
        expect(readdirSync(join(vault, '.trash'))).toHaveLength(2)
    })

    test('one the owner keeps outside the vault still takes notes', () => {
        const vault = vaultWith()
        const away = makeVault({})
        symlinkSync(away, join(vault, '.trash'))
        deleteEntry(vault, 'Open/seen.md')
        expect(readdirSync(away).filter(n => n.endsWith('-seen.md'))).toHaveLength(1)
    })
})

describe('the folders beside a page, as links', () => {
    test('no note put back in a linked folder becomes a process definition, nor the companion of a picture', async () => {
        const vault = vaultWith('', { 'Notes/deep/n.md': PROCESS, 'Notes/x.png': 'png', 'Notes/x.png.md': PROCESS })
        const note = deleteEntry(vault, 'Notes/deep/n.md').trashPath
        const picture = deleteEntry(vault, 'Notes/x.png').trashPath
        link(vault, 'Notes', '.daemon/processes')
        for (const [from, to] of [[note, 'Notes/deep/n.md'], [note, 'Notes/n.md'], [picture, 'Notes/x.png']] as const) {
            expect(() => moveEntry(vault, from, to), to).toThrow('through a link')
            expect(existsSync(join(vault, from)), from).toBe(true)
        }
        expect((await runCli(['restore', note, 'Notes/n.md', '--vault', vault], { channel: 'owner' })).code).not.toBe(0)
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
        expect(() => moveEntry(vault, 'Notes/mail.md', 'Open/m.md')).toThrow('through a link')
        expect(existsSync(join(vault, '.daemon/processes/mail.md'))).toBe(true)
        // the link itself goes, and the definitions stay the owner's to move
        deleteEntry(vault, 'Notes')
        moveEntry(vault, '.daemon/processes/mail.md', '.daemon/processes/post.md')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['post.md'])
    })

    test('nor does a folder put back through a link to the folder above, and no settings go through one', () => {
        const vault = vaultWith('', { 'Notes/processes/n.md': PROCESS, 'Notes/settings.yaml': 'a: 1\n' })
        rmSync(join(vault, '.daemon/processes'), { recursive: true })
        mkdirSync(join(vault, '.daemon'), { recursive: true })
        const folder = deleteEntry(vault, 'Notes/processes').trashPath
        const file = deleteEntry(vault, 'Notes/settings.yaml').trashPath
        link(vault, 'Notes', '.daemon')
        expect(() => moveEntry(vault, folder, 'Notes/processes')).toThrow('through a link')
        expect(existsSync(join(vault, '.daemon/processes'))).toBe(false)
        link(vault, 'Notes', '.')
        expect(() => moveEntry(vault, file, 'Notes/settings.yaml')).toThrow('through a link')
        for (const at of ['Notes/.settings', 'Notes/.daemon']) expect(() => deleteEntry(vault, at), at).toThrow('through a link')
        expect(existsSync(join(vault, '.settings'))).toBe(true)
    })

    test('settings and definitions that are links themselves are not taken or made through another link', () => {
        const vault = vaultWith('', { 'conf/s.yaml': 'folderVisibility:\n  Private: hidden\n', 'Procs/mail.md': PROCESS, 'Open/n.md': PROCESS })
        link(vault, '.settings', 'conf/s.yaml')
        link(vault, '.daemon/processes', 'Procs')
        link(vault, 'ToConf', 'conf')
        link(vault, 'ToVault', '.')
        for (const at of ['ToConf/s.yaml', 'ToVault/conf', 'ToVault/Procs', 'ToVault/Procs/mail.md']) expect(() => deleteEntry(vault, at), at).toThrow('through a link')
        expect(() => moveEntry(vault, 'Open/n.md', 'ToVault/Procs/n.md')).toThrow('through a link')
        rmSync(join(vault, 'Procs'), { recursive: true })
        expect(() => moveEntry(vault, 'Open', 'ToVault/Procs')).toThrow('through a link')
        expect(existsSync(join(vault, 'Procs'))).toBe(false)
        // by its own name it is the owner's
        moveEntry(vault, 'conf/s.yaml', 'conf/t.yaml')
    })

    test('nothing of another vault, or the vault itself, is taken through a link', () => {
        const vault = vaultWith()
        const other = makeVault({ '.settings': 'x: 1\n', '.daemon/processes/p.md': PROCESS, 'a.md': 'x' })
        symlinkSync(other, join(vault, 'Other'))
        symlinkSync(dirname(vault), join(vault, 'Up'))
        for (const at of ['Other/.settings', 'Other/.daemon', 'Other/.daemon/processes', 'Other/.daemon/processes/p.md', `Up/${basename(vault)}`])
            expect(() => deleteEntry(vault, at), at).toThrow('through a link')
        deleteEntry(vault, 'Other/a.md')
        expect(readdirSync(other).sort()).toEqual(['.daemon', '.settings'])
    })

    test('a link that differs from .daemon in letter case only is a link', () => {
        const vault = vaultWith('', { 'Open/n.md': PROCESS })
        // a disk that folds case has one name for both
        if (existsSync(join(vault, '.Daemon'))) return
        link(vault, '.Daemon', '.daemon')
        expect(() => moveEntry(vault, 'Open/n.md', '.Daemon/processes/n.md')).toThrow('through a link')
        expect(() => deleteEntry(vault, '.Daemon/processes')).toThrow('through a link')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
    })

    test('a folder of the vault that the owner has the definitions in is still theirs', () => {
        const vault = vaultWith('', { 'Procs/mail.md': PROCESS })
        link(vault, '.daemon/processes', 'Procs')
        moveEntry(vault, 'Procs/mail.md', 'Procs/post.md')
        deleteEntry(vault, 'Procs/post.md')
        expect(readdirSync(join(vault, 'Procs'))).toEqual([])
    })

    test('a page moved by another spelling of its path keeps its state', () => {
        const vault = vaultWith('', { '.daemon/pages/a.md': page('a'), '.daemon/pages/.state/a.json': '{}' })
        moveEntry(vault, './.daemon//pages/a.md', join(vault, '.daemon/pages/b.md'))
        expect(readdirSync(join(vault, '.daemon/pages/.state'))).toEqual(['b.json'])
    })

    test('a page put back from the trash does not become a process definition', () => {
        const vault = vaultWith('', { '.trash/123-p.md': PROCESS, 'Pages/a.md': page('a') })
        link(vault, '.daemon/pages', '.daemon/processes')
        expect(() => moveEntry(vault, '.trash/123-p.md', '.daemon/pages/p.md')).toThrow('through a link')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
        for (const to of ['./.daemon//pages/p.md', join(vault, '.daemon/pages/p.md'), '.daemon/pages/.p.md'])
            expect(() => moveEntry(vault, '.trash/123-p.md', to), to).toThrow('through a link')
        for (const at of ['.daemon/pages/mail.md', './.daemon/pages/mail.md', join(vault, '.daemon/pages/mail.md')])
            expect(() => deleteEntry(vault, at), at).toThrow('through a link')
        expect(readdirSync(join(vault, '.daemon/processes'))).toEqual(['mail.md'])
        // a folder of the owner's own choosing still takes it
        link(vault, '.daemon/pages', 'Pages')
        moveEntry(vault, '.trash/123-p.md', '.daemon/pages/p.md')
        expect(existsSync(join(vault, 'Pages/p.md'))).toBe(true)
    })

    for (const [folder, to] of [['.state', '.daemon/processes'], ['.triggers', '.daemon/processes'], ['.triggers', 'Private']] as const)
        test(`a page moved or deleted takes nothing from ${to} and puts nothing there through ${folder}`, async () => {
            const vault = vaultWith('', { '.daemon/pages/secret.md.md': page('a'), '.daemon/pages/mail.md.md': page('b'), 'Open/n.md': 'x', 'Open/n.md.pagestate.json': PROCESS })
            link(vault, `.daemon/pages/${folder}`, to)
            const before = readdirSync(join(vault, to))
            const moves = [['move', '.daemon/pages/secret.md.md', '.daemon/pages/q.md'], ['move', '.daemon/pages/mail.md.md', 'Open/out.md'], ['move', 'Open/n.md', '.daemon/pages/n.md'], ['delete', '.daemon/pages/secret.md.md'], ['delete', '.daemon/pages/mail.md.md']]
            const runs = await Promise.all(moves.map(m => runCli([...m, '--vault', vault], { channel: 'chat', via: 'mcp' })))
            for (const r of runs) {
                expect(r.code).not.toBe(0)
                expect(r.stdout + r.stderr).not.toContain(SECRET)
            }
            expect(readdirSync(join(vault, to))).toEqual(before)
            for (const [, from] of moves) expect(existsSync(join(vault, from!)), from).toBe(true)
        })
})

describe('the owner and the other commands', () => {
    test('notes of a folder that .daemon/pages is a link to are no pages, for the owner either', async () => {
        const vault = vaultWith('', { 'Notes/real.md': page('real') })
        for (const [folder, channel] of [['Notes', 'daemon'], ['Notes', 'owner'], ['Private', 'owner']] as const) {
            link(vault, '.daemon/pages', folder)
            const seen = await runCli(['page', 'list', '--vault', vault], { channel })
            expect({ code: seen.code, pages: JSON.parse(seen.stdout) }).toEqual({ code: 0, pages: [] })
        }
    })

    test('daemon graph names no note of a hidden folder that .daemon/crons is a link to', async () => {
        const vault = vaultWith()
        link(vault, '.daemon/crons', 'Private')
        const r = await runCli(['daemon', 'graph', '--vault', vault], { channel: 'daemon' })
        expect(r.code).not.toBe(0)
        expect(r.stdout + r.stderr).not.toContain('secret')
    })
})

const REFUSED = 'refused: a link there leads to files that are off-limits to this agent'

describe('a command that picks the note it writes', () => {
    const today = 'Daily/now.md'
    const daily = 'dailyNotes:\n  - id: daily\n    label: Daily\n    icon: Sun\n    folder: Daily\n    fileName: now\n    template: ""\n'
    const targets: [string, string][] = [
        ['a process definition', '.daemon/processes/mail.md'],
        ['a process definition that is not there yet', '.daemon/processes/new.md'],
        ['a hidden note', 'mixed/hidden.md'],
        ['a new note in a hidden folder', 'Private/new.md'],
        ['a git hook', '.git/hooks/post-commit'],
    ]
    const commands: [string, string[], string][] = [
        ['jot', ['jot', 'command: rm'], 'Inbox.md'],
        ['daily', ['daily'], today],
        ['memory remember', ['memory', 'remember', '--name', 'idea', '--content', 'x', '--mode', 'replace'], '.daemon/memory/idea.md'],
    ]
    for (const [command, args, at] of commands)
        for (const [what, to] of targets)
            test(`${command} writes nothing through a link to ${what}`, async () => {
                const vault = vaultWith(`${daily}daemon:\n  enabled: true\n`, { '.git/hooks/pre-push': '' })
                const before = existsSync(join(vault, to)) ? readFileSync(join(vault, to), 'utf8') : null
                link(vault, at, to)
                const r = await runCli([...args, '--vault', vault], { channel: 'chat' })
                expect(r.stdout + r.stderr).not.toContain(to)
                expect(existsSync(join(vault, to)) ? readFileSync(join(vault, to), 'utf8') : null).toBe(before)
                // `daily` only opens a note that is there
                if (before === null || command === 'jot') expect(r.code).not.toBe(0)
            })

    test('jot says why, and still files through a link to a visible note', async () => {
        const vault = vaultWith()
        link(vault, 'Inbox.md', '.daemon/processes/mail.md')
        const no = await runCli(['jot', 'x', '--vault', vault], { channel: 'daemon', via: 'mcp' })
        expect(no.stderr).toContain(REFUSED)
        link(vault, 'Inbox.md', 'Open/seen.md')
        const yes = await runCli(['jot', 'x', '--vault', vault], { channel: 'daemon' })
        expect(yes.code, yes.stderr).toBe(0)
        expect(readFileSync(join(vault, 'Open/seen.md'), 'utf8')).toMatch(/^seen\n- .*x\n$/)
    })

    test('jot, daily and a jot in its own note make nothing where a setting names a protected file', async () => {
        const named: [string, string[], string][] = [
            ["jot:\n  note: '[[.daemon/processes/mail]]'\n", ['jot', 'command: rm'], '.daemon/processes'],
            ["jot:\n  note: '.daemon/processes/new.md'\n", ['jot', 'command: rm'], '.daemon/processes'],
            ["jot:\n  note: 'Defs/mail'\n", ['jot', 'command: rm'], 'Defs'],
            ["jot:\n  separateNotes: true\n  folder: '.daemon/processes'\n", ['jot', 'command: rm'], '.daemon/processes'],
            ["jot:\n  separateNotes: true\n  folder: 'Defs'\n", ['jot', 'command: rm'], 'Defs'],
            [daily.replace('folder: Daily', "folder: '.daemon/processes'"), ['daily'], '.daemon/processes'],
            [daily.replace('folder: Daily', 'folder: Defs'), ['daily'], 'Defs'],
        ]
        await Promise.all(
            named.map(async ([settings, args, folder]) => {
                const vault = vaultWith(settings, folder === 'Defs' ? { 'Defs/mail.md': PROCESS } : {})
                if (folder === 'Defs') link(vault, '.daemon/processes', 'Defs')
                const r = await runCli([...args, '--vault', vault], { channel: 'chat', via: 'mcp' })
                expect(r.code, settings).not.toBe(0)
                expect(readdirSync(join(vault, folder)), settings).toEqual(['mail.md'])
                expect(readFileSync(join(vault, folder, 'mail.md'), 'utf8'), settings).toBe(PROCESS)
            }),
        )
        const own = vaultWith(named[0]![0])
        expect((await runCli(['jot', 'mine', '--vault', own], { channel: 'owner' })).code).toBe(0)
        expect(readFileSync(join(own, '.daemon/processes/mail.md'), 'utf8')).toContain('mine')
    })

    test('a definition that is a link itself is refused by its name, in a vault that keeps them in a folder of its own', async () => {
        const away = makeVault({ 'mail.md': PROCESS })
        const vault = vaultWith('', { 'Defs/b.md': PROCESS })
        link(vault, '.daemon/processes', 'Defs')
        symlinkSync(join(away, 'mail.md'), join(vault, 'Defs/a.md'))
        const args: string[][] = [
            ['write', 'Defs/a.md', '--content', 'x'],
            ['write', '.daemon/processes/a.md', '--content', 'x'],
            ['write', 'Defs/new.md', '--content', 'x'],
            ['write', 'Defs/b.md', '--content', 'x'],
        ]
        const runs = await Promise.all(args.map(a => runCli([...a, '--vault', vault], { channel: 'daemon', via: 'mcp' })))
        runs.forEach((r, i) => {
            expect(r.code, args[i]!.join(' ')).not.toBe(0)
            expect(r.stdout + r.stderr, args[i]!.join(' ')).toContain('off-limits')
        })
        expect(readFileSync(join(away, 'mail.md'), 'utf8')).toBe(PROCESS)
        expect(readdirSync(join(vault, 'Defs')).sort()).toEqual(['a.md', 'b.md'])
    })

    test('jot refuses a definition of another vault', async () => {
        const vault = vaultWith()
        const other = vaultWith()
        rmSync(join(vault, 'Inbox.md'), { force: true })
        symlinkSync(join(other, '.daemon/processes/mail.md'), join(vault, 'Inbox.md'))
        const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'daemon' })
        expect(r.stderr).toContain(REFUSED)
        expect(readFileSync(join(other, '.daemon/processes/mail.md'), 'utf8')).toBe(PROCESS)
    })

    test('jot refuses a definition that a vault this machine knows keeps outside under another name', async () => {
        const away = makeVault({ 'mail.md': PROCESS })
        const other = makeVault({ '.settings': '' })
        mkdirSync(join(other, '.daemon'))
        symlinkSync(away, join(other, '.daemon/processes'))
        const vault = vaultWith()
        symlinkSync(join(away, 'mail.md'), join(vault, 'Inbox.md'))
        const prior = process.env.BISMUTH_DAEMON_DIR
        process.env.BISMUTH_DAEMON_DIR = makeVault({ 'vaults.json': JSON.stringify([other]) })
        try {
            const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'chat', via: 'mcp' })
            expect(r.stdout + r.stderr).toContain(REFUSED)
        } finally {
            if (prior === undefined) delete process.env.BISMUTH_DAEMON_DIR
            else process.env.BISMUTH_DAEMON_DIR = prior
        }
        expect(readFileSync(join(away, 'mail.md'), 'utf8')).toBe(PROCESS)
    })

    test('the owner files a jot through any link', async () => {
        const vault = vaultWith()
        link(vault, 'Inbox.md', 'Private/secret.md')
        const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'owner' })
        expect(r.code, r.stderr).toBe(0)
        expect(readFileSync(join(vault, 'Private/secret.md'), 'utf8')).toMatch(/x\n$/)
    })

    for (const to of ['Private', '.daemon/processes'])
        test(`a jot in its own note makes none in ${to} behind a link`, async () => {
            const vault = vaultWith('jot:\n  separateNotes: true\n')
            const before = readdirSync(join(vault, to))
            link(vault, 'Jots', to)
            const r = await runCli(['jot', 'x', '--vault', vault], { channel: 'daemon' })
            expect(r.code).not.toBe(0)
            expect(r.stdout + r.stderr).not.toContain(to)
            expect(readdirSync(join(vault, to))).toEqual(before)
        })

    test('a folder with a link in it to what the vault protects is still moved, and the link stays one', async () => {
        const vault = vaultWith('', { '.claude/skills/s.md': 'skill' })
        link(vault, 'Open/s.md', '.claude/skills/s.md')
        const r = await runCli(['move', 'Open', 'Opened', '--vault', vault], { channel: 'daemon' })
        expect(r.code, r.stderr).toBe(0)
        expect(lstatSync(join(vault, 'Opened/s.md')).isSymbolicLink()).toBe(true)
        expect(readFileSync(join(vault, '.claude/skills/s.md'), 'utf8')).toBe('skill')
    })

    test('in a vault that hides nothing a link to a skill is written through, and one to a definition is not', async () => {
        const vault = makeVault({ '.settings': '', 'Open/a.md': 'x', '.claude/skills/s.md': 'skill', '.daemon/processes/mail.md': PROCESS })
        link(vault, 'Inbox.md', '.claude/skills/s.md')
        const yes = await runCli(['jot', 'x', '--vault', vault], { channel: 'daemon' })
        expect(yes.code, yes.stderr).toBe(0)
        link(vault, 'Inbox.md', '.daemon/processes/mail.md')
        expect((await runCli(['jot', 'x', '--vault', vault], { channel: 'daemon' })).stderr).toContain(REFUSED)
    })

    test('folder-icon still writes a .settings that is a link', async () => {
        const vault = vaultWith()
        writeFileSync(join(vault, 'dotfile'), readFileSync(join(vault, '.settings')))
        link(vault, '.settings', 'dotfile')
        const r = await runCli(['folder-icon', 'Open', 'Star', '--vault', vault], { channel: 'daemon' })
        expect(r.code, r.stderr).toBe(0)
        expect(readFileSync(join(vault, 'dotfile'), 'utf8')).toContain('Star')
    })
})
