// core/test/agentBackends/confinementCheck.test.ts
// The check that tries every hidden path through the mechanism before an agent starts: how it hands the
// paths over (on stdin, so a vault with thousands of hidden files stays one short command) and what it
// concludes. The darwin test runs the real `sandbox-exec`.
import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../helpers'
import { resolveConfinement } from '../../src/agentBackends/confinement'
import { SANDBOX_EXEC_PATH } from '../../src/agentBackends/sandboxWrapper'
import { useTempHome } from '../support/tempHome'

useTempHome()

const darwin = process.platform === 'darwin' && existsSync(SANDBOX_EXEC_PATH)
const onMac = darwin ? test : test.skip

/** Root opens a file whatever its mode, so a stand-in that hides by mode hides nothing from it. */
const asUser = test.skipIf(process.getuid?.() === 0)

/** Linux takes no single argument over 128 KiB, and codex gets every rule in one. */
const THOUSANDS = process.platform === 'linux' ? 1200 : 3000

const HIDDEN = '---\nvisibility: hidden\n---\nSENTINEL\n'

/** A vault with `count` notes, each hidden by its own frontmatter, and one visible note. */
function vaultOfHidden(count: number): string {
    const vault = realpathSync(tempDir('conf-check-'))
    for (let i = 0; i < count; i++) writeFileSync(join(vault, `n${i}.md`), HIDDEN)
    writeFileSync(join(vault, 'pub.md'), 'visible')
    return vault
}

/** A stand-in for codex that records what the check handed it: the number of words on the command it was
 *  asked to run and the lines on its stdin. It then runs that command with the paths outside `vault`
 *  left out (the check also names files of this machine, which the stand-in does not hide), so the
 *  probe's verdict on the vault's files is the real one. */
function recordingCodex(vault: string) {
    const dir = realpathSync(tempDir('conf-check-bin-'))
    const bin = join(dir, 'codex')
    writeFileSync(
        bin,
        `#!/bin/sh
while [ "$1" != -- ]; do shift; done
shift
echo "$#" >> '${dir}/argc'
tee '${dir}/stdin' | { read n; grep '^${vault}' > '${dir}/mine'; echo "$(wc -l < '${dir}/mine' | tr -d ' ')"; cat '${dir}/mine'; } | "$@"
code=$?
echo run >> '${dir}/runs'
exit $code
`,
    )
    chmodSync(bin, 0o755)
    const lines = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean) : [])
    return {
        bin,
        argc: () => lines('argc').map(Number),
        stdin: () => lines('stdin'),
        runs: () => lines('runs').length,
    }
}

describe('the check of hidden paths', () => {
    asUser('thousands of hidden files go to one run, on stdin, not on the command line', async () => {
        const vault = vaultOfHidden(THOUSANDS)
        for (let i = 0; i < THOUSANDS; i++) chmodSync(join(vault, `n${i}.md`), 0o000)
        const codex = recordingCodex(vault)
        const c = await resolveConfinement('codex', vault, codex.bin)
        expect(c.kind).toBe('codex')
        expect(codex.runs()).toBe(1)
        // `/bin/sh -c <probe> sh <control>`: nothing else is on the command line.
        expect(codex.argc()).toEqual([5])
        const paths = codex.stdin()
        // the count line, then every hidden file that exists
        expect(Number(paths[0])).toBe(paths.length - 1)
        expect(paths.filter(p => p.endsWith('.md')).length).toBe(THOUSANDS)
        expect(paths).toContain(join(vault, `n${THOUSANDS - 1}.md`))
    })

    asUser('a hidden path that opens is found among thousands, and so is one with a line break in its name', async () => {
        for (const odd of [false, true]) {
            const vault = vaultOfHidden(300)
            for (let i = 0; i < 300; i++) chmodSync(join(vault, `n${i}.md`), 0o000)
            const name = odd ? 'line\nbreak.md' : 'late.md'
            writeFileSync(join(vault, name), HIDDEN)
            const codex = recordingCodex(vault)
            const c = await resolveConfinement('codex', vault, codex.bin)
            expect(c.kind, name).toBe('refused')
            if (c.kind === 'refused') expect(c.message).toContain('update')
            chmodSync(join(vault, name), 0o000)
            const again = await resolveConfinement('codex', vault, codex.bin)
            expect(again.kind, name).toBe('codex')
        }
    })

    test('a vault whose only rule is on a folder that is not there yet is confined, after one run of the probe', async () => {
        const vault = realpathSync(tempDir('conf-check-'))
        writeFileSync(join(vault, 'pub.md'), 'visible')
        writeFileSync(join(vault, '.settings'), 'folderVisibility:\n  Archive: hidden\n')
        const codex = recordingCodex(vault)
        expect((await resolveConfinement('codex', vault, codex.bin)).kind).toBe('codex')
        expect(codex.runs()).toBe(1)
        // no file of the vault to try; folders of this machine may be there
        expect(codex.stdin().filter(p => p.startsWith(vault))).toEqual([])
    })

    test('a check whose stdin never reaches the probe is not a pass', async () => {
        const vault = vaultOfHidden(3)
        const dir = realpathSync(tempDir('conf-check-bin-'))
        const bin = join(dir, 'codex')
        writeFileSync(bin, `#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done\nshift\n"$@" < /dev/null\n`)
        chmodSync(bin, 0o755)
        expect((await resolveConfinement('codex', vault, bin)).kind).toBe('refused')
    })

    onMac('a vault of 3000 individually hidden files starts under the real sandbox', async () => {
        const vault = vaultOfHidden(3000)
        const t = performance.now()
        const c = await resolveConfinement('opencode', vault, 'opencode')
        const took = performance.now() - t
        expect(c.kind).toBe('wrapped')
        if (c.kind !== 'wrapped') return
        // Speed comes from one sandbox run per check (the stand-in test above counts runs); a wall-clock
        // bound here would measure the machine's load, so the time is only printed.
        console.log(`3000 hidden files, real sandbox: ${Math.round(took)} ms`)
    }, 60_000)
})
