// A number JavaScript cannot hold, read from a file: rounded where it is worked with, whole where it is printed or
// written back.
import { expect, test } from 'bun:test'
import { parse } from 'yaml'
import { digitsAt, exactJson, readJson, readYamlDigits } from '../../src/bases/exactNumbers'
import { parseFrontmatter, setFrontmatterKey } from '../../src/frontmatter'
import { createServer } from '../../src/server'
import { makeVault, tempDir } from '../helpers'
import { ownerFetch } from '../support/ownerFetch'

process.env.BISMUTH_RUN_DIR = tempDir('bismuth-exact-digits-run-')
const BIG = '9007199254740993'

test('a copy of what was read prints its digits, until the field gets another number', () => {
    const read = readJson(`{"id":${BIG},"list":[1,${BIG}],"small":3}`) as { id: number; list: number[] }
    expect(read.id).toBe(Number(BIG))
    expect(Object.keys(read)).toEqual(['id', 'list', 'small'])
    expect(exactJson({ ...read })).toBe(`{"id":${BIG},"list":[1,${BIG}],"small":3}`)
    expect(exactJson({ ...read, id: 5 })).toBe(`{"id":5,"list":[1,${BIG}],"small":3}`)
    expect(digitsAt({ ...read, id: 5 }, 'id')).toBeUndefined()
    expect(exactJson([{ a: undefined, d: new Date(0), n: NaN }], { space: 2 })).toBe(JSON.stringify([{ d: new Date(0), n: NaN }], null, 2))
})

test('a property holds its digits, in a list and under an anchor that holds itself too', () => {
    expect(exactJson(parseFrontmatter(`---\nid: ${BIG}\nof: { ids: [${BIG}] }\nhex: 0x20000000000001\n---\n`).data)).toBe(
        `{"id":${BIG},"of":{"ids":[${BIG}]},"hex":${BIG}}`,
    )
    expect(parseFrontmatter(`---\nid: ${BIG}\nme: &a\n  me: *a\n---\n`).data.id).toBe(Number(BIG))
})

test('setting one property leaves the digits of the others', () => {
    const note = `---\nid: ${BIG} # post\nof: {ids: [${BIG}, 1.5]}\n---\ntext`
    expect(setFrontmatterKey(note, 'a', 1)).toBe(note.replace(']}\n', ']}\na: 1\n'))
    expect(setFrontmatterKey(note, 'id', 7)).toBe(note.replace(`id: ${BIG}`, 'id: 7'))
    // the app has only the rounded one to send back
    expect(setFrontmatterKey(note, 'id', Number(BIG))).toBe(note)
    // a text that becomes a number is the number it was set to
    expect(setFrontmatterKey(`---\nid: "${BIG}"\n---\n`, 'id', Number(BIG))).toContain(String(Number(BIG)))
    expect(setFrontmatterKey(`---\nid: |\n  ${BIG}\n---\n`, 'id', Number(BIG))).toContain(String(Number(BIG)))
})

test('a tagged number keeps its digits, and one in another base is read as it was', () => {
    const note = `---\nid: !!int ${BIG}\nhex: 0x20000000000001\nquoted: !!int "${BIG}"\nother: 1\n---\n`
    expect(setFrontmatterKey(note, 'other', 2)).toBe(note.replace('other: 1', 'other: 2'))
    expect(setFrontmatterKey(`---\nid: !!int "${BIG}.0"\n---\n`, 'other', 2)).toContain('other: 2')
    const old = '%YAML 1.1\n---\n- { id: 0xffff_ffff_ffff_ffff_ffff }\n- { id: -0x20000000000001 }\n- { id: 0b100000000000000000000000000000000000000000000000000001 }\n'
    expect(exactJson(readYamlDigits(parse(old), old))).toBe(`[{"id":1208925819614629174706175},{"id":-${BIG}},{"id":${BIG}}]`)
})

test('a tagged value nobody changed is written as it was, however it is spelled', () => {
    const odd = ['1_000', 'abc', '-0x1F', '1:30', '.inf', '~', 'true', '007', '+7', '-0', '0x1F', '0X1F', '0b11', '1e3', '1.50', '"1_000"', "'0x1F'", '"a\\nb"']
    const lines = ['int', 'float', 'bool', 'null'].flatMap(tag => odd.map((text, n) => `${tag}${n}: !!${tag} ${text}`))
    const list = `list: [${odd.map(text => `!!int ${text}`).join(', ')}] # kept`
    const long = 'of:\n  - !<tag:yaml.org,2002:int> 1_000 # beside\n  - &a !!int 0b2\n  - *a\n  - !!int 1_0: !!int 2_0'
    const note = `---\n${[...lines, list, long].join('\n')}\nother: 1\n---\ntext`
    expect(setFrontmatterKey(note, 'other', 2).split('\n')).toEqual(note.replace('other: 1', 'other: 2').replace('!<tag:yaml.org,2002:int>', '!!int').split('\n'))
})

test('a tagged value on several lines leaves the other properties readable', () => {
    for (const text of ['1\n\n  2', '1\n  2', '>-\n  5', '|\n  5']) {
        const after = setFrontmatterKey(`---\nn: !!int ${text}\nother: 1\n---\ntext`, 'other', 2)
        expect([text, parseFrontmatter(after).data.other]).toEqual([text, 2])
    }
})

test('a tagged value that is set holds what it was set to', () => {
    const set = (text: string, value: unknown) => setFrontmatterKey(`---\nid: ${text}\n---\n`, 'id', value).split('\n')[1]
    expect(set('!!int 1_000', 5)).toBe('id: !!int 5')
    expect(set('!!int 0x1F', 5)).toBe('id: !!int 5')
    expect(parseFrontmatter(`---\n${set('!!int abc', 'a text')}\n---\n`).data.id).toBe('a text')
    expect(parseFrontmatter(`---\n${set('!!int 5', '7')}\n---\n`).data.id).toBe('7')
    expect(parseFrontmatter(`---\n${set('!!bool yes', false)}\n---\n`).data.id).toBe(false)
    expect(parseFrontmatter(`---\n${set('!!null x', 'a')}\n---\n`).data.id).toBe('a')
    expect(parseFrontmatter(`---\n${set('!!float 1.5', null)}\n---\n`).data.id).toBe(null)
    expect(parseFrontmatter(`---\n${set('!!float abc', 5)}\n---\n`).data.id).toBe(5)
    expect(parseFrontmatter(`---\n${set('!!int 5', 1.5)}\n---\n`).data.id).toBe(1.5)
})

test('thousands of them in one list are told in one go, and a row nested too deep to look through is still read', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => `${BIG}${i}`).join(',')
    const start = performance.now()
    expect(exactJson(readJson(`{"ids":[${many}]}`))).toBe(`{"ids":[${many}]}`)
    expect(performance.now() - start).toBeLessThan(3000) // about 50 ms; a copy of the list per number takes 20 s
    const deep = `{"id":${BIG},"deep":${'['.repeat(20_000)}${']'.repeat(20_000)}}`
    expect((readJson(deep) as { id: number }).id).toBe(Number(BIG))
})

test('every route that tells a row or a property prints its digits', async () => {
    const vault = makeVault({
        'r.base.jsonl': `{"type":"base","view":"table"}\n{"id":${BIG},"front":"a","back":"b"}\n`,
        't.base.jsonl': `{"type":"base","view":"table","mode":"tasks"}\n{"id":${BIG},"description":"a"}\n`,
        'n.md': `---\npost: ${BIG}\n---\n`,
    })
    const server = createServer({ vault, port: 0 })
    const ask = async (path: string, body?: unknown) => {
        const res = await ownerFetch(`http://localhost:${server.port}${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
        expect(res.headers.get('content-type')).toContain('application/json')
        return res.text()
    }
    try {
        const answers = [
            await ask('/base?file=r.base.jsonl'),
            await ask('/rows', { spec: { kind: 'base', ref: '[[r]]' } }),
            await ask('/rows', { spec: { kind: 'base', ref: '[[t]]' } }),
            await ask('/rows', { spec: { kind: 'notes', where: 'post > 1' } }),
            await ask('/rows', { spec: { kind: 'files', where: 'post > 1' } }),
            await ask('/meta?path=n.md'),
            await ask('/cards/review', { file: 'r.base.jsonl', index: 0, response: 'good' }),
            await ask('/row/delete', { file: 'r.base.jsonl', index: 0 }),
        ]
        for (const [i, text] of answers.entries()) expect([i, text.includes(BIG)]).toEqual([i, true])
    } finally {
        server.stop(true)
    }
})
