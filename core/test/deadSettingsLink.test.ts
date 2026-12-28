// A `.settings` that is a link which leads to nothing, to an empty file or to a folder without settings: the settings were there, so what they hid cannot be told, and
// nothing may write a file there that says the vault hides nothing.
import { describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readChatVisibility } from '@bismuth/memory'
import { vaultSection } from '../src/doctor/sections/vault'
import { readFolderVisibilityResult, readFolderVisibilitySync } from '../src/folderVisibility'
import { carryFolderRules } from '../src/movedFolderRules'
import { initializeSettings, reconcileSettings, setFolderVisibility, setSettingInFile, unsetSettingInFile } from '../src/settings'
import { resolveDenyPlan } from '../src/visibility'
import { gateCliArgs } from '../src/visibilityCliGate'
import { fakeCtx } from './doctor/fakeCtx'
import { tempDir } from './helpers'

const RULES = 'folderVisibility:\n  Private: hidden\n'

/** A vault whose `.settings` goes up from a folder: with that folder gone, the link leads to nothing. */
function vaultWithRules(): string {
    const vault = tempDir('dead-settings-')
    mkdirSync(join(vault, 'way'))
    mkdirSync(join(vault, 'Private'))
    writeFileSync(join(vault, 'Private/diary.md'), 'mine')
    writeFileSync(join(vault, 'rules.txt'), RULES)
    symlinkSync('way/../rules.txt', join(vault, '.settings'))
    return vault
}

const NOWHERE = 'leads to nothing'
const EMPTY = 'leads to an empty file'
const FOLDER = 'leads to a folder with no settings in it'
const pointAt = (v: string, to: string) => (unlinkSync(join(v, '.settings')), symlinkSync(to, join(v, '.settings')))
const breaks: [string, string, (vault: string) => void][] = [
    ['the folder the link goes up from is deleted', NOWHERE, v => rmSync(join(v, 'way'), { recursive: true })],
    ['that folder is a file now', NOWHERE, v => (rmSync(join(v, 'way'), { recursive: true }), writeFileSync(join(v, 'way'), ''))],
    ['the file is deleted', NOWHERE, v => unlinkSync(join(v, 'rules.txt'))],
    ['the file is emptied', EMPTY, v => writeFileSync(join(v, 'rules.txt'), '')],
    ['the file holds blanks alone, as after a power cut', EMPTY, v => writeFileSync(join(v, 'rules.txt'), ' \n\0\0')],
    ['the link leads to an empty folder', FOLDER, v => pointAt(v, 'way')],
    ['the link leads to a folder with an empty settings.yaml', EMPTY, v => (writeFileSync(join(v, 'way/settings.yaml'), ''), pointAt(v, 'way'))],
]

describe.each(breaks)('%s', (_, problem, breakLink) => {
    test('what the vault hides is undetermined for every reader', async () => {
        const vault = vaultWithRules()
        expect(await readFolderVisibilityResult(vault)).toEqual({ ok: true, map: { Private: 'hidden' } })
        breakLink(vault)
        const reason = `.settings is a link that ${problem}`
        expect(await readFolderVisibilityResult(vault)).toEqual({ ok: false, reason })
        expect(readFolderVisibilitySync(vault)).toEqual({ ok: false, reason })
        expect((await readChatVisibility(vault)).ok).toBe(false)
        expect(await resolveDenyPlan(vault, 'chat')).toMatchObject({ determined: false })
    })

    test('nothing is written there: not at the start of the app, nor by a change of a setting', async () => {
        const vault = vaultWithRules()
        // the older layout's file must not take the place of the link either
        writeFileSync(join(vault, 'settings.yaml'), 'appearance: {}\n')
        breakLink(vault)
        const hadFile = existsSync(join(vault, 'rules.txt'))
        const hadInner = existsSync(join(vault, 'way', 'settings.yaml'))
        const link = readlinkSync(join(vault, '.settings'))
        expect(await reconcileSettings(vault)).toBe(false)
        const writes = [
            () => initializeSettings(vault),
            () => setFolderVisibility(vault, 'Other', 'hidden'),
            () => setSettingInFile(vault, ['appearance', 'theme'], 'ink'),
            () => carryFolderRules(vault, 'Private', 'Open'),
        ]
        for (const write of writes) await expect(write()).rejects.toThrow(problem)
        await unsetSettingInFile(vault, ['appearance', 'theme'])
        expect(lstatSync(join(vault, '.settings')).isSymbolicLink()).toBe(true)
        expect(readlinkSync(join(vault, '.settings'))).toBe(link)
        expect(existsSync(join(vault, 'way', 'settings.yaml'))).toBe(hadInner)
        expect(existsSync(join(vault, 'rules.txt'))).toBe(hadFile)
        expect(readFileSync(join(vault, 'settings.yaml'), 'utf8')).toBe('appearance: {}\n')
    })
})

test('an agent’s command is refused in such a vault, also one inside another', async () => {
    const vault = vaultWithRules()
    const outer = tempDir('dead-settings-outer-')
    writeFileSync(join(outer, '.settings'), '')
    const inner = join(outer, 'inner')
    mkdirSync(inner)
    symlinkSync('gone/rules', join(inner, '.settings'))
    rmSync(join(vault, 'way'), { recursive: true })
    for (const v of [vault, inner]) {
        const gate = await gateCliArgs(['file', 'read', 'Private/diary.md', '--vault', v], { BISMUTH_MCP_CHANNEL: 'chat' })
        expect(gate).toMatchObject({ allowed: false })
    }
})

test('no settings at all, and an older layout in a folder, still hide nothing', async () => {
    const vault = tempDir('dead-settings-none-')
    expect(await readFolderVisibilityResult(vault)).toEqual({ ok: true, map: {} })
    mkdirSync(join(vault, '.settings'))
    expect(await readFolderVisibilityResult(vault)).toEqual({ ok: true, map: {} })
})

test('a link to settings that name no rule, and one to a folder with older settings, are read as ever', async () => {
    const vault = vaultWithRules()
    writeFileSync(join(vault, 'rules.txt'), '# nothing set\n')
    expect(readFolderVisibilitySync(vault)).toEqual({ ok: true, map: {} })
    writeFileSync(join(vault, 'way/settings.yaml'), RULES)
    pointAt(vault, 'way')
    expect(await readFolderVisibilityResult(vault)).toEqual({ ok: true, map: { Private: 'hidden' } })
    expect(await vaultSection.check(fakeCtx({ vault }))).not.toContainEqual(expect.objectContaining({ id: 'vault.settings-link' }))
})

test('an empty .settings that is no link hides nothing', () => {
    const vault = tempDir('dead-settings-plain-')
    writeFileSync(join(vault, '.settings'), '')
    expect(readFolderVisibilitySync(vault)).toEqual({ ok: true, map: {} })
})

test('the doctor names the link', async () => {
    const vault = vaultWithRules()
    expect(await vaultSection.check(fakeCtx({ vault }))).toEqual([])
    unlinkSync(join(vault, 'rules.txt'))
    const found = await vaultSection.check(fakeCtx({ vault }))
    expect(found.map(f => [f.id, f.severity])).toEqual([['vault.settings-link', 'error']])
})

test('an older settings.yaml that is a link to nothing is not hidden by a new .settings', async () => {
    for (const seed of [undefined, '# nothing set\n']) {
        const vault = tempDir('dead-settings-older-')
        symlinkSync('gone/rules', join(vault, 'settings.yaml'))
        if (seed !== undefined) writeFileSync(join(vault, '.settings'), seed)
        await reconcileSettings(vault)
        expect(setSettingInFile(vault, ['appearance', 'theme'], 'ink')).rejects.toThrow('settings.yaml is a link that leads to nothing')
        expect((await readFolderVisibilityResult(vault)).ok).toBe(false)
        expect(existsSync(join(vault, '.settings'))).toBe(seed !== undefined)
        expect((await vaultSection.check(fakeCtx({ vault }))).map(f => f.id)).toContain('vault.settings-link')
    }
})

test('settings in use are changed as ever beside an older link to nothing', async () => {
    const vault = tempDir('dead-settings-beside-')
    symlinkSync('gone/rules', join(vault, 'settings.yaml'))
    writeFileSync(join(vault, '.settings'), RULES)
    await setSettingInFile(vault, ['appearance', 'theme'], 'ink')
    expect(readFileSync(join(vault, '.settings'), 'utf8')).toContain('theme: ink')
    expect(readFolderVisibilitySync(vault)).toEqual({ ok: true, map: { Private: 'hidden' } })
})

test('rules whose link comes and goes never read as none', async () => {
    const vault = vaultWithRules()
    const flap = `const { rmdirSync, mkdirSync } = require('node:fs'); process.stdout.write('go'); for (;;) { rmdirSync('way'); mkdirSync('way') }`
    const child = Bun.spawn([process.execPath, '-e', flap], { cwd: vault, stdout: 'pipe' })
    try {
        await child.stdout.getReader().read()
        const read = Array.from({ length: 20_000 }, () => readFolderVisibilitySync(vault))
        expect(read.filter(r => r.ok && r.map.Private !== 'hidden')).toEqual([])
    } finally {
        child.kill('SIGKILL')
    }
}, 30_000)
