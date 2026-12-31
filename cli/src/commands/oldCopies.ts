// `old-copies`: what the vault's history, the doctor's backups and the error log still hold of hidden notes
// (core/src/oldCopies), to see, keep or delete. Refused to an agent: it names hidden notes, and a delete is for good.
import type { CommandMap } from '../types'
import { bool, fail, out, positionals, requireVault } from '../args'
import { toPosix } from '../../../core/src/posixPath'
import { deleteOldCopies, findEach, followOldCopies, keepAsked } from '../../../core/src/oldCopies'
import { hiddenNow } from '../../../core/src/oldCopies/state'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'

export const commands: CommandMap = {
    'old-copies': {
        summary: 'List the old copies of hidden notes in the vault history, the repair backups and the error log, and keep or delete them',
        usage: '[<hidden note or folder>] [--keep | --delete] [--vault <dir>] [--pretty]',
        args: { positionals: ['path'], flags: { keep: 'bool', delete: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            if (cliIsAgentHand()) fail("old-copies is the person's own command: it names hidden notes")
            const vault = requireVault(args)
            const [given] = positionals(args)
            const path = given && toPosix(given).replace(/^\.\//, '').replace(/\/+$/, '')
            if (bool(args, 'keep') && bool(args, 'delete')) fail('give --keep or --delete, not both')
            const now = await hiddenNow(vault)
            const paths = path ? [path] : [...now.folders, ...now.notes.filter(n => !now.folders.some(f => n.startsWith(`${f}/`)))]
            if (path && !now.folders.includes(path) && !now.isHidden(path, 'chat')) fail(`${path} is not hidden, so nothing of it is kept apart`)
            // each delete names its note: one for all of them would be too easy to run by mistake
            if (bool(args, 'delete')) {
                if (!path) fail('name the hidden note or folder whose old copies to delete')
                return out(await deleteOldCopies(vault, [path!]), args)
            }
            await followOldCopies(vault)
            if (bool(args, 'keep')) keepAsked(vault, path ? [path] : undefined)
            const found = await findEach(vault, paths.map(p => [p]), now)
            out(found.filter(f => f.places.length > 0), args)
        },
    },
}
