import { expect, test } from 'bun:test'
import { parseDocument } from 'yaml'
import { exactJS, exactNumber, jsonNumber, losesDigits, parseExact, roundedNumber, sameNumber } from '../../src/bases/exactNumbers'

test('only a number that comes back with other digits loses digits', () => {
    for (const t of ['9007199254740993', '-9007199254740993', '12345678901234567890', '0x20000000000001', '9007199254740993.5', '1e400'])
        expect([t, losesDigits(t)]).toEqual([t, true])
    for (const t of ['0', '007', '42', '9007199254740991', '9007199254740992', '1e21', '+1.50e30', '100000000000000000000', '0.1234567890123456789', '.inf', '.nan', '0x1f'])
        expect([t, losesDigits(t)]).toEqual([t, false])
})

test('a number is spelled as JSON takes it, with its digits', () => {
    const spelled = { '+007.50': '7.50', '.5': '0.5', '5.': '5', '-0012': '-12', '0x20000000000001': '9007199254740993', '1e3': '1e3' }
    for (const [text, json] of Object.entries(spelled)) {
        expect(jsonNumber(text)).toBe(json)
        expect(() => JSON.parse(json)).not.toThrow()
    }
    expect(JSON.stringify({ id: exactNumber('9007199254740993') })).toBe('{"id":9007199254740993}')
})

test('a YAML document keeps every number it holds', () => {
    const doc = parseDocument('- id: 9007199254740993\n  n: 1.5\n  in: [{ deep: 9007199254740995 }]\n  text: "9007199254740993"\n')
    expect(JSON.stringify(exactJS(doc))).toBe(
        '[{"id":9007199254740993,"n":1.5,"in":[{"deep":9007199254740995}],"text":"9007199254740993"}]',
    )
})

test('a key, and a value JSON has no number for, stay as they are written', () => {
    const doc = parseDocument('- 9007199254740993: x\n- { a: .inf, b: -.inf, c: .nan }\n')
    expect(JSON.stringify(exactJS(doc))).toBe('[{"9007199254740993":"x"},{"a":".inf","b":"-.inf","c":".nan"}]')
    const old = parseDocument('%YAML 1.1\n---\na: 9_007_199_254_740_993\n')
    expect(JSON.stringify(exactJS(old))).toBe('{"a":9007199254740993}')
})

test('a very long number is read in no time', () => {
    const start = performance.now()
    expect(losesDigits(`1${'0'.repeat(200_000)}1`)).toBe(true)
    expect(performance.now() - start).toBeLessThan(1000)
})

test('the first number JSON.parse would round is named as it is written', () => {
    expect(roundedNumber('{"a":1,"b":{"c":[9007199254740993]}}')).toBe('9007199254740993')
    expect(roundedNumber('{"a":"9007199254740993","b":9007199254740991}')).toBeUndefined()
})

test('JSON is read with every digit of its numbers', () => {
    const text = '{"id":9007199254740993,"n":[1.5,{"deep":-9007199254740995}],"t":"9007199254740993"}'
    expect(JSON.stringify(parseExact(text))).toBe(text)
    expect(parseExact('{"n":3}')).toEqual({ n: 3 })
    expect(() => parseExact('{"n":')).toThrow()
})

test('two spellings of one number are the same number, and a neighbour is not', () => {
    for (const [a, b] of [['1e3', '1000'], ['9007199254740993', '+9007199254740993.0'], ['1e21', '1000000000000000000000']])
        expect([a, sameNumber(a, b)]).toEqual([a, true])
    for (const [a, b] of [['9007199254740993', '9007199254740992'], ['9007199254740993', 'x'], ['9007199254740993', '-9007199254740993']])
        expect([b, sameNumber(a, b)]).toEqual([b, false])
})
