// What this machine has that a test needs, for `test.skipIf`: a test that cannot run here says so instead of failing.
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkSandboxWrapperAvailability } from '../../src/agentBackends/sandboxWrapper'
import { CHROME } from '../../src/render/chromeSession'
import { tempDir } from '../tempDirs'

const isMac = process.platform === 'darwin'

/** Whether an agent can be held to a vault's hidden files here (`sandbox-exec`). */
export const hasSandbox = isMac && checkSandboxWrapperAvailability().available

/** Whether the app finds a Chrome to render with. On a Mac it is taken to be there, so a missing one fails. */
export const hasChrome = isMac || existsSync(CHROME)

/** Whether the disk takes names that differ in case (`A`, `a`) or in accent form (NFC, NFD) for one file. */
export function foldsNames(): boolean {
    const dir = tempDir('folds-')
    writeFileSync(join(dir, 'a\u0301'), '')
    return existsSync(join(dir, 'A\u0301')) && existsSync(join(dir, '\u00e1'))
}
