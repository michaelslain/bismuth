// The Finder's tags and labels, on a Mac: an import brings them along, whoever runs it.
import { expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from '../../core/test/helpers'
import { isolateCliEnv, SPAWN_TIMEOUT_MS } from './cliHarness'

isolateCliEnv()

const TAGS = 'com.apple.metadata:_kMDItemUserTags'
const INFO = 'com.apple.FinderInfo'
const ENCODING = 'com.apple.TextEncoding'
const RED = '62706c6973743030a101555265640a3608' // any bytes do: they are copied as they are
/** The red label, and a flag beside it that says the file has an icon of its own. */
const infoWith = (flags: string) => `${'00'.repeat(8)}${flags}${'00'.repeat(22)}`

function xattr(...args: string[]): string {
    const done = Bun.spawnSync(['xattr', ...args], { stderr: 'ignore' })
    return done.stdout.toString().replace(/\s/g, '').toLowerCase()
}

for (const who of ['person', 'agent'] as const)
    test.skipIf(process.platform !== 'darwin')(`the import of ${who === 'person' ? 'a person' : 'an agent'} keeps the tags and the label of each file`, () => {
        const vault = tempDir('bismuth-finder-tags-')
        const [src, out] = [join(vault, 'src'), join(vault, 'out')]
        mkdirSync(src)
        writeFileSync(join(vault, '.settings'), '')
        const files = ['note.md', 'picture.png', 'board.base']
        writeFileSync(join(src, 'note.md'), 'text')
        writeFileSync(join(src, 'picture.png'), 'pixels')
        writeFileSync(join(src, 'board.base'), 'views:\n  - type: table\n    name: All\n')
        writeFileSync(join(src, 'plain.md'), 'text')
        for (const f of files) {
            xattr('-wx', TAGS, RED, join(src, f))
            xattr('-wx', INFO, infoWith('040c'), join(src, f))
        }
        xattr('-w', ENCODING, 'utf-16;256', join(src, 'note.md'))
        const agent = who === 'agent' ? { BISMUTH_AGENT_CHANNEL: 'daemon', BISMUTH_VAULT: vault } : {}
        // a library of the system's name in the folder the command runs in is not the one it uses
        for (const name of ['libc.dylib', 'libSystem.B.dylib']) writeFileSync(join(vault, name), 'no library')
        const run = Bun.spawnSync([process.execPath, join(import.meta.dir, '../src/index.ts'), 'import', 'obsidian', src, '--out', out], {
            cwd: vault,
            env: { ...process.env, FORCE_COLOR: undefined, ...agent },
        })
        expect(run.stderr.toString()).toBe('')
        for (const f of ['note.md', 'picture.png', 'board.base.jsonl']) {
            expect(xattr('-px', TAGS, join(out, f))).toBe(RED)
            // the picture of a person is copied by the system, with all there is
            expect([infoWith('000c'), infoWith('040c')]).toContain(xattr('-px', INFO, join(out, f)))
        }
        expect(xattr(join(out, 'note.md'))).not.toContain(ENCODING.toLowerCase())
        expect(xattr(join(out, 'plain.md'))).not.toContain('kmditemusertags')
    }, SPAWN_TIMEOUT_MS)
