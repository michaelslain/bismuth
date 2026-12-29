// The `sample` command: makes the sample vault the setup offers (core/src/sampleVault/), in a folder you name.
import { resolve } from 'node:path'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import { writeSampleVault } from '../../../core/src/sampleVault/write'
import { THEME_NAMES, isBuiltinTheme } from '../../../core/src/theme/tokens'
import { fail, flag, out, positionals } from '../args'
import type { CommandMap } from '../types'

export const commands: CommandMap = {
    sample: {
        summary: 'Make the sample vault: linked notes with a board, a calendar, a marked-up PDF and flashcards',
        usage: '<folder> [--theme <name>] [--pretty]',
        args: { positionals: ['folder'], flags: { theme: 'value', pretty: 'bool' } },
        run: async args => {
            // the folder is outside every vault, where an agent writes only with the person's yes
            if (cliIsAgentHand()) fail('sample is the person\'s own command: it makes a vault in a folder of its own')
            const [folder] = positionals(args)
            if (!folder) return fail('usage: bismuth sample <folder> [--theme <name>]')
            const theme = flag(args, 'theme')
            if (theme !== undefined && !isBuiltinTheme(theme)) return fail(`no built-in theme "${theme}": use one of ${THEME_NAMES.join(', ')}`)
            const at = resolve(folder)
            out({ vault: at, result: await writeSampleVault(at, { theme }) }, args)
        },
    },
}
