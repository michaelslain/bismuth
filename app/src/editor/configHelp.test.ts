import { describe, expect, test } from 'bun:test'
import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { configCompletionSource, configDiagnostics, indentIn, nameInsert } from './configHelp'
import { readConfig, type ConfigFormat } from './configText'
import { settingsAt, type JsonSchema } from './jsonSchema'

const mode: JsonSchema = { type: 'string', enum: ['plan', 'default'], default: 'default' }
const SCHEMA: JsonSchema = {
    type: 'object',
    additionalProperties: false,
    properties: {
        model: { type: 'string', description: 'The model.' },
        fast: { type: 'boolean', default: false },
        days: { type: 'integer', minimum: 1 },
        tools: {
            type: 'object',
            additionalProperties: false,
            properties: { allow: { type: 'array', items: { type: 'string' } }, mode: { $ref: '#/$defs/mode' } as JsonSchema },
        },
        servers: { type: 'object', additionalProperties: { type: 'object', properties: { command: { type: 'string' } } } },
        either: { anyOf: [{ type: 'boolean' }, { type: 'object', additionalProperties: false, properties: { on: { type: 'boolean' } } }] },
        log: { type: 'object', additionalProperties: false, properties: { keep: { type: 'boolean' } } },
        mcp: {
            anyOf: [
                { type: 'object', additionalProperties: false, properties: { type: { const: 'local' }, command: { type: 'string' } } },
                { type: 'object', additionalProperties: false, properties: { type: { const: 'remote' }, url: { type: 'string' } } },
                { type: 'object', additionalProperties: false, properties: { enabled: { type: 'boolean' } } },
            ],
        },
        hook: {
            oneOf: ['command', 'prompt'].map(kind => ({
                type: 'object',
                additionalProperties: false,
                properties: { type: { type: 'string', const: kind }, [kind]: { type: 'string' } },
            })),
        },
        steps: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { run: { type: 'string' }, env: { type: 'object' } } } },
        far: { $ref: 'https://example.com/other.json' },
    },
    ...({ $defs: { mode } } as object),
}

/** The labels offered at `|`, asked for as Ctrl+Space does. */
function offered(src: string, format: ConfigFormat = 'json', explicit = true): string[] {
    const pos = src.indexOf('|')
    const state = EditorState.create({ doc: src.replace('|', '') })
    const r = configCompletionSource(format, () => SCHEMA)(new CompletionContext(state, pos, explicit)) as { options: { label: string }[] } | null
    return r?.options.map(o => o.label) ?? []
}

describe('what is offered', () => {
    test('names of the place the caret is in, without those already there', () => {
        expect(offered('{ "model": "x", | }')).toEqual(['fast', 'days', 'tools', 'servers', 'either', 'log', 'mcp', 'hook', 'steps', 'far'])
        expect(offered('{ "tools": { "|" } }')).toEqual(['allow', 'mode'])
        expect(offered('{ "servers": { "docs": { "c|" } } }')).toEqual(['command'])
        expect(offered('{ // a note, with a comma\n "tools": { "al|": [] } }')).toEqual(['allow'])
    })
    test('values of the setting the caret is at', () => {
        expect(offered('{ "tools": { "mode": "|" } }')).toEqual(['plan', 'default'])
        expect(offered('{ "tools": { "mode": |\n "allow": [] } }')).toEqual(['plan', 'default'])
        expect(offered('{ "fast": t| }')).toEqual(['true'])
        expect(offered('{ "model": "|" }')).toEqual([])
    })
    test('toml: names under their table, table headers, values', () => {
        expect(offered('mo|', 'toml')).toEqual(['model'])
        expect(offered('model = "x"\n[tools]\n|', 'toml')).toEqual(['allow', 'mode'])
        expect(offered('[to|]', 'toml')).toEqual(['tools'])
        expect(offered('[servers.docs]\nc|', 'toml')).toEqual(['command'])
        expect(offered('[tools]\nmode = "p|"', 'toml')).toEqual(['plan'])
        expect(offered('servers = { a = { c| } }', 'toml')).toEqual(['command'])
        expect(offered('servers = { a = {\n  c|\n} }', 'toml')).toEqual(['command'])
        expect(offered('[[steps]]\nrun = "x"\n[[steps.e|]]', 'toml')).toEqual(['env'])
    })
    test('nothing in a comment, in an empty place unasked, or without a schema', () => {
        expect(offered('{ // mo|\n }')).toEqual([])
        expect(offered('# mo|', 'toml')).toEqual([])
        expect(offered('{ | }', 'json', false)).toEqual([])
        expect(offered('mo|', 'yaml')).toEqual([])
    })
})

/** The text after picking `name` at `|`, the caret shown as `|` again. */
function picked(src: string, name: string, format: ConfigFormat = 'json'): string {
    const pos = src.indexOf('|')
    const doc = src.replace('|', '')
    const spot = readConfig(doc, format, pos).spot!
    const { insert, caret } = nameInsert(doc, format, spot, settingsAt(SCHEMA, spot.path).find(s => s.name === name)!)
    return `${doc.slice(0, spot.from)}${insert.slice(0, caret)}|${insert.slice(caret)}${doc.slice(spot.to)}`
}

test('a picked name brings its colon, its brackets and the commas around it', () => {
    expect(picked('{ "mo|" }', 'model')).toBe('{ "model": "|" }')
    expect(picked('{ "mo|": 1 }', 'model')).toBe('{ "model"|: 1 }')
    expect(picked('{ "to|"\n "fast": true }', 'tools')).toBe('{ "tools": {|},\n "fast": true }')
    expect(picked('{ "fast": true "to|" }', 'tools')).toBe('{ "fast": true , "tools": {|} }')
    expect(picked('{ "fast": true, // why\n "da|" }', 'days')).toBe('{ "fast": true, // why\n "days": | }')
    // a `//` in a value is no comment, and a long comment costs nothing
    expect(picked('{ "far": "https://x.y",\n "mo|" }', 'model')).toBe('{ "far": "https://x.y",\n "model": "|" }')
    expect(picked(`{ /${'/'.repeat(200)}\n "mo|" }`, 'model')).toBe(`{ /${'/'.repeat(200)}\n "model": "|" }`)
    expect(picked('{ "mo|" // n\n "far": "x" }', 'model')).toBe('{ "model": "|", // n\n "far": "x" }')
    expect(picked('{ "mo|, "far": "x" }', 'model')).toBe('{ "model": "|", "far": "x" }')
    for (const next of ['-y', '../docs', '/usr', '@x', ''])
        expect(picked(`{ "mo|, "${next}": 1 }`, 'model')).toBe(`{ "model": "|", "${next}": 1 }`)
    // an unclosed quote takes nothing behind the caret with it
    expect(picked('{ "mo| }', 'model')).toBe('{ "model": "|" }')
    expect(picked('mo|', 'model', 'toml')).toBe('model = "|"')
    expect(picked('to|', 'tools', 'toml')).toBe('[tools]\n|')
    expect(picked('[to|]', 'tools', 'toml')).toBe('[tools|]')
    expect(picked('to|\n\n# mine\n[servers.a]\n', 'tools', 'toml')).toBe('[tools]\n|\n\n# mine\n[servers.a]\n')
    // a table header here would take the settings below it along
    expect(picked('to|\nmodel = "x"\n', 'tools', 'toml')).toBe('tools = { | }\nmodel = "x"\n')
})

const marks = (doc: string, format: ConfigFormat = 'json') =>
    configDiagnostics(doc, format, SCHEMA).map(d => [doc.slice(d.from, d.to), d.message, ...(d.actions ?? []).map(a => a.name)])

describe('what is marked', () => {
    test('unknown names, wrong types, values outside a list', () => {
        expect(marks('{ "modle": 1, "days": 1.5, "fast": "true", "tools": { "mode": "pln", "allow": ["a", 2] } }')).toEqual([
            ['"modle"', 'unknown setting: modle', '→ model'],
            ['1.5', 'expected a whole number'],
            ['"true"', 'expected true or false', '→ true'],
            ['"pln"', 'expected one of: plan, default', '→ plan', '→ default'],
            ['2', 'expected text'],
        ])
        expect(marks('modle = 1\n[tools]\nmode = "pln"\n[[tools.allow]]\n', 'toml').map(m => m[0])).toEqual(['modle', '"pln"', 'allow'])
    })
    test('a choice of shapes takes each of them, and speaks of the one that is there', () => {
        expect(marks('{ "either": true }')).toEqual([])
        expect(marks('{ "either": { "on": true } }')).toEqual([])
        expect(marks('{ "hook": { "type": "comand", "command": "x" } }')).toEqual([
            ['"comand"', 'expected one of: command, prompt', '→ command', '→ prompt'],
        ])
        // a wrong value speaks before another shape's unknown name
        expect(marks('{ "mcp": { "url": 7 } }')).toEqual([['7', 'expected text']])
        // a shape that knows no `type` does not turn a wrong one into an unknown setting
        expect(marks('{ "mcp": { "type": "locl", "command": "x" } }').map(m => m[1])).toEqual(['expected one of: local, remote'])
        expect(marks('{ "hook": { "type": "prompt", "command": "x" } }')).toEqual([['"command"', 'unknown setting: command']])
        expect(marks('{ "either": { "on": 1 } }')).toEqual([['1', 'expected true or false']])
        expect(marks('{ "either": "x" }')).toEqual([['"x"', 'expected true or false or a group of settings']])
    })
    test('nothing that fits, that the schema leaves open, or that is half written', () => {
        expect(marks('{ "$schema": "x", "servers": { "any": { "command": "x", "own": 1 } }, "far": { "x": 1 }, }')).toEqual([])
        expect(marks(`{ 'model': 'it is "ok", {x} y', tools: { mode: 'plan' } }`)).toEqual([])
        expect(marks('model = """\na \\""" b\nc = d\n"""\nservers = { a = {\n command = "x", # y\n} }\n', 'toml')).toEqual([])
        // a bracket that is never closed ends before the next setting or table, which is read as usual
        for (const open of ['tools = {', 'tools = { ', 'tools = { mode = "plan", ', 'tools = { # todo', 'servers.a = { b = [', 'tools.allow = [', 'tools.allow = [ # todo', 'tools.allow = [\n "a",']) {
            expect(marks(`${open}\ndays = "x"\n`, 'toml')).toEqual([['"x"', 'expected a whole number']])
            expect(marks(`${open}\n[log]\nkeep = "x"\n`, 'toml')).toEqual([['"x"', 'expected true or false']])
        }
        expect(marks('tools.allow = [\n "a",\n "b"\n', 'toml')).toEqual([])
        expect(marks('far = [\n  [1]]\n', 'toml')).toEqual([])
        // a half-written group takes none of the settings below it, whatever braces they hold
        expect(marks('tools = { \nmodel = "}"\nservers = { a = { command = "x" } }\n', 'toml')).toEqual([])
        expect(marks("model = 'C:\\'\ndays = 1\n", 'toml')).toEqual([])
        expect(marks('{ "model": , "tools": { "mode"')).toEqual([])
        expect(marks('model = "x" # note\ndays = 1_0\nservers = { "a b" = { command = \'\'\'x\ny\'\'\' } }\n[tools]\nallow = [\n "a", # b\n "c",\n]\n', 'toml')).toEqual([])
    })
})

test('any prefix of a file is read without an error or an endless loop', () => {
    const json = '{ "a": [1, {"b": "c\\"d"}], /* x */ "e": tru }'
    const toml = '[a."b c"]\nd.e = [1, {f = "g"}] # h\n[[i]]\nj = """k\nl"""\n'
    for (let i = 0; i <= json.length; i++) readConfig(json.slice(0, i), 'json', i)
    for (let i = 0; i <= toml.length; i++) readConfig(toml.slice(0, i), 'toml', i)
})

test('a hostile file is read at once', () => {
    const long = [
        ['toml', 'a.'.repeat(100_000)],
        ['toml', 'a = {\n'.repeat(30_000)],
        ['toml', 'a = ' + '['.repeat(200_000)],
        ['json', '{"a":'.repeat(40_000)],
        ['json', '{"a": ' + '['.repeat(200_000)],
    ] as const
    for (const [format, text] of long) {
        const from = performance.now()
        readConfig(text, format, text.length)
        expect(performance.now() - from).toBeLessThan(2000)
    }
})

test('a new line takes the indent the file already has', () => {
    expect(indentIn('{\n    "a": {\n        "b": 1')).toBe('    ')
    expect(indentIn('{\n\t"a": 1')).toBe('\t')
    expect(indentIn('{}')).toBe('  ')
})
