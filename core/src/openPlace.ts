// core/src/openPlace.ts
// Where an open file is, as the system knows it: a path that was looked up before or after the file was opened can have led
// elsewhere at that moment.
import { readlinkSync } from 'node:fs'
import { createRequire } from 'node:module'

/** The most a path takes, in the bytes of UTF-8, with room for what stands before it in the answer. */
const ANSWER_BYTES = 8192

type Ask = (fd: number) => string | undefined

/** `fgetattrlist` with ATTR_CMN_FULLPATH, which unlike `fcntl(F_GETPATH)` takes a fixed number of arguments. */
function macPlace(): Ask {
    const { dlopen } = createRequire(import.meta.url)('bun:ffi') as typeof import('bun:ffi')
    const { symbols } = dlopen('/usr/lib/libSystem.B.dylib', {
        fgetattrlist: { args: ['i32', 'ptr', 'ptr', 'u64', 'u32'], returns: 'i32' },
    })
    // struct attrlist: how many groups, then the bits of each; the first is the common one
    const asked = new DataView(new ArrayBuffer(24))
    asked.setUint16(0, 5, true)
    asked.setUint32(4, 0x08000000, true)
    return fd => {
        const answer = Buffer.alloc(ANSWER_BYTES)
        if (symbols.fgetattrlist(fd, new Uint8Array(asked.buffer), answer, BigInt(answer.length), 0) !== 0) return undefined
        // the length of it all, then where the text is, counted from here, and its length with the closing zero
        const from = 4 + answer.readInt32LE(4)
        const length = answer.readUInt32LE(8)
        if (length < 2 || from + length > answer.length) return undefined
        return answer.toString('utf8', from, from + length - 1)
    }
}

const linuxPlace: Ask = fd => readlinkSync(`/proc/self/fd/${fd}`)

let ask: Ask | null | undefined

/** The path of the file open as `fd`, no link in it; undefined where the system does not tell. Of a file that is gone it can
 *  be a path that holds nothing, or another file. */
export function placeOfOpen(fd: number): string | undefined {
    try {
        ask ??= process.platform === 'darwin' ? macPlace() : process.platform === 'linux' ? linuxPlace : null
        const place = ask?.(fd)
        return place?.startsWith('/') ? place : undefined
    } catch {
        return undefined
    }
}
