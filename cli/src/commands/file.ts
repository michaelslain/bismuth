import type { CommandMap } from '../types'
import { requireVault, flag, bool, positionals, out, fail } from '../args'
import { stdinText } from '../stdin'
import {
    readNote,
    writeNote,
    deleteEntry,
    createEntry,
    listTree,
    checkMove,
    trashPathFor,
} from '../../../core/src/files'
import { checkedMove, holdNote, vaultRelative } from '../../../core/src/noteWriteLock'
import { moveWithLinks } from '../../../core/src/linkFix/moveLinks'
import { moveEntrySynced } from '../../../core/src/gcal/moveSynced'
import { tellAppMoved } from '../tellAppMoved'
import { noteOwn, notingOwn } from '../noteOwn'
import { normaliseBasePath } from '../../../core/src/gcal/manifest'
import { existsSync } from 'node:fs'
import { claimsLegacySyncKey } from '../../../core/src/gcal/sync'
import { SyncLocked } from '../../../core/src/gcal/lock'
import {
    agentChannel,
    agentDenyEntries,
    filterTree,
    folderRestricted,
    hiddenBy,
} from '../../../core/src/visibilityFilter'

// Google sync state is keyed by base path, so a move carries it (the bare legacy key is claimed
// only by the installed app, as core's sync does). A held sync lock is a clear CLI error.
// `undo` runs before any failure is reported.
async function moveSynced(vault: string, from: string, to: string, undo?: () => Promise<void>) {
    try {
        await moveEntrySynced(vault, from, to, {
            claimLegacy: claimsLegacySyncKey(),
        })
    } catch (e) {
        await undo?.()
        if (e instanceof SyncLocked)
            fail(`${e.message}; retry when the sync finishes`)
        throw e
    }
}

export const commands: CommandMap = {
    read: {
        summary: "Print a vault note's raw contents",
        usage: '<path> [--vault <dir>]',
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args)
            if (!path) fail('read: <path> required')
            out(await readNote(vault, path), args)
        },
    },

    write: {
        summary: 'Write a vault note (from --content or stdin)',
        usage: '<path> [--content <text>] [--vault <dir>]',
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args)
            if (!path) fail('write: <path> required')
            // Nothing supplied must never read as an empty note: only `--content ''` empties one.
            let content = flag(args, 'content')
            if (content === undefined) {
                if (bool(args, 'content')) fail('write: --content needs a value')
                content = await stdinText()
                if (content === '') fail("write: no content; pass --content '' to empty the note")
            }
            // A whole-note replace reads nothing, but a holder that read the old text and writes it back
            // after this would undo it: this write waits its turn.
            await holdNote(vault, path, () => writeNote(vault, path, content))
            noteOwn(vault, path, content)
            out({ ok: true }, args)
        },
    },

    move: {
        summary: 'Move/rename a vault entry, and the links to it with it',
        usage: '<from> <to> [--vault <dir>]',
        run: async args => {
            const vault = requireVault(args)
            const [from, to] = positionals(args)
            if (!from || !to) fail('move: <from> <to> required')
            // A move that cannot happen fails here, before the app hears of it.
            const { fromAbs } = checkMove(vault, normaliseBasePath(from), normaliseBasePath(to))
            const hidden = hiddenBy(await agentDenyEntries(vault))
            // A running app saves and repoints its open tabs first; a move that then fails before
            // the file left `from` points them back.
            if (!(await tellAppMoved(vault, from, to)))
                process.stderr.write(`warning: the app did not confirm it saved ${from}; check it for unsaved edits\n`)
            const ends = [from, to].map(p => normaliseBasePath(vaultRelative(vault, p))) as [string, string]
            const { links } = await notingOwn(vault, ends, () =>
                moveWithLinks(
                    vault,
                    ...ends,
                    () =>
                        moveSynced(vault, from, to, async () => {
                            if (existsSync(fromAbs)) await tellAppMoved(vault, to, from)
                        }),
                    { skip: hidden, agent: agentChannel() },
                ),
            )
            out({ ok: true, links }, args)
        },
    },

    delete: {
        summary: 'Move a vault entry to the trash',
        usage: '<path> [--vault <dir>]',
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args)
            if (!path) fail('delete: <path> required')
            const deleted = await checkedMove(vault, [path, trashPathFor(path)], () => notingOwn(vault, [path], async () => deleteEntry(vault, path)))
            out(deleted, args)
        },
    },

    restore: {
        summary: 'Restore a trashed entry to a destination path',
        usage: '<trashPath> <to> [--vault <dir>]',
        run: async args => {
            const vault = requireVault(args)
            const [trashPath, to] = positionals(args)
            if (!trashPath || !to) fail('restore: <trashPath> <to> required')
            await notingOwn(vault, [trashPath, to], () => moveSynced(vault, trashPath, to))
            out({ ok: true }, args)
        },
    },

    mkdir: {
        summary: 'Create a directory in the vault',
        usage: '<path> [--vault <dir>]',
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args)
            if (!path) fail('mkdir: <path> required')
            await checkedMove(vault, [path], () => createEntry(vault, path, 'dir'), { moves: false })
            out({ ok: true }, args)
        },
    },

    tree: {
        summary: 'List the vault file tree as JSON',
        usage: '[--vault <dir>] [--pretty]',
        run: async args => {
            const vault = requireVault(args)
            // Fail closed: agentDenyEntries throws when visibility is undeterminable, and that
            // propagates (non-zero exit, empty stdout) rather than printing the full tree.
            const entries = await agentDenyEntries(vault)
            const channel = agentChannel()
            const tree = await listTree(vault)
            out(
                channel
                    ? filterTree(
                          tree,
                          entries,
                          await folderRestricted(vault, channel),
                      )
                    : tree,
                args,
            )
        },
    },
}
