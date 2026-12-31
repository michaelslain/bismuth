// `bismuth summary build|show` (the note layer of the summary layers, core/src/noteSummaries.ts) and
// `bismuth ask` (an answer across digests and notes that walks those layers, core/src/askVault.ts).
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { CommandMap } from '../types'
import { BOOLEAN_FLAGS, bool, fail, flag, out, positionals, positive, requireVault } from '../args'
import { agentTurnHold, turnThroughApp } from '../agentTurn'
import { hybridQuery } from '../semantic'
import { readNote } from '../../../core/src/files'
import { chatProviderOf } from '../../../core/src/chatProviderSetting'
import { buildDenyPaths, closedToThisShell, isDeniedPath } from '../../../core/src/visibility'
import { agentChannel, agentDenyEntries } from '../../../core/src/visibilityFilter'
import { buildSummaries, hasSummaries, loadSummaries, summariesFile, summaryPaths } from '../../../core/src/noteSummaries'
import { askVault, gatherAskDocs, type AskResult } from '../../../core/src/askVault'
import { cliIsAgentHand } from '../../../core/src/visibilityCliGate'
import { opensSettings } from '../../../core/src/settingsPlace'
import { readDeniedIn } from '../../../core/src/readDenied'
import { memoryDirFor } from '../../../mcp/src/memory'
import { resolveTier } from '../../../daemon/src/daemon/tier'


const BUILD_HINT = 'bismuth summary build'

/** What `ask` prints as JSON, whether this process ran the turn or the app did (`POST /ask`). */
type Asked = AskResult & { summariesBuilt: boolean }

export const commands: CommandMap = {
    'summary build': {
        summary:
            'Write a one-line summary and its passages for every note whose text changed since its last summary, on the chat provider (notes hidden from ai are skipped)',
        usage: '[--model <name> | --fast] [--limit n] [--jobs n] [--if-built] [--json]',
        args: {
            flags: {
                model: 'value',
                fast: 'bool',
                limit: 'value',
                jobs: 'value',
                'if-built': 'bool',
                json: 'bool',
                vault: 'value',
                pretty: 'bool',
            },
        },
        run: async args => {
            const vault = requireVault(args)
            // --if-built: the daemon's hourly refresh, a no-op until the owner built summaries once
            if (bool(args, 'if-built') && !hasSummaries(vault)) {
                if (bool(args, 'json')) return out({ skipped: 'not built' }, args)
                return console.log('no summaries built for this vault')
            }
            const jobs = positive(args, 'jobs')
            const limit = positive(args, 'limit')
            const json = bool(args, 'json')
            let paths = await summaryPaths(vault)
            const model = flag(args, 'model')
            const hold = agentTurnHold('summary', args)
            let keeps: ((path: string) => boolean) | undefined
            if (agentChannel()) {
                const deny = await agentDenyEntries(vault)
                paths = paths.filter(p => !readDeniedIn(vault, deny, p))
                // the stored summaries of hidden notes are not this run's to drop: the store is the owner's too
                const hidden = [...deny, ...(await buildDenyPaths(vault, 'chat')), ...(await buildDenyPaths(vault, 'daemon'))]
                keeps = p => isDeniedPath(hidden, p) && existsSync(join(vault, p))
            }
            const r = await buildSummaries({
                vault,
                paths,
                keeps,
                hold,
                readText: p => readNote(vault, p),
                chatProvider: await chatProviderOf(vault),
                ...(model ? { model } : {}),
                // --fast: the chat provider's fast tier, as the daemon's crons name it
                ...(bool(args, 'fast') ? { modelFor: (b: string) => resolveTier(b, 'fast', {}).model } : {}),
                ...(limit !== undefined ? { limit } : {}),
                ...(jobs !== undefined ? { concurrency: jobs } : {}),
                onProgress: p => {
                    if (!json) process.stderr.write(`\r${p.done}/${p.total} summarised${p.failed ? `, ${p.failed} failed` : ''}`)
                },
            })
            if (json) return out(r, args)
            if (r.summarised || r.failed) process.stderr.write('\n')
            console.log(
                `${r.summarised} summarised, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} failed (run again to retry)` : ''}${r.removed ? `, ${r.removed} removed` : ''} (${r.backend})`,
            )
        },
    },
    'summary show': {
        summary: "Print a note's summary and the passages it points to as path:line",
        usage: '<path> [--json]',
        args: { positionals: ['path'], flags: { json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const [path] = positionals(args, [...BOOLEAN_FLAGS, 'json'])
            if (!path) fail('usage: bismuth summary show <path> [--json]')
            if (isDeniedPath(await agentDenyEntries(vault), path)) fail(`${path}: not found`)
            const s = (await loadSummaries(vault)).get(path)
            // an agent's sandbox keeps the store closed, and it loads as empty there
            if (!s && closedToThisShell(summariesFile(vault)))
                fail(`${path}: this shell cannot open the stored summaries, run the same command through the bismuth_cli tool`)
            if (!s) fail(`${path} has no summary yet: ${BUILD_HINT}`)
            let stale = false
            try {
                const { contentHash } = await import('../../../core/src/noteSummaries')
                stale = contentHash(await readNote(vault, path)) !== s.hash
            } catch {
                fail(`${path}: not found`)
            }
            // an older summary quotes text this path does not hold, which may be a note hidden since
            if (stale && agentChannel()) fail(`${path}: the note changed since its summary, read the note instead`)
            if (bool(args, 'json')) return out({ ...s, stale }, args)
            console.log(s.summary)
            for (const p of s.points) console.log(`${path}:${p.line}  ${p.text}`)
            if (stale) console.error(`the note changed since this summary: ${BUILD_HINT}`)
        },
    },
    ask: {
        summary:
            'Answer a question that spans many notes or a stretch of time, from the digests, memory and notes it reaches, with the passages it rests on',
        usage: '<question> [--limit n] [--model <name>] [--json]',
        args: { positionals: ['question'], flags: { limit: 'value', model: 'value', json: 'bool', vault: 'value', pretty: 'bool', api: 'value' } },
        run: async args => {
            const vault = requireVault(args)
            const [question] = positionals(args, [...BOOLEAN_FLAGS, 'json'])
            if (!question) fail('usage: bismuth ask <question> [--limit n] [--json]')
            const limit = positive(args, 'limit') ?? 10
            const model = flag(args, 'model')
            const picked = model ? { model } : {}
            const answerHere = async (): Promise<Asked> => {
                const hold = agentTurnHold('ask', args)
                const deny = await agentDenyEntries(vault)
                // the same gate as find --ask: a note hidden from ai never reaches a backend
                const aiDeny = await buildDenyPaths(vault, 'chat')
                const allowed = (p: string) => !(cliIsAgentHand() && opensSettings(vault, p)) && !readDeniedIn(vault, deny, p) && !readDeniedIn(vault, aiDeny, p)
                const hits = await hybridQuery(args, vault, question, deny, limit)
                const docs = await gatherAskDocs({
                    vault,
                    question,
                    now: new Date(),
                    memoryDir: memoryDirFor(vault),
                    channel: agentChannel() ?? 'chat',
                    hits: hits.hits.filter(h => h.kind !== 'chat').map(h => h.path),
                    allowed,
                    currentSummariesOnly: hold !== undefined,
                })
                const r = await askVault({ vault, question, docs, chatProvider: await chatProviderOf(vault), hold, ...picked })
                return { ...r, summariesBuilt: hasSummaries(vault) }
            }
            const r = (await turnThroughApp<Asked>('ask', args, vault, { question, limit, ...picked })) ?? (await answerHere())
            if (bool(args, 'json')) return out(r, args)
            console.log(r.answer)
            if (r.sources.length) {
                console.log('\nsources')
                for (const s of r.sources) console.log(`${s.path}:${s.line}  ${s.text}`)
            }
            if (!r.summariesBuilt) console.error(`\nsummaries not built: ${BUILD_HINT}`)
        },
    },
}
