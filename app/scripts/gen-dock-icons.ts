// Generator: draw each Bismuth logo mark as a macOS dock-icon PNG
// (app/src-tauri/icons/marks/<name>.png).
//
// Each output is the mark on a dark rounded "squircle" tile with transparent dock padding around it
// (`iconTile` in logoMarks.ts). The Rust side (src-tauri/src/lib.rs) loads the one matching
// `.settings`' appearance.icon and sets it as the app icon at startup (the only timing that doesn't
// blank the WKWebView, see the dock-icon notes in lib.rs).
//
// Run: cd app && bun run scripts/gen-dock-icons.ts
import { Resvg } from '@resvg/resvg-js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MARK_NAMES, iconTile } from './logoMarks'

const outDir = join(import.meta.dir, '..', 'src-tauri', 'icons', 'marks')
mkdirSync(outDir, { recursive: true })

for (const name of MARK_NAMES) {
    const png = new Resvg(iconTile(name, 1024, 'mac')).render().asPng()
    writeFileSync(join(outDir, `${name}.png`), png)
    console.log(`wrote marks/${name}.png (${png.length} bytes)`)
}
console.log(`done: ${MARK_NAMES.length} icons`)
