// core/test/windowsCore.test.ts — the Windows branches of core, proven on any machine: each unit
// takes the platform (or a fake of what Windows does) as an argument, so none of this needs a
// Windows host. What a real Windows run still has to show is listed in the task report.
import { tempDir } from './helpers'
import { test, expect, describe } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { toPosix, samePathText, isUnderPath } from '../src/posixPath'
import {
    buildDenyPaths,
    isDeniedPath,
    noSandboxRefusal,
    noSandboxRefusalMessage,
    normalizeForCompare,
    osSandboxAvailable,
    type DenyEntry,
} from '../src/visibility'
import { renameWithRetry, renameWithRetrySync } from '../src/atomicWrite'
import { readDeniedPath } from '../src/readDenied'
import { normalizeVaultRel, isOwnerWriteArea } from '../src/writeGate'
import { protectedPathHit } from '../src/visibilityCliGate'
import { shellCommandArgv, defaultTerminalShell, terminalShellArgs, killProcessTree } from '../src/shell'
import { chromeExecutable } from '../src/render/chromeSession'
import { installedBinaryName, windowsPathNote, installBinFiles } from '../src/bismuthInstall'
import { isBismuthOwnedPath, bismuthHomeOf, isOldHomeBismuthPath } from '../src/ownership'
import { isOurCommand } from '../src/agentBackends/mcpRegistrars'
import { cliLinkFindings } from '../src/doctor/sections/install'
import type { DoctorContext } from '../src/doctor/types'
import { agentSpawn, batchArg, claudeSdkSpawnOption } from '../src/claudeWhich'
import { installStatus, runSetup, DAEMON_UNAVAILABLE_ON_WINDOWS } from '../src/daemonInstall'
import { claudeLookupPath } from '../src/claudeWhich'
import { resolveVisibilityGate } from '../src/agentBackends/visibilityGate'
import { watchLive } from '../src/liveWatch'
import { resolveOpenTarget } from '../src/openTarget'

describe('posix form at the file-system boundary', () => {
    test('Windows backslashes become /, other platforms are untouched', () => {
        expect(toPosix('notes\\sub\\a.md', 'win32')).toBe('notes/sub/a.md')
        expect(toPosix('notes\\sub\\a.md', 'darwin')).toBe('notes\\sub\\a.md')
        expect(toPosix('a/b.md', 'win32')).toBe('a/b.md')
    })

    test('samePathText folds slash and case on Windows only', () => {
        const long = 'C:/Users/runneradmin/AppData/Temp/v'
        const short = 'c:\\users\\RunnerAdmin\\appdata\\temp\\v\\'
        expect(samePathText(long, short, 'win32')).toBe(true)
        expect(samePathText(long, short, 'linux')).toBe(false)
        expect(samePathText('C:/a', 'C:/b', 'win32')).toBe(false)
    })

    test('a watcher event with backslashes reaches onChange with /', () => {
        const root = tempDir('win-watch-')
        let emit: (event: string, filename: string | null) => void = () => {}
        const seen: Array<string | null> = []
        const w = watchLive(root, f => seen.push(f), {
            platform: 'win32',
            watchFn: ((_r: string, _o: unknown, cb: typeof emit) => {
                emit = cb
                return { close() {} }
            }) as never,
        })
        try {
            emit('change', 'topics\\rent.md')
            expect(seen).toEqual(['topics/rent.md'])
        } finally {
            w.close()
        }
    })
})

describe('visibility on Windows paths', () => {
    const abs = 'C:\\Users\\m\\Vault\\Private\\secret.md'
    const entries: DenyEntry[] = [{ rel: 'Private/secret.md', abs }]
    const denied = (c: string) => isDeniedPath(entries, c, 'win32')

    test('a hidden note is denied under either separator, any case, a drive path and the \\\\?\\ form', () => {
        for (const c of [
            'Private/secret.md',
            'Private\\secret.md',
            'PRIVATE\\Secret.MD',
            abs,
            'c:/users/m/vault/private/secret.md',
            '\\\\?\\C:\\Users\\m\\Vault\\Private\\secret.md',
            '..\\Vault\\Private\\secret.md',
            'Private\\.\\secret.md',
            'Private\\x\\..\\secret.md',
        ])
            expect(denied(c), c).toBe(true)
    })

    test('a visible note beside it, or the same name on another drive, is not denied', () => {
        for (const c of ['Public\\a.md', 'Private\\other.md', 'D:\\Users\\m\\Vault\\Private\\secret.md', 'Private'])
            expect(denied(c), c).toBe(false)
    })

    test('off Windows a backslash stays a file-name character (macOS and Linux behaviour is unchanged)', () => {
        expect(isDeniedPath(entries, 'Private\\secret.md', 'darwin')).toBe(false)
        expect(normalizeForCompare('a\\b', 'linux')).toBe('a\\b')
    })

    test('every Windows alias of a hidden note is denied, and nothing outside the vault is', () => {
        const root = 'C:\\Users\\m\\Vault'
        const e: DenyEntry[] = [{ rel: 'Private/secret.md', abs: `${root}\\Private\\secret.md` }]
        for (const c of [
            '/Users/m/Vault/Private/secret.md', // the vault's own drive, forward slashes
            '\\Users\\m\\Vault\\Private\\secret.md', // the vault's own drive
            'C:Private\\secret.md', // drive-relative
            'Private/secret.md::$DATA',
            'Private/secret.md.',
            'Private/secret.md ',
            'Private./secret.md',
            'Private::$INDEX_ALLOCATION/secret.md',
            'PRIVATE/SECRET.md::$data',
            '\\\\?\\C:\\Users\\m\\Vault\\Private\\secret.md',
            '\\\\?\\c:\\users\\m\\vault\\private\\secret.md.',
            '\\\\.\\C:\\Users\\m\\Vault\\Private\\secret.md',
        ])
            expect(isDeniedPath(e, c, 'win32'), c).toBe(true)
        for (const c of ['Public/a.md', 'Private/other.md', 'D:\\Users\\m\\Vault\\Private\\secret.md', 'Private::$DATA'])
            expect(isDeniedPath(e, c, 'win32'), c).toBe(false)
    })

    test('a UNC vault is matched under \\\\?\\UNC\\ and \\\\server\\ spellings', () => {
        const e: DenyEntry[] = [{ rel: 'Private/secret.md', abs: '\\\\srv\\share\\Vault\\Private\\secret.md' }]
        for (const c of [
            '\\\\srv\\share\\Vault\\Private\\secret.md',
            '\\\\?\\UNC\\srv\\share\\Vault\\Private\\secret.md',
            '\\\\?\\unc\\SRV\\Share\\vault\\private\\SECRET.md',
            'Private\\secret.md::$DATA',
        ])
            expect(isDeniedPath(e, c, 'win32'), c).toBe(true)
        expect(isDeniedPath(e, '\\\\srv\\other\\Vault\\Private\\secret.md', 'win32')).toBe(false)
    })

    test('macOS and Linux keep a backslash, a colon and a trailing dot as file-name characters', () => {
        const e: DenyEntry[] = [{ rel: 'Private/secret.md', abs: '/v/Private/secret.md' }]
        for (const p of ['darwin', 'linux'] as const) {
            for (const c of ['Private/secret.md::$DATA', 'Private/secret.md.', 'Private./secret.md', 'C:Private/secret.md', 'Private\\secret.md'])
                expect(isDeniedPath(e, c, p), `${p} ${c}`).toBe(false)
            expect(isDeniedPath(e, 'private/SECRET.md', p)).toBe(true)
            expect(normalizeForCompare('a:b./c.', p)).toBe('a:b./c.')
        }
    })

    test('an 8.3 short name is checked as it really resolves, and refused when it resolves to nothing', () => {
        const real = (rel: string) => (rel === 'PRIVAT~1/secret.md' ? 'Private/secret.md' : null)
        expect(readDeniedPath(entries, 'PRIVAT~1/secret.md', real, 'win32')).toBe(true)
        expect(readDeniedPath(entries, 'PRIVAT~2/new.md', real, 'win32')).toBe(true)
        expect(readDeniedPath(entries, 'Public/a.md', real, 'win32')).toBe(false)
        expect(readDeniedPath(entries, 'Public/a.md', () => 'Private/secret.md', 'win32')).toBe(true)
        // a tilde is an ordinary character on macOS and Linux, and a path is checked as it resolves there too
        expect(readDeniedPath(entries, 'PRIVAT~2/new.md', real, 'darwin')).toBe(false)
        expect(readDeniedPath(entries, 'Public/link.md', () => 'Private/secret.md', 'darwin')).toBe(true)
        expect(readDeniedPath(entries, 'Private/secret.md', real, 'linux')).toBe(true)
    })

    test('a drive-letter path does not climb above its drive', () => {
        expect(normalizeForCompare('C:\\a\\..\\..\\b', 'win32')).toBe('c:/b')
    })
})

describe('chat with hidden notes and no OS sandbox', () => {
    const vault = () => {
        const root = tempDir('win-gate-')
        mkdirSync(join(root, 'Private'), { recursive: true })
        writeFileSync(join(root, 'Private', 'secret.md'), '---\nvisibility: hidden\n---\nSENTINEL-W\n')
        return root
    }

    test('Windows has no sandbox; macOS and Linux do', () => {
        expect(osSandboxAvailable('win32')).toBe(false)
        expect(osSandboxAvailable('darwin')).toBe(true)
        expect(osSandboxAvailable('linux')).toBe(true)
    })

    test('Claude Code is refused for a vault with hidden notes on Windows, allowed elsewhere; the message names no note', async () => {
        const root = vault()
        const win = await resolveVisibilityGate('claude', 'chat', root, 'win32')
        if (win.allowed) throw new Error('expected a refusal')
        expect(win.message).toContain('Windows has no OS sandbox')
        expect(win.message).not.toContain('secret')
        expect((await resolveVisibilityGate('claude', 'chat', root, 'darwin')).allowed).toBe(true)
    })

    test('a vault that hides nothing still chats on Windows', async () => {
        const root = tempDir('win-gate-open-')
        writeFileSync(join(root, 'a.md'), 'ordinary\n')
        expect((await resolveVisibilityGate('claude', 'chat', root, 'win32')).allowed).toBe(true)
    })

    test('the refusal text counts notes and chats, never names them', () => {
        expect(noSandboxRefusalMessage(2, 1)).toContain('2 notes and 1 chat')
    })

    test('a hidden folder with nothing in it blocks the chat on Windows and says a hidden folder does, not 0 notes', async () => {
        const root = tempDir('win-empty-')
        mkdirSync(join(root, 'Private'))
        writeFileSync(join(root, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const entries = await buildDenyPaths(root, 'chat')
        const message = noSandboxRefusal(entries, 'win32')
        if (message === null) throw new Error('expected a refusal')
        expect(message).toContain('hidden folder')
        expect(message).not.toContain('0 notes')
        expect(message).not.toContain('Private')
        expect(noSandboxRefusal(entries, 'darwin')).toBeNull()
        expect(noSandboxRefusalMessage(0)).toContain('hidden folder')
    })

    test('the chat gate refuses a hidden folder with nothing in it on Windows, with the same words', async () => {
        const root = tempDir('win-gate-empty-')
        mkdirSync(join(root, 'Private'))
        writeFileSync(join(root, '.settings'), 'folderVisibility:\n  Private: hidden\n')
        const verdict = await resolveVisibilityGate('claude', 'chat', root, 'win32')
        expect(verdict.allowed).toBe(false)
        if (verdict.allowed) return
        expect(verdict.message).toContain('hidden folder')
        expect(verdict.message).not.toContain('0 notes')
        expect((await resolveVisibilityGate('claude', 'chat', root, 'darwin')).allowed).toBe(true)
    })

    test('a vault that hides nothing is not refused on Windows', async () => {
        const root = tempDir('win-open-')
        writeFileSync(join(root, 'a.md'), 'ordinary\n')
        expect(noSandboxRefusal(await buildDenyPaths(root, 'chat'), 'win32')).toBeNull()
    })

    test('hidden notes are counted in the refusal on Windows', async () => {
        const root = vault()
        expect(noSandboxRefusal(await buildDenyPaths(root, 'chat'), 'win32')).toContain('1 note off-limits')
    })
})

describe('atomic write over a file another process holds open', () => {
    const eperm = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })

    test('Windows retries EPERM, then lands', async () => {
        let calls = 0
        await renameWithRetry('a', 'b', async () => { if (++calls < 4) throw eperm() }, { platform: 'win32', delaysMs: [0, 0, 0, 0] })
        expect(calls).toBe(4)
        calls = 0
        renameWithRetrySync('a', 'b', () => { if (++calls < 3) throw eperm() }, { platform: 'win32', delaysMs: [0, 0, 0] })
        expect(calls).toBe(3)
    })

    test('it fails with the original error once the retries run out', async () => {
        let calls = 0
        const run = renameWithRetry('a', 'b', async () => { calls++; throw eperm() }, { platform: 'win32', delaysMs: [0, 0] })
        await expect(run).rejects.toThrow('EPERM')
        expect(calls).toBe(3)
    })

    test('off Windows an EPERM is final at once, and a non-lock error is never retried', async () => {
        let calls = 0
        await expect(renameWithRetry('a', 'b', async () => { calls++; throw eperm() }, { platform: 'linux', delaysMs: [0, 0] })).rejects.toThrow()
        expect(calls).toBe(1)
        calls = 0
        const enoent = () => { calls++; throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) }
        expect(() => renameWithRetrySync('a', 'b', enoent, { platform: 'win32', delaysMs: [0, 0] })).toThrow('ENOENT')
        expect(calls).toBe(1)
    })
})

describe('shells and process trees per platform', () => {
    test('a command runs through /bin/sh on POSIX and cmd.exe on Windows', () => {
        expect(shellCommandArgv('echo hi', 'darwin')).toEqual(['/bin/sh', '-c', 'echo hi'])
        expect(shellCommandArgv('echo hi', 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' })).toEqual(['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', '"echo hi"'])
        // `/s` strips exactly the outer pair, so a command with inner quotes reaches cmd as written
        expect(shellCommandArgv('git log --format="%h %s"', 'win32', {})).toEqual(['cmd.exe', '/d', '/s', '/c', '"git log --format="%h %s""'])
        expect(shellCommandArgv('echo hi', 'win32', {})[0]).toBe('cmd.exe')
    })

    test('a terminal opens PowerShell on Windows when SHELL is unset, and keeps SHELL when set', () => {
        expect(defaultTerminalShell({}, 'win32')).toBe('powershell.exe')
        expect(defaultTerminalShell({}, 'linux')).toBe('/bin/sh')
        expect(defaultTerminalShell({ SHELL: '/bin/zsh' }, 'darwin')).toBe('/bin/zsh')
        expect(defaultTerminalShell({ SHELL: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' }, 'win32')).toContain('pwsh.exe')
    })

    test('-l is a POSIX login shell; Windows shells take no -l', () => {
        expect(terminalShellArgs('/bin/zsh', 'darwin')).toEqual(['-l'])
        expect(terminalShellArgs('powershell.exe', 'win32')).toEqual(['-NoLogo'])
        expect(terminalShellArgs('C:\\Windows\\System32\\cmd.exe', 'win32')).toEqual([])
    })

    test('a tree is stopped with taskkill /T on Windows and a group kill elsewhere', () => {
        const ran: string[][] = []
        const killed: Array<[number, string]> = []
        killProcessTree(42, 'win32', (c, a) => ran.push([c, ...a]), (p, s) => killed.push([p, s]))
        expect(ran).toEqual([['taskkill', '/pid', '42', '/T', '/F']])
        expect(killed).toEqual([])
        killProcessTree(42, 'linux', (c, a) => ran.push([c, ...a]), (p, s) => killed.push([p, s]))
        expect(killed).toEqual([[-42, 'SIGKILL']])
    })

    test('Chrome is found in Program Files on Windows', () => {
        expect(chromeExecutable('win32', { ProgramFiles: 'C:\\Program Files' })).toBe('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')
        expect(chromeExecutable('darwin', {})).toContain('/Applications/Google Chrome.app')
    })

    test.skipIf(process.platform === 'win32')('Chrome is found on PATH on Linux, and BISMUTH_CHROME names another', () => {
        const [a, b] = [tempDir('chrome-a-'), tempDir('chrome-b-')]
        const program = (path: string, mode = 0o755) => writeFileSync(path, '', { mode })
        program(join(a, 'chromium'))
        program(join(a, 'google-chrome'), 0o644)
        const env = { PATH: `${a}:relative::${b}` }
        expect(chromeExecutable('linux', env)).toBe(join(a, 'chromium'))
        program(join(b, 'google-chrome-stable'))
        expect(chromeExecutable('linux', env)).toBe(join(b, 'google-chrome-stable'))
        expect(chromeExecutable('linux', {})).toBe('/opt/google/chrome/chrome')
        expect(chromeExecutable('linux', { ...env, BISMUTH_CHROME: '/x/chrome' })).toBe('/x/chrome')
    })

    test('PATH entries are joined with ; on Windows and no POSIX dir is added', () => {
        const p = claudeLookupPath({ PATH: 'C:\\Windows;C:\\bin', APPDATA: 'C:\\Users\\m\\AppData\\Roaming' }, 'win32')
        expect(p.startsWith('C:\\Windows;C:\\bin;')).toBe(true)
        expect(p).toContain('npm')
        expect(p).not.toContain('/usr/bin')
        expect(claudeLookupPath({ PATH: '/x' }, 'linux').startsWith('/x:/opt/homebrew/bin')).toBe(true)
    })
})

describe('machine-wide install on Windows', () => {
    test('binaries are .exe on Windows only', () => {
        expect(installedBinaryName('bismuth', 'win32')).toBe('bismuth.exe')
        expect(installedBinaryName('bismuth-mcp', 'win32')).toBe('bismuth-mcp.exe')
        expect(installedBinaryName('bismuth', 'darwin')).toBe('bismuth')
    })

    test('a bin dir off PATH is reported with the command to add it; one on PATH is silent', () => {
        const bin = 'C:\\Users\\m\\.bismuth\\bin'
        const note = windowsPathNote(bin, 'C:\\Windows;C:\\Windows\\System32')
        expect(note).toContain(bin)
        expect(note).toContain('SetEnvironmentVariable')
        expect(windowsPathNote(bin, 'C:\\Windows;c:\\users\\M\\.bismuth\\bin\\')).toBeNull()
        expect(windowsPathNote(bin, undefined)).not.toBeNull()
    })
})

describe('the daemon on Windows', () => {
    test('status and setup say it is not available, without a failure to retry', async () => {
        const status = await installStatus(1000, 'win32')
        expect(status).toMatchObject({ installed: false, running: false, unavailable: DAEMON_UNAVAILABLE_ON_WINDOWS })
        const setup = await runSetup(1000, 'win32')
        expect(setup.unavailable).toBe('the daemon is not available on Windows yet')
        expect(setup.ok).toBe(false)
    })

    test('other platforms carry no unavailable marker', async () => {
        expect((await installStatus(1000, 'linux')).unavailable).toBeUndefined()
    })
})

describe('paths typed or reported on Windows', () => {
    test('isUnderPath is segment-aligned, and folds slash and case on Windows only', () => {
        expect(isUnderPath('C:\\Temp\\x\\v', 'c:/temp', 'win32')).toBe(true)
        expect(isUnderPath('C:\\Temp2\\v', 'C:\\Temp', 'win32')).toBe(false)
        expect(isUnderPath('C:\\Temp', 'C:\\Temp\\', 'win32')).toBe(true)
        expect(isUnderPath('/tmp/a', '/tmp', 'linux')).toBe(true)
        expect(isUnderPath('/tmp2/a', '/tmp', 'linux')).toBe(false)
        expect(isUnderPath('/TMP/a', '/tmp', 'linux')).toBe(false)
    })

    test('app open takes an absolute Windows path inside the vault, with either slash', async () => {
        const exists = async (rel: string) => rel === 'sub/a.md'
        for (const content of ['C:\\Users\\m\\Vault\\sub\\a.md', 'c:/users/m/vault/sub/a.md', 'sub\\a.md'])
            expect(await resolveOpenTarget('C:\\Users\\m\\Vault', content, exists, 'win32'), content).toEqual({ ok: true, content: 'sub/a.md' })
    })

    test('app open refuses a Windows path outside the vault, and the vault folder itself', async () => {
        const exists = async () => true
        for (const content of ['C:\\Users\\m\\Vault2\\a.md', 'D:\\Users\\m\\Vault\\a.md', 'C:\\Users\\m\\Vault'])
            expect((await resolveOpenTarget('C:\\Users\\m\\Vault', content, exists, 'win32')).ok, content).toBe(false)
    })
})

describe('owner-only areas on Windows paths', () => {
    test('every alias of an owner-only area is refused on win32', () => {
        for (const rel of [
            '.settings',
            '.Settings',
            '.settings::$DATA',
            '.settings.',
            '.settings ',
            '.daemon./crons.yaml',
            '.daemon::$INDEX_ALLOCATION/x',
            '.daemon\\crons.yaml',
            'C:.settings',
            '\\\\?\\C:\\.mods\\x',
            'a/../.settings.',
        ])
            expect(isOwnerWriteArea(rel, 'win32'), rel).toBe(true)
        for (const rel of ['Notes/a.md', 'settings.md', 'a/.settings'])
            expect(isOwnerWriteArea(rel, 'win32'), rel).toBe(false)
    })

    test('macOS and Linux answers are unchanged', () => {
        for (const p of ['darwin', 'linux'] as const) {
            expect(isOwnerWriteArea('.settings', p)).toBe(true)
            expect(isOwnerWriteArea('.Settings', p)).toBe(true)
            expect(isOwnerWriteArea('.settings::$DATA', p)).toBe(false)
            expect(isOwnerWriteArea('.settings.', p)).toBe(false)
            expect(normalizeVaultRel('a\\..\\.settings', p)).toBe('.settings')
            expect(normalizeVaultRel('C:x', p)).toBe('C:x')
        }
    })

    test('the CLI gate sees the same aliases', () => {
        expect(protectedPathHit(['read', '.settings::$DATA'], 'win32')).toBeDefined()
        expect(protectedPathHit(['read', '.daemon./processes/x'], 'win32')).toBeDefined()
        expect(protectedPathHit(['read', '.settings.'], 'darwin')).toBeUndefined()
        for (const short of ['SETTIN~1', 'SE1A2B~1', 'DAEMON~1/processes/x', 'DAEMON~2', '.daemon/PROCES~1/x']) {
            expect(protectedPathHit(['read', short], 'win32')).toBeDefined()
            expect(protectedPathHit(['read', short], 'darwin')).toBeUndefined()
        }
        expect(protectedPathHit(['read', 'notes~1.md'], 'win32')).toBeUndefined()
    })
})

describe('ownership and registration on Windows paths', () => {
    const exe = 'C:\\Users\\m\\.bismuth\\bin\\bismuth-mcp.exe'
    test('a Windows path under .bismuth is ours, and a lookalike is not', () => {
        expect(isBismuthOwnedPath(exe, 'bin/bismuth-mcp', 'win32')).toBe(true)
        expect(isBismuthOwnedPath('C:\\Users\\m\\.bismuth\\bin\\bismuth.EXE', 'bin/bismuth', 'win32')).toBe(true)
        expect(isBismuthOwnedPath('C:\\tools\\bismuth-mcp.exe', 'bin/bismuth-mcp', 'win32')).toBe(false)
        expect(isBismuthOwnedPath('C:\\Users\\m\\.bismuth-notes\\bin\\bismuth-mcp.exe', 'bin/bismuth-mcp', 'win32')).toBe(false)
        expect(bismuthHomeOf(exe, 'win32')).toBe('C:/Users/m')
        expect(isOldHomeBismuthPath(exe, 'bin/bismuth-mcp', 'C:\\Users\\m', 'win32')).toBe(false)
        expect(isOldHomeBismuthPath(exe, 'bin/bismuth-mcp', 'D:\\Users\\n', 'win32')).toBe(true)
    })
    test('POSIX decisions are unchanged: a backslash path is not rooted and .exe is a name', () => {
        expect(isBismuthOwnedPath(exe, 'bin/bismuth-mcp', 'darwin')).toBe(false)
        expect(isBismuthOwnedPath('/Users/m/.bismuth/bin/bismuth-mcp.exe', 'bin/bismuth-mcp', 'linux')).toBe(false)
        expect(isBismuthOwnedPath('/Users/m/.bismuth/bin/bismuth-mcp', 'bin/bismuth-mcp', 'darwin')).toBe(true)
    })
    test('a registered Windows command is recognised as ours', () => {
        expect(isOurCommand(exe, 'C:\\Users\\m\\.bismuth', 'win32')).toBe(true)
        expect(isOurCommand('D:\\x\\.bismuth\\bin\\bismuth-mcp.exe', 'C:\\Users\\m\\.bismuth', 'win32')).toBe(true)
        expect(isOurCommand('C:\\other\\bismuth-mcp.exe', 'C:\\Users\\m\\.bismuth', 'win32')).toBe(false)
        expect(isOurCommand('/opt/other/bismuth-mcp', '/Users/m/.bismuth', 'darwin')).toBe(false)
    })
    test('no source file builds the bin path without installedBinaryName', () => {
        const hits: string[] = []
        const walk = (dir: string) => {
            for (const e of readdirSync(dir, { withFileTypes: true })) {
                const p = join(dir, e.name)
                if (e.isDirectory()) walk(p)
                else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) && /'bin',\s*'bismuth(-mcp)?'\s*[,)]/.test(readFileSync(p, 'utf8')))
                    hits.push(p)
            }
        }
        walk(join(import.meta.dir, '..', 'src'))
        expect(hits).toEqual([])
    })
})

describe('the doctor on Windows', () => {
    const ctx = (home: string) =>
        ({ home, bismuthHome: join(home, '.bismuth'), platform: 'win32', linkDirs: [] }) as unknown as DoctorContext
    test('no link finding when the .exe exists and its folder is on PATH; one note otherwise', () => {
        const home = tempDir('win-doctor-')
        mkdirSync(join(home, '.bismuth', 'bin'), { recursive: true })
        writeFileSync(join(home, '.bismuth', 'bin', 'bismuth.exe'), '')
        const bin = join(home, '.bismuth', 'bin')
        expect(cliLinkFindings(ctx(home), bin)).toEqual([])
        const f = cliLinkFindings(ctx(home), 'C:\\Windows')
        expect(f).toHaveLength(1)
        expect(f[0]!.repair).toBeUndefined()
        expect(f[0]!.detail).toContain('not on your PATH')
    })
})

describe('installing over a running .exe', () => {
    test('on Windows an existing file is renamed aside, the new one lands, leftovers are swept', () => {
        const root = tempDir('win-install-')
        const src = join(root, 'src')
        const dest = join(root, 'bin')
        mkdirSync(src, { recursive: true })
        mkdirSync(dest, { recursive: true })
        writeFileSync(join(src, 'bismuth.exe'), 'new')
        writeFileSync(join(dest, 'bismuth.exe'), 'old')
        writeFileSync(join(dest, 'bismuth-mcp.exe.old-1'), 'leftover')
        installBinFiles(src, dest, 'win32', 77)
        expect(readFileSync(join(dest, 'bismuth.exe'), 'utf8')).toBe('new')
        expect(readdirSync(dest).filter(f => f.includes('.old-'))).toEqual([])
    })
    test("only Bismuth's own leftovers are swept, and in a shared folder only the recorded ones", () => {
        const root = tempDir('win-install-')
        const src = join(root, 'src')
        const dest = join(root, 'bin')
        mkdirSync(src, { recursive: true })
        mkdirSync(dest, { recursive: true })
        writeFileSync(join(src, 'bismuth.exe'), 'new')
        for (const f of ['game.exe.old-1', 'notes.old-2', 'bismuth.exe.old-3', 'bismuth.exe.old-4'])
            writeFileSync(join(dest, f), 'x')
        installBinFiles(src, dest, 'win32', 77, f => f === 'bismuth.exe.old-3')
        expect(readdirSync(dest).sort()).toEqual(['bismuth.exe', 'bismuth.exe.old-4', 'game.exe.old-1', 'notes.old-2'])
        installBinFiles(src, dest, 'win32', 77)
        expect(readdirSync(dest).sort()).toEqual(['bismuth.exe', 'game.exe.old-1', 'notes.old-2'])
    })
    test('the aside is the pid-suffixed name when the old file cannot be removed', () => {
        const root = tempDir('win-install-')
        const src = join(root, 'src')
        const dest = join(root, 'bin')
        mkdirSync(src, { recursive: true })
        mkdirSync(join(dest, 'bismuth.exe.old-77', 'busy'), { recursive: true }) // a directory: rmSync without recursive fails
        writeFileSync(join(src, 'bismuth.exe'), 'new')
        writeFileSync(join(dest, 'bismuth.exe'), 'old')
        installBinFiles(src, dest, 'win32', 78)
        expect(readFileSync(join(dest, 'bismuth.exe'), 'utf8')).toBe('new')
        expect(existsSync(join(dest, 'bismuth.exe.old-78'))).toBe(false)
    })
    test('other platforms copy over the top and leave .old files alone', () => {
        const root = tempDir('win-install-')
        const src = join(root, 'src')
        const dest = join(root, 'bin')
        mkdirSync(src, { recursive: true })
        mkdirSync(dest, { recursive: true })
        writeFileSync(join(src, 'bismuth'), 'new')
        writeFileSync(join(dest, 'bismuth.old-1'), 'keep')
        installBinFiles(src, dest, 'darwin')
        expect(readFileSync(join(dest, 'bismuth'), 'utf8')).toBe('new')
        expect(existsSync(join(dest, 'bismuth.old-1'))).toBe(true)
    })
    test('the PATH command escapes a quote in the user folder', () => {
        expect(windowsPathNote("C:\\Users\\O'Neil\\.bismuth\\bin", undefined)).toContain("+ ';C:\\Users\\O''Neil\\.bismuth\\bin'")
    })
})

describe('starting an agent installed as a .cmd', () => {
    const env = { ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
    const dir = 'C:\\Users\\m\\AppData\\Roaming\\npm'
    const shim = `${dir}\\claude.cmd`
    // what npm's cmd-shim writes for a package whose bin is a .js file
    const jsShim = `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
  SET PATHEXT=%PATHEXT:;.JS;=;%
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*
`
    const exeShim = jsShim.replace('node_modules\\@anthropic-ai\\claude-code\\cli.js', 'node_modules\\claude\\bin\\claude.exe')
    const oldShim = jsShim.replace('"%dp0%\\node_modules', '"%~dp0\\node_modules')
    const deps = (files: Record<string, string>, node: string | null = 'C:\\node\\node.exe') => ({
        readText: (p: string) => files[p] ?? null,
        exists: (p: string) => p in files,
        whichNode: () => node,
    })
    const cli = `${dir}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`
    const hostile = ['%PATH%', '"&calc', 'trailing\\', 'two\nlines', 'a b', '%COMSPEC% /c calc']

    test('a shim naming a .js file runs under node with every argument untouched, no cmd.exe', () => {
        const r = agentSpawn(shim, hostile, 'win32', env, deps({ [shim]: jsShim, [cli]: '' }))
        expect(r.cmd).toEqual(['C:\\node\\node.exe', cli, ...hostile])
        expect(r.options).toEqual({})
    })

    test('the older %~dp0 shim form is read too, and node.exe beside the shim wins', () => {
        const beside = `${dir}\\node.exe`
        const r = agentSpawn(shim, ['x'], 'win32', env, deps({ [shim]: oldShim, [cli]: '', [beside]: '' }))
        expect(r.cmd).toEqual([beside, cli, 'x'])
    })

    test('a shim naming a .exe runs it directly', () => {
        const exe = `${dir}\\node_modules\\claude\\bin\\claude.exe`
        const r = agentSpawn(shim, hostile, 'win32', env, deps({ [shim]: exeShim, [exe]: '' }))
        expect(r.cmd).toEqual([exe, ...hostile])
        expect(r.options).toEqual({})
    })

    test('an extension-less target with a node shebang runs under node; any other does not', () => {
        const bare = `${dir}\\node_modules\\claude\\bin\\claude`
        const bareShim = exeShim.replace('claude.exe', 'claude')
        const ok = agentSpawn(shim, ['x'], 'win32', env, deps({ [shim]: bareShim, [bare]: '#!/usr/bin/env node\nconsole.log(1)\n' }))
        expect(ok.cmd).toEqual(['C:\\node\\node.exe', bare, 'x'])
        const sh = agentSpawn(shim, ['x'], 'win32', env, deps({ [shim]: bareShim, [bare]: '#!/bin/sh\n' }))
        expect(sh.cmd[1]).toBe('/e:ON')
    })

    test('a target that does not exist, an unknown shim or no node falls back to cmd.exe', () => {
        for (const d of [deps({ [shim]: jsShim }), deps({ [shim]: '@echo hi\n' }), deps({}), deps({ [shim]: jsShim, [cli]: '' }, null)]) {
            const r = agentSpawn(shim, ['--print', 'a b'], 'win32', env, d)
            expect(r.cmd.slice(0, 5)).toEqual(['C:\\Windows\\System32\\cmd.exe', '/e:ON', '/v:OFF', '/d', '/c'])
            expect(r.cmd[5]).toBe(`""${shim}" "--print" "a b""`)
            expect(r.options).toEqual({ windowsVerbatimArguments: true })
        }
    })

    test('the cmd.exe fallback escapes like Rust: always quoted, %, quotes, trailing backslash', () => {
        expect(batchArg('%PATH%')).toBe('"%%cd:~,%PATH%%cd:~,%"')
        expect(batchArg('"&calc')).toBe('"""&calc"')
        expect(batchArg('trailing\\')).toBe('"trailing\\\\"')
        expect(batchArg('a\\"b')).toBe('"a\\\\""b"')
        expect(batchArg('a b')).toBe('"a b"')
        expect(batchArg('')).toBe('""')
    })

    test('the cmd.exe fallback refuses a line break or NUL; the direct path passes them through', () => {
        const d = deps({})
        for (const bad of ['two\nlines', 'cr\rhere', 'nul\0here'])
            expect(() => agentSpawn(shim, [bad], 'win32', env, d)).toThrow('line break')
        const direct = agentSpawn(shim, ['two\nlines'], 'win32', env, deps({ [shim]: jsShim, [cli]: '' }))
        expect(direct.cmd.at(-1)).toBe('two\nlines')
    })

    test('the Agent SDK starts claude from the shim target on Windows, and spawns as before elsewhere', () => {
        const calls: Array<{ file: string; args: string[]; opts: Record<string, unknown> }> = []
        const fake = ((file: string, args: string[], opts: Record<string, unknown>) => {
            calls.push({ file, args, opts })
            return { stdin: null, stdout: null }
        }) as never
        const opt = claudeSdkSpawnOption('win32', fake, env, deps({ [shim]: jsShim, [cli]: '' }))
        const signal = new AbortController().signal
        opt.spawnClaudeCodeProcess!({ command: shim, args: ['--print', '%PATH%'], cwd: 'C:\\v', env: { A: '1' }, signal })
        expect(calls).toEqual([
            {
                file: 'C:\\node\\node.exe',
                args: [cli, '--print', '%PATH%'],
                opts: { cwd: 'C:\\v', env: { A: '1' }, signal, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
            },
        ])
        // a shim of another shape goes through cmd.exe with the verbatim-arguments option
        calls.length = 0
        claudeSdkSpawnOption('win32', fake, env, deps({})).spawnClaudeCodeProcess!({ command: shim, args: ['x'], env: {}, signal })
        expect(calls[0]!.file).toBe('C:\\Windows\\System32\\cmd.exe')
        expect(calls[0]!.opts.windowsVerbatimArguments).toBe(true)
        // macOS and Linux add no option, so the SDK's own spawn runs
        for (const p of ['darwin', 'linux'] as const) expect(claudeSdkSpawnOption(p)).toEqual({})
    })

    test('everything else is untouched', () => {
        expect(agentSpawn('C:\\bin\\codex.exe', ['x'], 'win32', env)).toEqual({ cmd: ['C:\\bin\\codex.exe', 'x'], options: {} })
        expect(agentSpawn('/usr/local/bin/claude.cmd', ['x'], 'darwin')).toEqual({ cmd: ['/usr/local/bin/claude.cmd', 'x'], options: {} })
    })
})

describe('spellings Windows resolves onto a hidden path', () => {
    const root = 'C:\\Users\\m\\Vault'
    const entries: DenyEntry[] = [{ rel: 'Private/secret.md', abs: `${root}\\Private\\secret.md` }]

    // Every segment a person or a model could reach for: dots, spaces, streams, case, separators.
    const POOL = [
        '', '.', '..', '...', ' ', ':x', '..:x', '. ', 'a', 'x',
        'Private', 'PRIVATE', 'private.', 'Private ', 'Private::$DATA', 'Private::$INDEX_ALLOCATION',
        'secret.md', 'SECRET.MD', 'secret.md.', 'secret.md ', 'secret.md::$DATA', 'secret.md:x',
        '.settings', '.Settings', '.settings.', '.settings::$DATA', '.daemon', '.daemon ', '.mods', 'crons.yaml',
    ]
    const PREFIXES = ['', 'C:\\Users\\m\\Vault\\', 'c:/users/m/vault/']

    /** A seeded generator, so a failure names the same spelling on every run. */
    function rng(seed: number) {
        let t = seed >>> 0
        return () => {
            t = (t + 0x6d2b79f5) >>> 0
            let r = Math.imul(t ^ (t >>> 15), 1 | t)
            r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
            return ((r ^ (r >>> 14)) >>> 0) / 4294967296
        }
    }
    function spellings(sep: (r: () => number) => string, forms = PREFIXES): string[] {
        const r = rng(20261214)
        const out: string[] = []
        // every sequence of up to three segments, then random ones up to six long
        const walk = (acc: string[], depth: number) => {
            if (acc.length) out.push(acc.join('/'))
            if (depth === 3) return
            for (const seg of POOL) walk([...acc, seg], depth + 1)
        }
        walk([], 0)
        for (let i = 0; i < 20000; i++) {
            const n = 1 + Math.floor(r() * 6)
            const segs = Array.from({ length: n }, () => POOL[Math.floor(r() * POOL.length)]!)
            out.push(segs.map((s, j) => (j ? sep(r) : '') + s).join(''))
        }
        return out.flatMap(o => forms.map(f => f + o.replace(/\//g, () => sep(r))))
    }
    const mixed = (r: () => number) => (r() < 0.5 ? '/' : '\\')

    /** What Windows opens: `path.win32.resolve`, then each segment stripped of a stream suffix and
     *  trailing dots and spaces. The path under the vault root, lower-cased, or null outside it. */
    function windowsRel(spelling: string): string[] | null {
        const abs = win32.resolve(root, spelling)
        const rel = win32.relative(root, abs)
        if (rel === '..' || rel.startsWith('..\\') || !abs.toLowerCase().startsWith(root.toLowerCase())) return null
        return rel
            .split('\\')
            .map(seg => (seg === '.' || seg === '..' ? seg : seg.replace(/:.*$/, '').replace(/[. ]+$/, '')))
            .filter(seg => seg !== '')
            .map(seg => seg.toLowerCase())
    }

    test('anything path.win32.resolve lands on a hidden note is denied, and nothing else is', () => {
        const missed: string[] = []
        const extra: string[] = []
        let hits = 0
        for (const sp of spellings(mixed)) {
            const rel = windowsRel(sp)
            const lands = rel !== null && rel[0] === 'private' && rel[1] === 'secret.md'
            const denied = isDeniedPath(entries, sp, 'win32')
            if (lands) hits++
            if (lands && !denied && missed.length < 5) missed.push(sp)
            if (!lands && denied && extra.length < 5) extra.push(sp)
        }
        expect(missed).toEqual([])
        expect(extra).toEqual([])
        expect(hits).toBeGreaterThan(500)
    })

    test('the same holds for an owner-only area, and for a hidden folder', () => {
        const areas = ['.settings', '.daemon', '.mods']
        const dirEntries: DenyEntry[] = [{ rel: 'Private', abs: `${root}\\Private` }]
        const missed: string[] = []
        let hits = 0
        for (const sp of spellings(mixed, [''])) {
            const rel = windowsRel(sp)
            if (rel === null) continue
            const area = rel.length > 0 && areas.includes(rel[0]!)
            if (area) hits++
            if (area !== isOwnerWriteArea(sp, 'win32') && missed.length < 5) missed.push(`owner ${sp}`)
            const hidden = rel[0] === 'private'
            if (hidden && !isDeniedPath(dirEntries, sp, 'win32') && missed.length < 5) missed.push(`dir ${sp}`)
        }
        expect(missed).toEqual([])
        expect(hits).toBeGreaterThan(500)
    })

    test('the forms that slipped through before are denied', () => {
        for (const c of [
            'Private/.../../secret.md',
            'Private/:x/../secret.md',
            'Private/..:x/../secret.md',
            'Private/ /../secret.md',
            'Private\\.. \\..\\secret.md',
            'C:/Users/m/Vault/Private/.../../secret.md',
        ])
            expect(isDeniedPath(entries, c, 'win32'), c).toBe(true)
        for (const c of ['q/.../../../.settings', '.settings/:a/../x', '.daemon/.../../crons.yaml'])
            expect(isOwnerWriteArea(c, 'win32'), c).toBe(true)
        // a visible neighbour stays visible
        for (const c of ['Public/.../../a.md', 'Private/x/.../../a.md', 'Private/x/secret.md'])
            expect(isDeniedPath(entries, c, 'win32'), c).toBe(false)
    })

    test('macOS and Linux decide as POSIX resolution does, and ignore Windows spellings', () => {
        const posixRoot = '/Users/m/Vault'
        const e: DenyEntry[] = [{ rel: 'Private/secret.md', abs: `${posixRoot}/Private/secret.md` }]
        for (const platform of ['darwin', 'linux'] as const) {
            const wrong: string[] = []
            for (const sp of spellings(() => '/', ['']).filter(x => !x.startsWith('/'))) {
                const rel = posix.relative(posixRoot, posix.resolve(posixRoot, sp)).toLowerCase().split('/')
                const lands = rel[0] === 'private' && rel[1] === 'secret.md'
                if (lands !== isDeniedPath(e, sp, platform) && wrong.length < 5) wrong.push(sp)
                const area = ['.settings', '.daemon', '.mods'].includes(rel[0]!)
                if (area !== isOwnerWriteArea(sp, platform) && wrong.length < 5) wrong.push(`owner ${sp}`)
            }
            expect(wrong, platform).toEqual([])
        }
    })

    test('an 8.3 short name that could stand for a hidden path is denied by the path check itself', () => {
        for (const c of ['PRIVAT~1/secret.md', 'PRIVAT~1/SECRET~1.MD', 'Private/SECRET~1.MD', 'C:\\Users\\m\\Vault\\PRIVAT~1\\secret.md', 'PRIVAT~1\\secret.md\\more'])
            expect(isDeniedPath(entries, c, 'win32'), c).toBe(true)
        for (const c of ['Public/PRIVAT~1.md', 'Public/a.md', 'Private', 'PRIVAT~1', 'Other/SECRET~1.MD'])
            expect(isDeniedPath(entries, c, 'win32'), c).toBe(false)
        // a tilde is an ordinary character on macOS and Linux
        for (const p of ['darwin', 'linux'] as const) expect(isDeniedPath(entries, 'PRIVAT~1/secret.md', p)).toBe(false)
    })
})
