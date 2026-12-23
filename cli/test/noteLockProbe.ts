// Preloaded into a spawned `bismuth` (cliNoteHold.test.ts): says on stderr when the command asks
// for a lock file another process holds, so the test lets go of its hold only once it has.
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { getFileAccess, setFileAccess } from '../../core/src/fileAccess'

const real = await getFileAccess()
setFileAccess({
    ...real,
    lock: (root, rel, fn) => {
        // the lock file withFileLock makes for `rel` (core/src/files.ts)
        if (existsSync(join(root, dirname(rel), `.${basename(rel)}.lock`))) process.stderr.write('LOCK-WAIT\n')
        return real.lock!(root, rel, fn)
    },
})
