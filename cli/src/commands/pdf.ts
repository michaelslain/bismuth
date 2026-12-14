// `bismuth pdf pages` — rewrite a vault PDF's pages. `bismuth pdf merge` — merge a newer version in.
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, fail, flag, out, positionals, requireVault } from '../args'
import { pdfPageCount, rewritePdfPages } from '../../../core/src/pdfPages'
import { companionPathFor, inkSidecarFor, isPdfPath } from '../../../core/src/fileKinds'
import { fileExists } from '../../../core/src/files'
import { createError } from '../../../core/src/error'
import { agentDenyEntries, isDeniedPath } from '../../../core/src/visibilityFilter'
import { parsePageOrder } from '../pageOrder'
import { MERGE_METHODS, type MergeMethod } from '../../../core/src/pdfMergePlan'

const BOOLS = [...BOOLEAN_FLAGS]

export const commands: CommandMap = {
    'pdf pages': {
        summary:
            'Rewrite a PDF\'s pages: keep, reorder, delete, or insert pages from images, other PDFs and blanks; ink, highlights and transcript follow their page. Without --order prints the page count and `of`, the fingerprint of the pages; pass it back as --expect to be refused when the pages changed since',
        usage: '<file.pdf> [--order 1,3,2,blank,@scans/a.png [--expect <of>]]',
        args: {
            positionals: ['path'],
            flags: { order: 'value', expect: 'value', vault: 'value', pretty: 'bool' },
        },
        run: async args => {
            const vault = requireVault(args)
            const [file] = positionals(args, BOOLS)
            if (!file) fail(`usage: pdf pages ${commands['pdf pages'].usage}`)
            if (!isPdfPath(file)) fail(`not a pdf: ${file}`)
            const spec = flag(args, 'order')
            const parsed = spec === undefined ? null : parsePageOrder(spec)
            if (parsed && 'error' in parsed) fail(parsed.error)
            const expect = flag(args, 'expect')
            if (expect !== undefined && !parsed) fail('--expect goes with --order')
            // A hidden pdf, sidecar, companion or source file reads exactly like a missing one for an agent.
            const entries = await agentDenyEntries(vault)
            const touched = [file, inkSidecarFor(file), companionPathFor(file)]
            for (const e of parsed?.order ?? []) if ('file' in e) touched.push(e.file)
            if (!fileExists(vault, file) || touched.some(p => isDeniedPath(entries, p)))
                throw createError('ENOENT', `pdf pages: no such file: ${file}`)
            out(parsed ? await rewritePdfPages(vault, file, parsed.order, { expect }) : await pdfPageCount(vault, file), args)
        },
    },
    'pdf merge': {
        summary:
            'Merge a newer version of a PDF in: unchanged pages keep their highlights, ink, bookmarks and text; changed pages take the new page and keep their marks while their text is read again; new pages are added where the newer version has them; pages only this PDF has stay. --method algorithm compares how the ink of the pages lines up, on this machine; --method ai has an agent backend read both PDFs (default: the one picked for this PDF in the app, else the pdfMerge.method setting). Without --write prints the plan',
        usage: '<file.pdf> <newer.pdf> [--method algorithm|ai] [--write]',
        args: {
            positionals: ['path', 'path'],
            flags: { method: 'value', write: 'bool', vault: 'value', pretty: 'bool' },
        },
        run: async args => {
            const vault = requireVault(args)
            const [file, newer] = positionals(args, [...BOOLS, 'write'])
            if (!file || !newer) fail(`usage: pdf merge ${commands['pdf merge'].usage}`)
            if (!isPdfPath(file)) fail(`not a pdf: ${file}`)
            if (!isPdfPath(newer)) fail(`not a pdf: ${newer}`)
            const method = flag(args, 'method')
            if (method !== undefined && !(MERGE_METHODS as readonly string[]).includes(method))
                fail(`--method takes ${MERGE_METHODS.join(' or ')}: ${method}`)
            const entries = await agentDenyEntries(vault)
            for (const p of [file, newer])
                if (!fileExists(vault, p) || [p, inkSidecarFor(p), companionPathFor(p)].some(x => isDeniedPath(entries, x)))
                    throw createError('ENOENT', `pdf merge: no such file: ${p}`)
            const w = { file: newer }
            // pdf.js and the native canvas load only when a merge runs, not on every CLI start
            const { defaultMergeMethod, mergePdf, planPdfMerge } = await import('../../../core/src/pdfMerge')
            // drawing every page of both takes a while, so a terminal sees the count; a pipe gets only the json
            const tty = process.stderr.isTTY
            // no flag: core follows the pdf's own method, else the setting, so the message does too (ai has no total to count)
            const matching = (method as MergeMethod | undefined) ?? (await defaultMergeMethod(vault, file))
            const opts = {
                ...(method === undefined ? {} : { method: method as MergeMethod }),
                onProgress: (p: { done: number; total: number }) => {
                    if (!tty) return
                    if (matching === 'ai' && p.total === 0) process.stderr.write('\rai is matching pages')
                    else if (p.total > 0) process.stderr.write(`\rcomparing pages ${Math.floor((100 * p.done) / p.total)}%`)
                },
            }
            if (tty && matching === 'ai') process.stderr.write('ai is matching pages')
            let plan
            try {
                plan = bool(args, 'write') ? await mergePdf(vault, file, w, opts) : await planPdfMerge(vault, file, w, opts)
            } finally {
                if (tty) process.stderr.write('\r\x1b[K')
            }
            out(plan, args)
        },
    },
}
