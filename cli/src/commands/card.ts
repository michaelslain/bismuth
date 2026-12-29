// Flashcards / SRS command group for the `bismuth` CLI.
// Reads mirror the GET /cards/* endpoints; `card review` mirrors the dual-mode
// POST /cards/review handler in core/src/server.ts (legacy inline note cards vs
// base-row cards). Mutating commands call core directly — the app's file watcher
// picks up the writes live.
import type { CommandMap } from '../types'
import { flag, fail, out, positionals, requireVault, wasFlag } from '../args'
import { todayISO } from '../../../core/src/dates'
import {
    collectCards,
    decksFromCards,
    noteCards,
    applyReview,
    isDue,
} from '../../../core/src/srs/cards'
import { applyReviewToRow, scheduleFieldsFrom } from '../../../core/src/srs/reviewRow'
import type { ReviewResponse } from '../../../core/src/srs/types'
import { parseBaseFile } from '../../../core/src/bases/parse'
import { findRow, upsertRow } from '../../../core/src/bases/rowOps'
import { baseNameOf } from '../../../core/src/bases/baseFile'
import { resolveBasePath } from '../baseResolve'
import { readNote, writeNote } from '../../../core/src/files'
import { holdNote } from '../../../core/src/noteWriteLock'
import { loadAppConfig } from '../../../core/src/settings'
import type { Card } from '../../../core/src/srs/types'
import {
    agentDenyEntries,
    filterByPath,
    isDeniedPath,
} from '../../../core/src/visibilityFilter'

const RESPONSES: ReviewResponse[] = ['again', 'hard', 'good', 'easy']

/** Validate a review response string, failing with a clear message otherwise. */
function asResponse(raw: string | undefined): ReviewResponse {
    if (!raw || !RESPONSES.includes(raw as ReviewResponse)) {
        fail(`response must be one of ${RESPONSES.join(' | ')}`)
    }
    return raw as ReviewResponse
}

/** Every card the caller may see. Filtered BEFORE any aggregation (deck totals, due lists).
 *  agentDenyEntries throws when visibility cannot be determined: let it propagate. */
async function visibleCards(vault: string): Promise<Card[]> {
    return filterByPath(
        await collectCards(vault),
        await agentDenyEntries(vault),
        c => c.notePath,
    )
}

export const commands: CommandMap = {
    'card decks': {
        summary: 'List flashcard decks with total + due counts',
        usage: '[--vault <dir>] [--pretty]',
        run: async args => {
            // Never collectDecks: it re-collects every note, hidden ones included.
            out(
                decksFromCards(await visibleCards(requireVault(args)), todayISO()),
                args,
            )
        },
    },

    'card all': {
        summary: 'List every flashcard parsed from the vault',
        usage: '[--vault <dir>] [--pretty]',
        run: async args => {
            out(await visibleCards(requireVault(args)), args)
        },
    },

    'card due': {
        summary: 'List flashcards due today (optionally filtered to one deck)',
        usage: '[--deck <name>] [--vault <dir>] [--pretty]',
        run: async args => {
            const deck = flag(args, 'deck')
            const day = todayISO()
            out(
                (await visibleCards(requireVault(args))).filter(
                    c => (deck === undefined || c.deck === deck) && isDue(c, day),
                ),
                args,
            )
        },
    },

    'card note': {
        summary:
            'List every flashcard parsed from a single note, regardless of due date',
        usage: '<path> [--vault <dir>] [--pretty]',
        run: async args => {
            const [path] = positionals(args)
            if (!path) fail('usage: card note <path>')
            out(await noteCards(requireVault(args), path), args)
        },
    },

    'card review': {
        summary:
            'Review a flashcard (markdown: <id> <response> | row: --file <base> --index <n> --response <r>). --was, the row as you read it, reviews the row that still reads so, or fails',
        usage: '<id> <response> | --file <base> --index <n> --response <again|hard|good|easy> [--dueField <c> --easeField <c> --intervalField <c>] [--was \'{...}\']',
        run: async args => {
            const vault = requireVault(args)
            const fileArg = flag(args, 'file')
            const file =
                fileArg != null ? resolveBasePath(vault, fileArg) : undefined
            const indexRaw = flag(args, 'index')
            const srs = (await loadAppConfig(vault)).srs

            // Row-based review (flashcard base): advance scheduling columns on the row.
            if (file != null && indexRaw != null) {
                const index = Number(indexRaw)
                const was = wasFlag(args)
                if (!Number.isInteger(index)) fail('--index must be an integer')
                const response = asResponse(flag(args, 'response'))
                if (isDeniedPath(await agentDenyEntries(vault), file))
                    fail(`not available: ${file}`)
                await holdNote(vault, file, async () => {
                    const text = await readNote(vault, file)
                    const name = baseNameOf(file)
                    const { rows } = parseBaseFile(text, { name, path: file })
                    if (!was && !rows[index]) fail(`row not found: ${file}#${index}`)
                    const at = findRow(rows, index, was)
                    const fields = scheduleFieldsFrom({
                        dueField: flag(args, 'dueField'),
                        easeField: flag(args, 'easeField'),
                        intervalField: flag(args, 'intervalField'),
                    })
                    const note = applyReviewToRow(
                        rows[at].note,
                        response,
                        todayISO(),
                        srs,
                        fields,
                    )
                    const next = upsertRow(text, { name, path: file }, at, note)
                    await writeNote(vault, file, next)
                })
                out({ ok: true }, args)
                return
            }

            // Legacy: inline note card identified by `${notePath}::${cardIndex}::${subIndex}`.
            const [id, responseRaw] = positionals(args)
            if (!id)
                fail(
                    'usage: card review <id> <response> | --file <base> --index <n> --response <r>',
                )
            const response = asResponse(responseRaw)
            // The id is `notePath::i::j`; refuse a hidden note's card even when the argv path
            // scan did not recognise the spelling. The note path parses from the RIGHT, since
            // it may itself contain "::" (see applyReview).
            const subSep = id.lastIndexOf('::')
            const cardSep = subSep < 0 ? -1 : id.lastIndexOf('::', subSep - 1)
            const notePath = cardSep < 0 ? id : id.slice(0, cardSep)
            if (isDeniedPath(await agentDenyEntries(vault), notePath))
                fail(`not available: ${notePath}`)
            await applyReview(vault, id, response, todayISO(), undefined, srs)
            out({ ok: true }, args)
        },
    },
}
