import type { CommandMap } from '../types'
import { requireVault, memoryDir, out, fail, bool, flag } from '../args'
import { buildGraph } from '../../../core/src/engine'
import {
    agentChannel,
    agentDenyEntries,
    agentMemoryDirAllowed,
    filterGraph,
} from '../../../core/src/visibilityFilter'
import {
    applyAiClusterNames,
    graphClusters,
    loadAiClusterNames,
    nameClustersWithAi,
} from '../../../core/src/clusterNamesAi'
import { aiTitleAllowed, readClusterNamesSettings } from '../../../core/src/server/clusterNamesJob'

export const commands: CommandMap = {
    graph: {
        summary:
            'Build the knowledge graph (vault + optional memory) and print it as JSON',
        usage: '[--vault <dir>] [--memory <dir>] [--pretty]',
        run: async args => {
            const vault = requireVault(args)
            const memory = memoryDir(args)
            // Fail closed: throws when visibility is undeterminable.
            const entries = await agentDenyEntries(vault)
            if (agentChannel() && memory && !agentMemoryDirAllowed(vault, memory))
                fail(
                    "refused: an agent's --memory must be exactly the vault's .daemon/memory",
                )
            const graph = await buildGraph(vault, memory)
            out(filterGraph(graph, entries), args)
        },
    },
    'graph names': {
        summary:
            "Print the graph's cluster names at every level, biggest first; --ai first names every cluster without an ai name on the chat provider (--limit n: the n biggest)",
        usage: '[--ai] [--limit n] [--model <name>] [--json]',
        args: { flags: { ai: 'bool', limit: 'value', model: 'value', json: 'bool', vault: 'value', pretty: 'bool' } },
        run: async args => {
            const vault = requireVault(args)
            const entries = await agentDenyEntries(vault)
            const graph = await buildGraph(vault)
            const json = bool(args, 'json')
            const settings = await readClusterNamesSettings(vault)
            if (bool(args, 'ai')) {
                const model = flag(args, 'model')
                const limitRaw = flag(args, 'limit')
                const limit = limitRaw === undefined ? undefined : Number(limitRaw)
                if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) fail('--limit must be a positive whole number')
                const r = await nameClustersWithAi({
                    vault,
                    graph,
                    chatProvider: settings.chatProvider,
                    allowed: await aiTitleAllowed(vault),
                    ...(model ? { model } : {}),
                    ...(limit !== undefined ? { limit } : {}),
                    onProgress: p => {
                        if (!json) process.stderr.write(`\r${p.done}/${p.total} clusters named`)
                    },
                })
                if (!json) {
                    if (r.named || r.failed) process.stderr.write('\n')
                    console.error(
                        `${r.named} named, ${r.unchanged} unchanged${r.failed ? `, ${r.failed} failed (run again to retry)` : ''}${r.skipped ? `, ${r.skipped} with no title ai may read` : ''} (${r.backend})`,
                    )
                }
            }
            const stored = await loadAiClusterNames(vault)
            const aiKeys = new Set(Object.keys(stored))
            if (settings.mode === 'ai' || bool(args, 'ai')) applyAiClusterNames(graph, stored)
            // An agent sees the clusters of the graph it may read: hidden notes re-shape them.
            const shown = filterGraph(graph, entries)
            const clusters = graphClusters(shown)
                .sort((a, b) => a.level - b.level || b.members.length - a.members.length)
                .map(c => ({ level: c.level, name: c.name, size: c.members.length, ai: aiKeys.has(c.key) && shown === graph }))
            if (json) return out({ mode: settings.mode, clusters }, args)
            let level = -1
            for (const c of clusters) {
                if (c.level !== level) {
                    level = c.level
                    console.log(`${level === 0 ? '' : '\n'}level ${level + 1}${level === 0 ? ' (broadest)' : ''}`)
                }
                console.log(`  ${c.name}  ${c.size}${c.ai ? '  ai' : ''}`)
            }
        },
    },
}
