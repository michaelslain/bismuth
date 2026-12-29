// `bismuth ink` — what was written by hand in one file, as text: a note's drawings, a drawing's pages, or
// the ink on a PDF or image. Runs in this process, so it needs no running app.
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, fail, flag, out, positionals, requireVault } from '../args'
import { requireVisibleFile } from '../requireVisibleFile'
import { inkDocumentOf, inkFileOf } from '../../../core/src/drawing/inkPages'
import { inkSidecarFor } from '../../../core/src/fileKinds'
import { resolveInVault } from '../../../core/src/files'
import type { InkEngine, InkText } from '../../../core/src/inkRead'
import { registerAiTranscriber } from '../../../core/src/transcribe'
import { inAgentSandbox } from '../../../core/src/visibility'
import { agentDenyEntries } from '../../../core/src/visibilityFilter'
import { checkPlain } from '../../../memory/src'

registerAiTranscriber(() => import('../../../core/src/aiTranscribe'))

const ENGINES: readonly string[] = ['auto', 'on-device', 'ai']

const where = (t: InkText): string => (t.page ? `page ${t.page}` : `line ${t.line}`)

export const commands: CommandMap = {
    ink: {
        summary:
            'Print what is written by hand in a note, a drawing, or on a PDF or image, as text by page or line; ink not read yet is read now, by the transcription.engine setting (--engine reads it all again)',
        usage: '<file> [--engine auto|on-device|ai] [--json]',
        args: { positionals: ['path'], flags: { engine: 'value', json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const [file] = positionals(args, [...BOOLEAN_FLAGS, 'json'])
            if (!file) fail(`usage: ink ${commands['ink'].usage}`)
            const engine = flag(args, 'engine')
            if (engine !== undefined && !ENGINES.includes(engine)) fail(`--engine takes auto, on-device or ai: ${engine}`)
            if (!file.toLowerCase().endsWith('.md') && !inkFileOf(file)) fail(`ink reads a note, a drawing, a PDF or an image: ${file}`)
            // Hidden reads as missing, whichever of a PDF, its companion or its ink file is hidden.
            const doc = inkDocumentOf(file) ?? file
            requireVisibleFile(vault, await agentDenyEntries(vault), file, 'ink', [doc, `${doc}.md`, inkSidecarFor(doc)])
            checkPlain(resolveInVault(vault, file))
            const { readInk } = await import('../../../core/src/inkRead')
            let read: InkText[]
            try {
                read = await readInk(vault, file, { engine: engine as InkEngine | undefined })
            } catch (e) {
                // an agent's sandbox keeps out both the stored text and the engines
                if (inAgentSandbox())
                    fail(`ink: ${(e as Error).message}. Run the same command through the bismuth_cli tool, which is outside this sandbox`)
                throw e
            }
            if (bool(args, 'json')) return out(read, args)
            if (!read.length) return void console.error('no ink')
            for (const t of read) {
                if (t.aiSkipped) console.error(`${where(t)}: ai did not read it: ${t.aiSkipped}`)
                console.log(`${where(t)}\n${t.text || '(nothing readable)'}\n`)
            }
        },
    },
}
