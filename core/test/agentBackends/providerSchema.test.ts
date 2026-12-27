import { beforeEach, expect, test } from 'bun:test'
import { providerSchema, resetProviderSchemas, type SchemaIO } from '../../src/agentBackends/providerSchema'

beforeEach(resetProviderSchemas)

function machine(text: string | null) {
    const m = { text, now: 0, asked: [] as string[] }
    const io: SchemaIO = {
        fetchText: async url => (m.asked.push(url), m.text),
        runText: async (id, args) => (m.asked.push([id, ...args].join(' ')), m.text),
        now: () => m.now,
    }
    return { m, io }
}

test('a schema is asked for once a day, from the address or the program that has it', async () => {
    const { m, io } = machine('{"type":"object"}')
    expect(await providerSchema('codex', io)).toEqual({ type: 'object' })
    await providerSchema('codex', io)
    expect(m.asked).toHaveLength(1)
    expect(m.asked[0]).toStartWith('https://')
    await providerSchema('openclaw', io)
    expect(m.asked[1]).toBe('openclaw config schema')
    m.now = 25 * 60 * 60_000
    m.text = null
    expect(await providerSchema('codex', io)).toEqual({ type: 'object' })
    expect(m.asked).toHaveLength(3)
})

test('no published schema, no answer and a wrong answer are all no help', async () => {
    const { m, io } = machine('<html>')
    expect(await providerSchema('goose', io)).toBeNull()
    expect(m.asked).toEqual([])
    expect(await providerSchema('claude', io)).toBeNull()
    m.text = '[]'
    expect(await providerSchema('claude', io)).toBeNull()
})
