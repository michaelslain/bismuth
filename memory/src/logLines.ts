// memory/src/logLines.ts
// Reading a session log line by line.
import { closeSync, openSync, readSync } from 'node:fs'

/** The lines of a file, read a piece at a time: a log full of pictures runs to hundreds of MB. */
export function* linesOf(file: string): Generator<string> {
    const fd = openSync(file, 'r')
    try {
        const piece = Buffer.allocUnsafe(1 << 20)
        let rest: Buffer[] = []
        for (let n = readSync(fd, piece); n > 0; n = readSync(fd, piece)) {
            let from = 0
            for (let nl = piece.indexOf(10); nl !== -1 && nl < n; nl = piece.indexOf(10, from)) {
                rest.push(piece.subarray(from, nl))
                yield Buffer.concat(rest).toString('utf8')
                rest = []
                from = nl + 1
            }
            if (from < n) rest.push(Buffer.from(piece.subarray(from, n)))
        }
        if (rest.length) yield Buffer.concat(rest).toString('utf8')
    } finally {
        closeSync(fd)
    }
}
