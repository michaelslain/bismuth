import { describe, expect, test } from 'bun:test'
import { allBytesOf, bytesOf, readFields, stringOf, varintOf } from '../../src/ankiImport/protobuf'
import { pbBytes, pbString, pbVarint } from './buildApkg'

describe('protobuf reader', () => {
    test('reads varints, strings and nested messages', () => {
        const inner = [...pbString(1, 'héllo'), ...pbVarint(2, 300)]
        const msg = new Uint8Array([...pbVarint(1, 7), ...pbBytes(2, inner), ...pbString(3, 'x'), ...pbString(3, 'y')])
        const f = readFields(msg)
        expect(varintOf(f, 1)).toBe(7)
        const nested = readFields(bytesOf(f, 2)!)
        expect(stringOf(nested, 1)).toBe('héllo')
        expect(varintOf(nested, 2)).toBe(300)
        expect(allBytesOf(f, 3).map(b => new TextDecoder().decode(b))).toEqual(['x', 'y'])
    })

    test('a later value of a field wins, an absent field is undefined', () => {
        const f = readFields(new Uint8Array([...pbVarint(1, 1), ...pbVarint(1, 2)]))
        expect(varintOf(f, 1)).toBe(2)
        expect(varintOf(f, 9)).toBeUndefined()
        expect(bytesOf(f, 1)).toBeUndefined()
    })

    test('a 64-bit negative varint is read as a negative number', () => {
        expect(varintOf(readFields(new Uint8Array(pbVarint(1, -5))), 1)).toBe(-5)
        expect(varintOf(readFields(new Uint8Array(pbVarint(1, 2 ** 40))), 1)).toBe(2 ** 40)
    })

    test('fixed-width fields are kept as raw bytes', () => {
        const f = readFields(new Uint8Array([0x0d, 1, 2, 3, 4, 0x11, 1, 2, 3, 4, 5, 6, 7, 8]))
        expect((f[0].value as Uint8Array).length).toBe(4)
        expect((f[1].value as Uint8Array).length).toBe(8)
    })

    test('a truncated or malformed message throws', () => {
        expect(() => readFields(new Uint8Array([0x0a, 5, 1, 2]))).toThrow()
        expect(() => readFields(new Uint8Array([0x08]))).toThrow()
        expect(() => readFields(new Uint8Array([0x0b]))).toThrow() // start-group wire type
        expect(() => readFields(new Uint8Array(Array(11).fill(0x80)))).toThrow()
    })

    test('an empty message has no fields', () => {
        expect(readFields(new Uint8Array(0))).toEqual([])
    })
})
