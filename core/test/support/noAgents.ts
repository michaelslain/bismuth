// core/test/support/noAgents.ts
// The agent programs of this computer, out of a test's reach: a turn or a server of one that is signed in would spend
// the person's usage, and read their chats.
import { afterAll, beforeAll } from 'bun:test'
import { chmodSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { tempDir } from '../tempDirs'

/** Has `claude`, `codex` and `opencode` end with an error in the tests of this file and in what they start. */
export function useNoAgents(): void {
    const before = process.env.PATH
    beforeAll(() => {
        const dir = tempDir('no-agents-')
        for (const name of ['claude', 'codex', 'opencode']) {
            writeFileSync(join(dir, name), '#!/bin/sh\nexit 1\n')
            chmodSync(join(dir, name), 0o755)
            if (process.platform === 'win32') writeFileSync(join(dir, `${name}.cmd`), '@exit /b 1\r\n')
        }
        process.env.PATH = `${dir}${delimiter}${before ?? ''}`
    })
    afterAll(() => {
        if (before === undefined) delete process.env.PATH
        else process.env.PATH = before
    })
}
