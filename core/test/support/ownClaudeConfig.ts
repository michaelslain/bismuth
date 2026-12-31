// core/test/support/ownClaudeConfig.ts
// What a session is started with goes by the settings that an organisation has for the person's Claude account, which are in
// their config folder. A test file that looks at those options has one of its own.
import { afterAll, beforeAll } from 'bun:test'
import { tempDir } from '../tempDirs'

export function useOwnClaudeConfig(): void {
    const before = process.env.CLAUDE_CONFIG_DIR
    beforeAll(() => void (process.env.CLAUDE_CONFIG_DIR = tempDir('claude-config-')))
    afterAll(() => {
        if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
        else process.env.CLAUDE_CONFIG_DIR = before
    })
}
