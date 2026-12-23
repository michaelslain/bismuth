// How a codex run is stopped: the whole tree on Windows, and a leftover helper that holds stdout does
// not keep a turn open. The Windows branch is covered by its injected platform only.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as codex from '../../src/chatProviders/codex/driver'
import { makeChatFrameCollector } from '../support/chatFrameCollector'
import { tempDir } from '../tempDirs'

describe('stopRun', () => {
    const stopped = (platform: NodeJS.Platform) => {
        const calls: string[] = []
        codex.stopRun(
            { pid: 42, kill: () => void calls.push('kill') },
            platform,
            pid => void calls.push(`tree ${pid}`),
        )
        return calls
    }

    test('stops the tree on Windows and signals the run elsewhere', () => {
        expect(stopped('win32')).toEqual(['tree 42'])
        expect(stopped('darwin')).toEqual(['kill'])
    })
})

describe.skipIf(process.platform === 'win32')('a helper left holding stdout', () => {
    let vault = ''
    let savedPath: string | undefined

    beforeAll(() => {
        const bin = tempDir('bismuth-codex-helper-')
        vault = tempDir('bismuth-codex-helper-vault-')
        writeFileSync(
            join(bin, 'codex'),
            `#!/bin/bash
if [ "$1" != "exec" ]; then exit 0; fi
echo '{"type":"thread.started","thread_id":"th_1"}'
echo '{"type":"turn.completed","usage":{"input_tokens":1,"cached_input_tokens":0,"output_tokens":1}}'
sleep 20 &
exit 0
`,
        )
        chmodSync(join(bin, 'codex'), 0o755)
        savedPath = process.env.PATH
        process.env.PATH = `${bin}:${savedPath ?? ''}`
    })

    afterAll(() => {
        process.env.PATH = savedPath
    })

    test('does not keep the turn open', async () => {
        const c = makeChatFrameCollector(10_000)
        codex.sendMessage('codex-helper', 'hi', vault, c.sink)
        await c.waitFor(f => f.type === 'done')
        codex.closeChat('codex-helper')
    }, 15_000)
})
