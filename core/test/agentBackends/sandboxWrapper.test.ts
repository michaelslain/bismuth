import { tempDir } from '../helpers'
import { test, expect, describe } from 'bun:test'
import { existsSync, lstatSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    buildSeatbeltProfile,
    wrapArgv,
    materializeSandboxProfile,
    checkSandboxWrapperAvailability,
    describeSandboxWrapperUnavailable,
    isSandboxApplyFailure,
    SANDBOX_APPLY_FAILURE_EXIT_CODE,
} from '../../src/agentBackends/sandboxWrapper'
import { useTempHome } from '../support/tempHome'

useTempHome()

describe('buildSeatbeltProfile', () => {
    test('permissive-except header, one subpath deny per path', () => {
        const profile = buildSeatbeltProfile([
            '/vault/secret.md',
            '/vault/.git',
        ])
        expect(profile).toContain('(version 1)')
        expect(profile).toContain('(allow default)')
        expect(profile).toContain('(deny file-read* file-write* file-link (subpath "/vault/.git"))')
        expect(profile).toContain(
            '(deny file-read* file-write* file-link (subpath "/vault/secret.md"))',
        )
    })

    test('a denied path cannot be written, linked or moved, and the profile folder is held the same way', () => {
        const profile = buildSeatbeltProfile(['/vault/a.md'], '/vault/.daemon/tmp/sandbox')
        expect(profile).toContain('(deny file-read* file-write* file-link (subpath "/vault/a.md"))')
        expect(profile).toContain('(deny file-write* (subpath "/vault/.daemon/tmp/sandbox"))')
        for (const dir of ['/vault/.daemon/tmp/sandbox', '/vault/.daemon/tmp', '/vault/.daemon', '/vault'])
            expect(profile).toContain(`(deny file-write-unlink (literal "${dir}"))`)
        for (const rule of ['(deny job-creation)', '(deny lsopen)', '(deny appleevent-send)'])
            expect(profile).toContain(rule)
    })

    test('empty input denies no path', () => {
        expect(buildSeatbeltProfile([])).not.toContain('file-read*')
    })

    test('a folder above a denied path cannot be renamed, the vault root included', () => {
        const profile = buildSeatbeltProfile(['/vault/Open/secret.md'])
        for (const dir of ['/vault/Open', '/vault'])
            expect(profile).toContain(`(deny file-write-unlink (literal "${dir}"))`)
    })

    test('deduplicates and sorts — same logical set is byte-identical regardless of input order', () => {
        const a = buildSeatbeltProfile([
            '/vault/b.md',
            '/vault/a.md',
            '/vault/b.md',
        ])
        const b = buildSeatbeltProfile(['/vault/a.md', '/vault/b.md'])
        expect(a).toBe(b)
    })

    test('escapes double quotes and backslashes in a path', () => {
        const profile = buildSeatbeltProfile([
            '/vault/weird "quoted" \\ name.md',
        ])
        expect(profile).toContain(
            '(deny file-read* file-write* file-link (subpath "/vault/weird \\"quoted\\" \\\\ name.md"))',
        )
    })

    test('handles a path with spaces and non-ASCII characters verbatim (no extra escaping needed)', () => {
        const profile = buildSeatbeltProfile([
            '/vault/naïve folder/secret été.md',
        ])
        expect(profile).toContain(
            '(subpath "/vault/naïve folder/secret été.md")',
        )
    })
})

describe('wrapArgv', () => {
    test('returns argv UNCHANGED when profilePath is null', () => {
        expect(wrapArgv(['opencode', 'run', 'hi'], null)).toEqual([
            'opencode',
            'run',
            'hi',
        ])
    })

    test('prefixes sandbox-exec -f <profile> when a profile path is given', () => {
        expect(
            wrapArgv(
                ['opencode', 'run', 'hi'],
                '/vault/.daemon/tmp/visibility-abc123.sb',
            ),
        ).toEqual([
            '/usr/bin/sandbox-exec',
            '-f',
            '/vault/.daemon/tmp/visibility-abc123.sb',
            'opencode',
            'run',
            'hi',
        ])
    })

    test('honors a custom sandbox-exec path (test seam)', () => {
        expect(wrapArgv(['x'], '/p.sb', '/custom/sandbox-exec')).toEqual([
            '/custom/sandbox-exec',
            '-f',
            '/p.sb',
            'x',
        ])
    })

    test('never mutates the input array', () => {
        const argv = ['opencode', 'run']
        wrapArgv(argv, '/p.sb')
        expect(argv).toEqual(['opencode', 'run'])
    })
})

describe('checkSandboxWrapperAvailability', () => {
    test('P1: unavailable on a non-darwin platform, even with sandbox-exec present', () => {
        const r = checkSandboxWrapperAvailability({
            platform: 'linux',
            sandboxExecPath: __filename,
        })
        expect(r).toEqual({ available: false, reason: 'unsupported-platform' })
    })

    test('P2: unavailable when the backend self-sandboxes, even on darwin with sandbox-exec present', () => {
        const r = checkSandboxWrapperAvailability({
            platform: 'darwin',
            sandboxExecPath: __filename,
            selfSandboxes: true,
        })
        expect(r).toEqual({
            available: false,
            reason: 'backend-self-sandboxes',
        })
    })

    test('P1: unavailable when sandbox-exec is missing on darwin', () => {
        const r = checkSandboxWrapperAvailability({
            platform: 'darwin',
            sandboxExecPath: '/does/not/exist/sandbox-exec',
        })
        expect(r).toEqual({ available: false, reason: 'sandbox-exec-missing' })
    })

    test('available: darwin + sandbox-exec present + not self-sandboxing', () => {
        const r = checkSandboxWrapperAvailability({
            platform: 'darwin',
            sandboxExecPath: __filename,
            selfSandboxes: false,
        })
        expect(r).toEqual({ available: true })
    })

    test('defaults consult the real process.platform / SANDBOX_EXEC_PATH when opts are omitted', () => {
        // Just asserts it doesn't throw and returns a well-shaped result on THIS machine.
        const r = checkSandboxWrapperAvailability()
        expect(typeof r.available).toBe('boolean')
    })
})

describe('describeSandboxWrapperUnavailable', () => {
    test('names a mechanism only for the specific reason given — never overclaims', () => {
        expect(
            describeSandboxWrapperUnavailable('unsupported-platform'),
        ).toMatch(/macOS/)
        expect(
            describeSandboxWrapperUnavailable('sandbox-exec-missing'),
        ).toMatch(/sandbox-exec/)
        expect(
            describeSandboxWrapperUnavailable('backend-self-sandboxes'),
        ).toMatch(/own OS sandbox/)
    })
})

describe('isSandboxApplyFailure', () => {
    test('true only for exit 71, false for null/undefined/other codes', () => {
        expect(isSandboxApplyFailure(SANDBOX_APPLY_FAILURE_EXIT_CODE)).toBe(
            true,
        )
        expect(isSandboxApplyFailure(71)).toBe(true)
        expect(isSandboxApplyFailure(0)).toBe(false)
        expect(isSandboxApplyFailure(1)).toBe(false)
        expect(isSandboxApplyFailure(null)).toBe(false)
        expect(isSandboxApplyFailure(undefined)).toBe(false)
    })
})

describe('materializeSandboxProfile', () => {
    test('returns null and writes nothing for an empty deny list', async () => {
        const vault = tempDir('bismuth-sandboxwrapper-')
        const path = await materializeSandboxProfile(vault, [])
        expect(path).toBeNull()
        expect(existsSync(join(vault, '.daemon', 'tmp'))).toBe(false)
    })

    test('writes a 0600 profile file under <vault>/.daemon/tmp/sandbox and returns its path', async () => {
        const vault = tempDir('bismuth-sandboxwrapper-')
        const path = await materializeSandboxProfile(vault, [
            '/vault/secret.md',
        ])
        expect(path).not.toBeNull()
        expect(path as string).toMatch(
            /\.daemon\/tmp\/sandbox\/visibility-[0-9a-f]{16}\.sb$/,
        )
        const content = readFileSync(path as string, 'utf-8')
        expect(content).toContain(
            '(deny file-read* file-write* file-write-create (subpath "/vault/secret.md"))',
        )
        const mode = statSync(path as string).mode & 0o777
        expect(mode).toBe(0o600)
    })

    test('content-addressed: the SAME deny set reuses the same file path across calls', async () => {
        const vault = tempDir('bismuth-sandboxwrapper-')
        const a = await materializeSandboxProfile(vault, [
            '/vault/secret.md',
            '/vault/other.md',
        ])
        const b = await materializeSandboxProfile(vault, [
            '/vault/other.md',
            '/vault/secret.md',
        ]) // different order
        expect(a).toBe(b)
    })

    test('an unchanged deny set does not rewrite the existing profile file', async () => {
        const vault = tempDir('bismuth-sandboxwrapper-')
        const a = (await materializeSandboxProfile(vault, [
            '/vault/secret.md',
        ])) as string
        const old = new Date('2020-01-01T00:00:00Z')
        utimesSync(a, old, old)
        const b = await materializeSandboxProfile(vault, ['/vault/secret.md'])
        expect(b).toBe(a)
        expect(statSync(a).mtimeMs).toBe(old.getTime())
    })

    test('a different deny set produces a different file', async () => {
        const vault = tempDir('bismuth-sandboxwrapper-')
        const a = await materializeSandboxProfile(vault, ['/vault/secret.md'])
        const b = await materializeSandboxProfile(vault, ['/vault/other.md'])
        expect(a).not.toBe(b)
    })
})

describe('materializeSandboxProfile tampering', () => {
    test('a profile file rewritten by the agent is replaced before the next use', async () => {
        const root = tempDir('sw-tamper-')
        const path = (await materializeSandboxProfile(root, ['/vault/a.md']))!
        const good = readFileSync(path, 'utf8')
        writeFileSync(path, '(version 1)\n(allow default)\n')
        expect(await materializeSandboxProfile(root, ['/vault/a.md'])).toBe(path)
        expect(readFileSync(path, 'utf8')).toBe(good)
    })

    test('a profile file replaced by a symlink is replaced by a real file', async () => {
        const root = tempDir('sw-tamper-link-')
        const path = (await materializeSandboxProfile(root, ['/vault/a.md']))!
        const good = readFileSync(path, 'utf8')
        const elsewhere = join(root, 'permissive.sb')
        writeFileSync(elsewhere, '(version 1)\n(allow default)\n')
        rmSync(path)
        symlinkSync(elsewhere, path)
        await materializeSandboxProfile(root, ['/vault/a.md'])
        expect(lstatSync(path).isSymbolicLink()).toBe(false)
        expect(readFileSync(path, 'utf8')).toBe(good)
        expect(readFileSync(elsewhere, 'utf8')).toContain('allow default')
    })
})
