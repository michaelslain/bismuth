// A cron, a page or a log that is a link to a hidden note is passed by alone; the files beside it are read.
import { describe, expect, test } from 'bun:test'
import { mkdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './helpers'
import { linkedAway } from '../src/closedOwnFiles'
import { readActivity } from '../src/daemonActivity'
import { daemonSnapshot } from '../src/daemonGraph'
import { readPageFiles } from '../src/daemonPages'

const event = (name: string) => `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', kind: 'cron', name, event: 'finished' })}\n`
const HIDDEN = '---\nvisibility: hidden\nschedule: 0 * * * *\nname: zebra\n---\nsecret words\n'

function vaultWith(files: Record<string, string>): string {
    const vault = realpathSync(tempDir('bismuth-closedown-'))
    for (const [rel, data] of Object.entries(files)) {
        mkdirSync(join(vault, rel, '..'), { recursive: true })
        writeFileSync(join(vault, rel), data)
    }
    return vault
}

function linkedVault(): string {
    const vault = vaultWith({
        'zebra.md': HIDDEN,
        'Hidden/log.jsonl': event('zebra'),
        '.settings': 'folderVisibility:\n  Hidden: hidden\n',
        'open.md': '---\nschedule: 0 * * * *\n---\nopen\n',
        '.daemon/crons/good.md': '---\nschedule: 0 * * * *\n---\ndo it\n',
        '.daemon/pages/good.md': '---\ntype: daemon-page\n---\nbody\n',
        '.daemon/logs/activity-2026-01-01.jsonl': event('good'),
    })
    symlinkSync(join(vault, 'zebra.md'), join(vault, '.daemon', 'crons', 'bad.md'))
    symlinkSync(join(vault, 'open.md'), join(vault, '.daemon', 'crons', 'fine.md'))
    symlinkSync(join(vault, 'zebra.md'), join(vault, '.daemon', 'pages', 'bad.md'))
    symlinkSync(join(vault, 'Hidden', 'log.jsonl'), join(vault, '.daemon', 'logs', 'activity-2026-01-02.jsonl'))
    return vault
}

const AWAY = ['.daemon/crons/bad.md', '.daemon/logs/activity-2026-01-02.jsonl', '.daemon/pages/bad.md']

describe('linkedAway', () => {
    test('names each link to something hidden, for either channel, and no other file', async () => {
        const vault = linkedVault()
        for (const channel of ['chat', 'daemon'] as const) expect((await linkedAway(vault, channel)).sort()).toEqual(AWAY)
    })

    test('nothing where nothing is hidden, and the files of a folder that is itself a link', async () => {
        const open = vaultWith({ 'open.md': 'x\n', '.daemon/crons/good.md': 'x\n' })
        symlinkSync(join(open, 'open.md'), join(open, '.daemon', 'crons', 'a.md'))
        expect(await linkedAway(open, 'daemon')).toEqual([])
        const vault = vaultWith({ 'Hidden/c.md': 'x\n', '.settings': 'folderVisibility:\n  Hidden: hidden\n', '.daemon/x': '' })
        symlinkSync(join(vault, 'Hidden'), join(vault, '.daemon', 'crons'))
        expect(await linkedAway(vault, 'daemon')).toEqual(['.daemon/crons/c.md'])
    })
})

describe('the readers', () => {
    test('the cron graph leaves out the linked cron and keeps the others', async () => {
        const vault = linkedVault()
        const away = await linkedAway(vault, 'daemon')
        const snap = daemonSnapshot(join(vault, '.daemon'), 'd', away)
        expect(snap.crons.map(c => c.file)).toEqual(['fine', 'good'])
        expect(JSON.stringify(snap)).not.toContain('zebra')
    })

    test('the activity log leaves out the linked day and keeps the others', async () => {
        const vault = linkedVault()
        const away = await linkedAway(vault, 'daemon')
        expect(readActivity(join(vault, '.daemon'), { away }).map(e => e.name)).toEqual(['good'])
        expect(readActivity(join(vault, '.daemon')).map(e => e.name).sort()).toEqual(['good', 'zebra'])
    })

    test('the inbox reads the other pages past a linked one', () => {
        const vault = linkedVault()
        expect([...(readPageFiles(vault) ?? [])].map(([slug]) => slug)).toEqual(['good'])
    })

    test('a state file that is such a link says nothing of the note', async () => {
        const vault = linkedVault()
        renameSync(join(vault, 'zebra.md'), join(vault, 'Hidden', 'zebra.md'))
        writeFileSync(join(vault, 'Hidden', 'last.json'), JSON.stringify({ good: { timestamp: 'zebra', result: 'success' } }))
        symlinkSync(join(vault, 'Hidden', 'last.json'), join(vault, '.daemon', 'crons', '.last-fired.json'))
        const away = await linkedAway(vault, 'daemon')
        expect(away).toContain('.daemon/crons/.last-fired.json')
        expect(JSON.stringify(daemonSnapshot(join(vault, '.daemon'), 'd', away))).not.toContain('zebra')
    })
})
