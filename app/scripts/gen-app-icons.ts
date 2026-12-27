// Generator: the app's own icon files (app/src-tauri/icons/*), which the installed app, its bundle
// and its Windows executable carry. They show the default mark, the first of MARK_NAMES. Every size
// is drawn for itself rather than scaled down from a large one, so thin lines stay sharp.
//
// Run: cd app && bun run scripts/gen-app-icons.ts
import { Resvg } from '@resvg/resvg-js'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildIcns, buildIco, type IconImage } from './iconFiles'
import { MARK_NAMES, iconTile, type TileShape } from './logoMarks'

const outDir = join(import.meta.dir, '..', 'src-tauri', 'icons')

/** resvg multiplies colour by alpha; an icon file stores the two apart. */
const straight = (pixels: Uint8Array): Uint8Array =>
    pixels.map((v, i) => {
        const alpha = pixels[i | 3]
        return i % 4 === 3 || !alpha ? v : Math.min(255, Math.round((v * 255) / alpha))
    })

const draw = (size: number, shape: TileShape): IconImage => {
    const image = new Resvg(iconTile(MARK_NAMES[0], size, shape)).render()
    return { size, png: image.asPng(), pixels: straight(image.pixels) }
}
const write = (file: string, bytes: Uint8Array) => {
    writeFileSync(join(outDir, file), bytes)
    console.log(`wrote ${file} (${bytes.length} bytes)`)
}

for (const [file, size] of [
    ['32x32.png', 32],
    ['64x64.png', 64],
    ['128x128.png', 128],
    ['128x128@2x.png', 256],
    ['icon.png', 512],
] as const)
    write(file, draw(size, 'mac').png)
write('icon.icns', buildIcns([16, 32, 64, 128, 256, 512, 1024].map(s => draw(s, 'mac'))))

for (const size of [30, 44, 71, 89, 107, 142, 150, 284, 310])
    write(`Square${size}x${size}Logo.png`, draw(size, 'flush').png)
write('StoreLogo.png', draw(50, 'flush').png)
write('icon.ico', buildIco([32, 16, 24, 48, 64, 256].map(s => draw(s, 'flush'))))
