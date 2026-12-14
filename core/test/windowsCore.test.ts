// core/test/windowsCore.test.ts — the Windows branches of core, proven on any machine: each unit
// takes the platform (or a fake of what Windows does) as an argument, so none of this needs a
// Windows host. What a real Windows run still has to show is listed in the task report.
import { tempDir } from './helpers'
import { test, expect, describe } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { toPosix, samePathText, isUnderPath } from '../src/posixPath'
import { isDeniedPath, normalizeForCompare, osSandboxAvailable, noSandboxRefusalMessage, type DenyEntry } from '../src/visibility'
import { renameWithRetry, renameWithRetrySync } from '../src/atomicWrite'
import { shellCommandArgv, defaultTerminalShell, terminalShellArgs, killProcessTree } from '../src/shell'
import { chromeExecutable } from '../src/render/chromeSession'
import { installedBinaryName, windowsPathNote } from '../src/bismuthInstall'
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
        expect(shellCommandArgv('echo hi', 'win32', { ComSpec: 'C:\\Windows\\System32\\cmd.exe' })).toEqual(['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', 'echo hi'])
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
        expect(chromeExecutable('darwin')).toContain('/Applications/Google Chrome.app')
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
