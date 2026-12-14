// A minimal protobuf reader: just the wire format, no schema. Anki's collection stores its
// notetypes, templates and media list as protobuf, and the reader only needs a few known fields.

export type ProtoField = {
    /** The field number. */
    no: number
    /** The wire type: 0 varint, 1 fixed64, 2 length-delimited, 5 fixed32. */
    wire: 0 | 1 | 2 | 5
    /** A varint's value (signed 64-bit, as a number), or the raw bytes of any other wire type. */
    value: number | Uint8Array
}

const MAX_VARINT_BYTES = 10

/** Every field of one message, in order. Throws `Error` on a truncated or malformed message. */
export function readFields(bytes: Uint8Array): ProtoField[] {
    const out: ProtoField[] = []
    let pos = 0
    const varint = (): bigint => {
        let result = 0n
        let shift = 0n
        for (let i = 0; i < MAX_VARINT_BYTES; i++) {
            if (pos >= bytes.length) throw new Error('truncated protobuf varint')
            const b = bytes[pos++]
            result |= BigInt(b & 0x7f) << shift
            if ((b & 0x80) === 0) return result
            shift += 7n
        }
        throw new Error('protobuf varint is too long')
    }
    const take = (n: number): Uint8Array => {
        if (n < 0 || pos + n > bytes.length) throw new Error('truncated protobuf field')
        const slice = bytes.subarray(pos, pos + n)
        pos += n
        return slice
    }
    while (pos < bytes.length) {
        const key = Number(varint())
        const no = Math.floor(key / 8)
        const wire = key % 8
        if (no < 1) throw new Error('invalid protobuf field number')
        if (wire === 0) out.push({ no, wire, value: Number(BigInt.asIntN(64, varint())) })
        else if (wire === 1) out.push({ no, wire, value: take(8) })
        else if (wire === 5) out.push({ no, wire, value: take(4) })
        else if (wire === 2) out.push({ no, wire, value: take(Number(varint())) })
        else throw new Error(`unsupported protobuf wire type ${wire}`)
    }
    return out
}

/** The last varint stored under `no` (a later value overrides an earlier one), if any. */
export function varintOf(fields: ProtoField[], no: number): number | undefined {
    let found: number | undefined
    for (const f of fields) if (f.no === no && f.wire === 0) found = f.value as number
    return found
}

/** The last length-delimited value stored under `no`, if any. */
export function bytesOf(fields: ProtoField[], no: number): Uint8Array | undefined {
    let found: Uint8Array | undefined
    for (const f of fields) if (f.no === no && f.wire === 2) found = f.value as Uint8Array
    return found
}

/** Every length-delimited value stored under `no`, in order (a repeated field). */
export function allBytesOf(fields: ProtoField[], no: number): Uint8Array[] {
    return fields.filter(f => f.no === no && f.wire === 2).map(f => f.value as Uint8Array)
}

export function stringOf(fields: ProtoField[], no: number): string | undefined {
    const b = bytesOf(fields, no)
    return b ? new TextDecoder().decode(b) : undefined
}
