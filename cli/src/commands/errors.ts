// The `errors` command group: read the log of every error the app hit (core/src/appErrors.ts):
// uncaught errors and errors the window caught, which it reports to its core, and the 5xx answers
// core gave. All land in ~/.bismuth/logs/app-errors.jsonl; this reads that file directly, so no
// running app is needed.
import { resolve } from 'node:path'
import type { CommandMap } from '../types'
import { bool, flag, optionalVault, out, positive } from '../args'
import { clearAppErrors, readAppErrors } from '../../../core/src/appErrors'

function vaultFilter(args: string[]): string | undefined {
    if (bool(args, 'all')) return undefined
    const v = optionalVault(args)
    return v ? resolve(v) : undefined
}

export const commands: CommandMap = {
    errors: {
        summary:
            "List every error the app hit (uncaught, caught, and backend 5xx), oldest first (this vault's, or every vault's with --all)",
        usage: '[--since <iso>] [--limit <n>] [--all] [--vault <dir>] [--pretty]',
        args: {
            flags: {
                since: 'value',
                limit: 'value',
                all: 'bool',
                vault: 'value',
                pretty: 'bool',
            },
        },
        run: args => {
            const limit = positive(args, 'limit')
            out(
                readAppErrors({
                    since: flag(args, 'since'),
                    vault: vaultFilter(args),
                    limit,
                }),
                args,
            )
        },
    },
    'errors clear': {
        summary: 'Empty the app error log (every vault\'s entries)',
        usage: '[--pretty]',
        args: { flags: { pretty: 'bool' } },
        run: args => {
            out({ cleared: clearAppErrors() }, args)
        },
    },
}
