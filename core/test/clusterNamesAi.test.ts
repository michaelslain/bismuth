import { test, expect } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GraphData, GraphNode } from '../src/graph'
import {
    applyAiClusterNames,
    loadAiClusterNames,
    membershipKey,
    nameClustersWithAi,
    parseClusterNamesReply,
    unnamedClusters,
} from '../src/clusterNamesAi'
import { createClusterNamesJob } from '../src/server/clusterNamesJob'
import type { HeadlessTurn } from '../src/chatProviders/headlessTurn'

/** Two levels: one broad cluster holding two clusters of three notes, plus a lone note. */
function sample(): GraphData {
    const node = (id: string, label: string, path: number[], labels: string[]): GraphNode => ({
        id,
        label,
        kind: 'note',
        community: path[path.length - 1],
        communityLabel: labels[labels.length - 1],
        communityPath: path,
        communityPathLabels: labels,
    })
    return {
        nodes: [
            node('a1', 'Kant on duty', [0, 0], ['philosophy', 'Kant']),
            node('a2', 'Kant on reason', [0, 0], ['philosophy', 'Kant']),
            node('a3', 'secret diary', [0, 0], ['philosophy', 'Kant']),
            node('b1', 'Hume on causes', [0, 1], ['philosophy', 'Hume']),
            node('b2', 'Hume on habit', [0, 1], ['philosophy', 'Hume']),
            node('b3', 'Hume on taste', [0, 1], ['philosophy', 'Hume']),
            node('solo', 'Solo', [1, 2], ['Solo', 'Solo']),
        ],
        edges: [{ from: 'a2', to: 'a1', kind: 'link' }, { from: 'a3', to: 'a1', kind: 'link' }],
    }
}

/** A backend that names each cluster in the prompt "name-<id>", recording every prompt. */
function fakeBackend() {
    const prompts: string[] = []
    const runTurn = async (turn: HeadlessTurn) => {
        prompts.push(turn.text)
        return [...turn.text.matchAll(/## cluster (\w+)/g)]
            .map(m => JSON.stringify({ id: m[1], name: `"#name-${m[1].slice(0, 4)}"` }))
            .join('\n')
    }
    return { prompts, runTurn, installed: () => ['claude'] }
}

const tmpFile = () => join(mkdtempSync(join(tmpdir(), 'cluster-names-')), 'names.json')

test('a membership key ignores order', () => {
    expect(membershipKey(['b', 'a'])).toBe(membershipKey(['a', 'b']))
    expect(membershipKey(['a'])).not.toBe(membershipKey(['a', 'b']))
})

test('the reply parser keeps plain names and skips junk lines', () => {
    const got = parseClusterNamesReply('here you go\n{"id":"x","name":"\\"#Kant  Ethics\\""}\n{"id":"y"}\nnot json {')
    expect([...got]).toEqual([['x', 'Kant Ethics']])
})

test('names every cluster once, stores them, and never sends a hidden title', async () => {
    const g = sample()
    const fake = fakeBackend()
    const file = tmpFile()
    const allowed = (n: GraphNode) => n.id !== 'a3'
    const r = await nameClustersWithAi({ vault: '/v', graph: g, chatProvider: 'claude', allowed, file }, fake)
    expect(r).toMatchObject({ named: 3, failed: 0, unchanged: 0, skipped: 0 })
    expect(fake.prompts.join('\n')).not.toContain('secret diary')
    // hubs first: a1 is linked by two notes
    expect(fake.prompts[0].indexOf('Kant on duty')).toBeLessThan(fake.prompts[0].indexOf('Kant on reason'))

    const again = await nameClustersWithAi({ vault: '/v', graph: g, chatProvider: 'claude', allowed, file }, fake)
    expect(again).toMatchObject({ named: 0, unchanged: 3 })
    expect(fake.prompts.length).toBe(1)

    const stored = await loadAiClusterNames('/v', file)
    expect(applyAiClusterNames(g, stored)).toBe(3)
    const a1 = g.nodes.find(n => n.id === 'a1')!
    expect(a1.communityPathLabels![1]).toMatch(/^name-/)
    expect(a1.communityLabel).toBe(a1.communityPathLabels![1])
    expect(g.nodes.find(n => n.id === 'solo')!.communityPathLabels).toEqual(['Solo', 'Solo'])
    expect(unnamedClusters(g, stored)).toEqual([])
})

test('a cluster whose titles are all hidden is skipped', async () => {
    const fake = fakeBackend()
    const r = await nameClustersWithAi(
        { vault: '/v', graph: sample(), chatProvider: 'claude', allowed: n => !n.id.startsWith('b'), file: tmpFile() },
        fake,
    )
    expect(r).toMatchObject({ named: 2, skipped: 1 })
    expect(fake.prompts.join('\n')).not.toContain('Hume')
})

test('the server job does nothing on computed, and names once on ai', async () => {
    const file = tmpFile()
    let calls = 0
    let rebuilt = 0
    const make = (mode: 'computed' | 'ai') =>
        createClusterNamesJob({
            vault: '/v',
            onNamed: () => rebuilt++,
            settings: async () => ({ mode, chatProvider: 'claude' }),
            allowed: async () => () => true,
            name: async o => {
                calls++
                const fake = fakeBackend()
                return nameClustersWithAi({ ...o, file }, fake)
            },
        })
    const computed = make('computed')
    await computed.apply(sample())
    expect(calls).toBe(0)

    const ai = make('ai')
    await ai.apply(sample())
    await ai.running
    expect(calls).toBe(1)
    expect(rebuilt).toBe(1)
})

test('the server job never asks twice for a cluster it already tried', async () => {
    let calls = 0
    const job = createClusterNamesJob({
        vault: '/v',
        onNamed: () => {},
        settings: async () => ({ mode: 'ai', chatProvider: 'claude' }),
        allowed: async () => () => true,
        name: async () => {
            calls++
            throw new Error('no backend')
        },
    })
    await job.apply(sample())
    await job.running
    await job.apply(sample())
    await job.running
    expect(calls).toBe(1)
})
