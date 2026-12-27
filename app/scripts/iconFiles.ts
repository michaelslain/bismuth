// app/scripts/iconFiles.ts
// The two container formats an app icon ships in, built from finished images: a Windows `.ico` and a
// macOS `.icns`. Pure bytes in, bytes out.

export type IconImage = { size: number; png: Uint8Array; /** RGBA, row by row */ pixels: Uint8Array }

const u32be = (n: number): Buffer => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
}

/** A Windows icon holding each image as a PNG. The first is the one a reader falls back to. */
export function buildIco(images: IconImage[]): Buffer {
    const head = Buffer.alloc(6 + images.length * 16)
    head.writeUInt16LE(1, 2) // an icon, not a cursor
    head.writeUInt16LE(images.length, 4)
    let offset = head.length
    images.forEach(({ size, png }, i) => {
        const at = 6 + i * 16
        head[at] = size % 256 // 256 is written as 0
        head[at + 1] = size % 256
        head.writeUInt16LE(1, at + 4) // colour planes
        head.writeUInt16LE(32, at + 6) // bits per pixel
        head.writeUInt32LE(png.length, at + 8)
        head.writeUInt32LE(offset, at + 12)
        offset += png.length
    })
    return Buffer.concat([head, ...images.map(i => i.png)])
}

/** icns run-length coding of one colour channel: a byte under 128 is that many + 1 literal bytes, one
 *  from 128 up is the next byte repeated that many - 125 times (3 to 130). */
export function packChannel(channel: Uint8Array): Buffer {
    const out: number[] = []
    let literal: number[] = []
    const flush = () => {
        if (literal.length) out.push(literal.length - 1, ...literal)
        literal = []
    }
    for (let i = 0; i < channel.length; ) {
        let run = 1
        while (run < 130 && i + run < channel.length && channel[i + run] === channel[i]) run++
        if (run >= 3) {
            flush()
            out.push(run + 125, channel[i])
            i += run
        } else {
            literal.push(channel[i++])
            if (literal.length === 128) flush()
        }
    }
    flush()
    return Buffer.from(out)
}

const channelOf = ({ pixels }: IconImage, c: number): Uint8Array =>
    pixels.filter((_, i) => i % 4 === c)

/** PNG chunk types by pixel size: the plain one, and the one for half that size on a 2x screen. */
const PNG_CHUNKS: Record<number, string[]> = {
    32: ['ic11'],
    64: ['ic12'],
    128: ['ic07'],
    256: ['ic08', 'ic13'],
    512: ['ic09', 'ic14'],
    1024: ['ic10'],
}
/** 16 and 32px on a 1x screen: run-length colour plus a separate mask, the form every macOS reads. */
const RAW_CHUNKS: Record<number, [colour: string, mask: string]> = {
    16: ['is32', 's8mk'],
    32: ['il32', 'l8mk'],
}

/** A macOS icon from images of 16, 32, 64, 128, 256, 512 and 1024px. */
export function buildIcns(images: IconImage[]): Buffer {
    const chunk = (type: string, data: Uint8Array) =>
        Buffer.concat([Buffer.from(type, 'latin1'), u32be(data.length + 8), data])
    const body = images.flatMap(image => {
        const raw = RAW_CHUNKS[image.size]
        return [
            ...(raw
                ? [
                      chunk(raw[0], Buffer.concat([0, 1, 2].map(c => packChannel(channelOf(image, c))))),
                      chunk(raw[1], channelOf(image, 3)),
                  ]
                : []),
            ...(PNG_CHUNKS[image.size] ?? []).map(type => chunk(type, image.png)),
        ]
    })
    return chunk('icns', Buffer.concat(body))
}
