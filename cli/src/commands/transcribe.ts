// `bismuth transcribe` — read an image or PDF into its companion note's transcript block. Runs the
// same core path as POST /transcribe in this process, so it needs no running app.
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, fail, flag, out, positionals, requireVault } from '../args'
import { stdinText } from '../stdin'
import { companionPathFor } from '../../../core/src/fileKinds'
import { resolveInVault } from '../../../core/src/files'
import { checkPlain } from '../../../memory/src'
import { createError } from '../../../core/src/error'
import { writeTranscriptPage } from '../../../core/src/transcript'
import {
    editCompanion,
    approveTranscriptCheck,
    transcribe,
    checkPageFile,
    readStoredTranscript,
    registerAiTranscriber,
    type MathChoice,
} from '../../../core/src/transcribe'
import type { TranscribeEngine } from '../../../core/src/transcript'
import { agentDenyEntries } from '../../../core/src/visibilityFilter'
import { requireVisibleFile } from '../requireVisibleFile'
import { parsePages } from '../ocr'
import { tellAppTranscribing } from '../tellAppTranscribing'
import { markerStatus, startMarkerSetup, toolsDir } from '../../../core/src/markerSetup'

registerAiTranscriber(() => import('../../../core/src/aiTranscribe'))

const BOOLS = [...BOOLEAN_FLAGS, 'missing', 'stdin', 'progress']

/** `1-3,7` as [1, 2, 3, 7]. */
function expandPages(spec: string): number[] {
    const ranges = parsePages(spec)
    if (!ranges) fail(`--pages must look like 3, 1-4 or 1-3,7: ${spec}`)
    const pages: number[] = []
    for (const [a, b] of ranges) for (let p = a; p <= b; p++) pages.push(p)
    return pages
}

const STEP_WORDS = { uv: 'getting uv', marker: 'installing marker (about 1.1 GB)', 'llama-server': 'getting llama-server' } as const

export const commands: CommandMap = {
    'transcribe setup': {
        summary:
            "Install Marker, the local math reader auto uses for math pages, into ~/.bismuth/tools (uv, marker-pdf, llama-server; about 1.2 GB, Mac only); prints {installed, missing, dir}",
        usage: '',
        args: { positionals: [], flags: { vault: 'value', pretty: 'bool' } },
        run: async args => {
            let last = ''
            startMarkerSetup()
            for (;;) {
                const { job } = markerStatus()
                if (job.state === 'running' && job.step !== last) {
                    last = job.step
                    console.error(`transcribe setup: ${STEP_WORDS[job.step]}`)
                }
                if (job.state === 'failed') throw createError('INTERNAL_ERROR', `transcribe setup: ${job.step} failed: ${job.error}`)
                if (job.state === 'done') break
                await new Promise(r => setTimeout(r, 500))
            }
            const s = markerStatus()
            out({ installed: s.installed, missing: s.missing, dir: toolsDir() }, args)
        },
    },
    'transcribe': {
        summary:
            "Transcribe an image, PDF or epub into its companion note (an epub is read from its chapters, no engine), math as LaTeX (--engine auto, on-device, marker or ai; default: the transcription.engine setting); search and embeddings then index it",
        usage: '<file> [--engine auto|on-device|marker|ai] [--math careful|fast|ai] [--pages 1-3,7] [--book <base>] [--missing] [--progress]',
        args: {
            positionals: ['path'],
            flags: {
                engine: 'value',
                math: 'value',
                pages: 'value',
                book: 'value',
                missing: 'bool',
                progress: 'bool',
                vault: 'value',
                pretty: 'bool',
            },
        },
        run: async args => {
            const vault = requireVault(args)
            const [file] = positionals(args, BOOLS)
            if (!file) fail(`usage: transcribe ${commands['transcribe'].usage}`)
            checkPageFile(file)
            const engine = flag(args, 'engine')
            if (engine !== undefined && !['auto', 'on-device', 'marker', 'ai'].includes(engine))
                fail(`--engine takes auto, on-device, marker or ai: ${engine}`)
            const math = flag(args, 'math')
            if (math !== undefined && math !== 'careful' && math !== 'fast' && math !== 'ai')
                fail(`--math takes careful, fast or ai: ${math}`)
            const pagesSpec = flag(args, 'pages')
            // A hidden page reads exactly like a missing one for an agent.
            const entries = await agentDenyEntries(vault)
            requireVisibleFile(vault, entries, file, 'transcribe')
            checkPlain(resolveInVault(vault, file)) // an engine is another program, which would wait on a named pipe
            // --progress: one JSON line per page state change on stderr; Ctrl-C stops the run.
            const progress = bool(args, 'progress')
            const ctrl = new AbortController()
            const stop = () => ctrl.abort()
            if (progress) process.once('SIGINT', stop)
            const app = tellAppTranscribing(vault, file)
            out(
                await transcribe(vault, {
                    file,
                    engine: engine as TranscribeEngine | undefined,
                    pages: pagesSpec === undefined ? undefined : expandPages(pagesSpec),
                    book: flag(args, 'book'),
                    onlyMissing: bool(args, 'missing'),
                    ...(math ? { math: math as MathChoice } : {}),
                }, progress
                    ? {
                          signal: ctrl.signal,
                          onPage: p => {
                              console.error(JSON.stringify(p))
                              app.page(p)
                          },
                      }
                    : { onRead: app.page, eachPage: app.appOpen }).finally(async () => {
                    process.off('SIGINT', stop)
                    await app.end()
                }),
                args,
            )
        },
    },
    'transcript set': {
        summary:
            "Set one page's transcript text by hand in the file's companion note (keeps the other pages and the engine stamp; empty text removes the page's text)",
        usage: '<file> --page N (--text "..." | --stdin)',
        args: {
            positionals: ['path'],
            flags: { page: 'value', text: 'value', stdin: 'bool', vault: 'value', pretty: 'bool' },
        },
        run: async args => {
            const vault = requireVault(args)
            const [file] = positionals(args, BOOLS)
            if (!file) fail(`usage: transcript set ${commands['transcript set'].usage}`)
            const kind = checkPageFile(file)
            const pageSpec = flag(args, 'page')
            const page = Number(pageSpec)
            if (pageSpec === undefined || !Number.isInteger(page) || page < 1)
                fail(`--page takes a page number from 1: ${pageSpec ?? ''}`)
            const text = flag(args, 'text')
            if (text !== undefined && bool(args, 'stdin')) fail('give --text or --stdin, not both')
            if (text === undefined && !bool(args, 'stdin')) fail('give the text with --text "..." or --stdin')
            const entries = await agentDenyEntries(vault)
            const companion = companionPathFor(file)
            requireVisibleFile(vault, entries, file, 'transcript set')
            const words = text ?? (await stdinText())
            await editCompanion(vault, file, () => writeTranscriptPage(vault, companion, page, words, kind))
            out({ ok: true, companion, page }, args)
        },
    },
    'transcript checks': {
        summary:
            'List the transcript lines flagged for review in the file\'s companion note: unsure (may hold a wrong word) or garbled (mostly wrong or unread); an empty line flags the whole page',
        usage: '<file>',
        args: { positionals: ['path'], flags: { vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const [file] = positionals(args, BOOLS)
            if (!file) fail(`usage: transcript checks ${commands['transcript checks'].usage}`)
            checkPageFile(file)
            const entries = await agentDenyEntries(vault)
            requireVisibleFile(vault, entries, file, 'transcript checks')
            const stored = await readStoredTranscript(vault, file)
            const checks = stored.pages.flatMap(p => (p.checks ?? []).map(c => ({ page: p.page, ...c })))
            out({ ok: true, companion: companionPathFor(file), checks }, args)
        },
    },
    'transcript approve': {
        summary:
            'Approve one transcript line flagged for review, clearing its check and keeping its text (--line is the line as stored; leave it out to clear a whole-page check)',
        usage: '<file> --page N [--line "..."]',
        args: {
            positionals: ['path'],
            flags: { page: 'value', line: 'value', vault: 'value', pretty: 'bool' },
        },
        run: async args => {
            const vault = requireVault(args)
            const [file] = positionals(args, BOOLS)
            if (!file) fail(`usage: transcript approve ${commands['transcript approve'].usage}`)
            checkPageFile(file)
            const pageSpec = flag(args, 'page')
            const page = Number(pageSpec)
            if (pageSpec === undefined || !Number.isInteger(page) || page < 1)
                fail(`--page takes a page number from 1: ${pageSpec ?? ''}`)
            const entries = await agentDenyEntries(vault)
            requireVisibleFile(vault, entries, file, 'transcript approve')
            out(await approveTranscriptCheck(vault, { file, page, line: flag(args, 'line') ?? '' }), args)
        },
    },
}
