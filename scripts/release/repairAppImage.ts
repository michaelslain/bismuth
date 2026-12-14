// linuxdeploy runs patchelf and strip over everything it bundles, and on a Bun-compiled executable
// that corrupts it: the payload Bun appends to its own runtime is not part of any ELF section, so
// the file no longer starts. This unpacks an AppImage, compares every binary the build staged
// with what ended up inside, restores any that differ and packs the image again.
//
//   bun scripts/release/repairAppImage.ts <file.AppImage> [--root <repo checkout>]
//
// It compares `bismuth-core` and every other binary under app/src-tauri/binaries and the
// resources (bismuth-tools/bin, daemon/bin, ort) by sha256. The image is packed again with its own
// runtime (the bytes before the squashfs, so the signature of the runtime is untouched) and the
// compression it already used, using mksquashfs from squashfs-tools; nothing is downloaded.
// Prints what it restored; exits 1 when anything still differs, or on any failure.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
    chmodSync,
    copyFileSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

export type Original = {
    /** What to call it in output. */
    name: string
    /** The staged file. */
    path: string
    /** The path under the AppImage's AppDir must end with this (forward slashes). */
    suffix: string
    /** Missing from the image fails the repair (true for bismuth-core). */
    required: boolean
}

export type RepairResult = {
    checked: string[]
    restored: string[]
    missing: string[]
    stillDiffering: string[]
}

const sha256 = (path: string): string =>
    createHash('sha256').update(readFileSync(path)).digest('hex')

function walk(dir: string, out: string[] = []): string[] {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p, out)
        else if (e.isFile()) out.push(p)
    }
    return out
}

const TRIPLE = /-(?:x86_64|aarch64|i686|armv7)-[A-Za-z0-9_-]+?(?:\.exe)?$/

/** The staged binaries and resource binaries of a checkout, as things to look for in an AppImage. */
export function collectOriginals(repo: string): Original[] {
    const tauri = join(repo, 'app', 'src-tauri')
    const out: Original[] = []
    const binaries = join(tauri, 'binaries')
    if (existsSync(binaries))
        for (const f of readdirSync(binaries)) {
            // Tauri drops the target triple when it bundles an externalBin.
            const bare = f.replace(TRIPLE, '')
            out.push({
                name: `binaries/${f}`,
                path: join(binaries, f),
                suffix: `/${bare}`,
                required: bare === 'bismuth-core',
            })
        }
    for (const dir of ['bismuth-tools/bin', 'daemon/bin', 'ort']) {
        const abs = join(tauri, 'resources', dir)
        if (!existsSync(abs)) continue
        for (const f of walk(abs)) {
            const rel = relative(join(tauri, 'resources'), f).split('\\').join('/')
            out.push({ name: `resources/${rel}`, path: f, suffix: `/${rel}`, required: false })
        }
    }
    return out
}

/** Compare each original with its copy under `appDir`, and copy the original over any that differ. */
export function repairTree(appDir: string, originals: Original[]): RepairResult {
    const files = walk(appDir).map(f => ({
        path: f,
        key: '/' + relative(appDir, f).split('\\').join('/'),
    }))
    const result: RepairResult = { checked: [], restored: [], missing: [], stillDiffering: [] }
    for (const o of originals) {
        // The first file whose path ends with the suffix; symlinks are not walked, so only real files match.
        const hit = files.find(f => f.key.endsWith(o.suffix))
        if (!hit) {
            if (o.required) result.missing.push(o.name)
            continue
        }
        result.checked.push(o.name)
        if (sha256(hit.path) === sha256(o.path)) continue
        copyFileSync(o.path, hit.path)
        chmodSync(hit.path, statSync(o.path).mode & 0o777)
        if (sha256(hit.path) !== sha256(o.path)) result.stillDiffering.push(o.name)
        else result.restored.push(o.name)
    }
    return result
}

function run(cmd: string, args: string[], cwd?: string): string {
    const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28 })
    if (r.error || r.status !== 0)
        throw new Error(
            `${cmd} ${args.join(' ')} failed: ${r.error?.message ?? r.stderr.trim() ?? r.status}`,
        )
    return r.stdout
}

function need(tool: string): void {
    if (spawnSync(tool, ['-version'], { stdio: 'ignore' }).error)
        throw new Error(
            `${tool} not found. Fix: sudo apt-get install squashfs-tools (it repacks the image with its own runtime; nothing is downloaded)`,
        )
}

function extract(appImage: string, into: string): string {
    run(appImage, ['--appimage-extract'], into)
    return join(into, 'squashfs-root')
}

function main(): void {
    const argv = process.argv.slice(2)
    const i = argv.indexOf('--root')
    const root = i === -1 ? join(import.meta.dir, '..', '..') : argv[i + 1]
    const given = argv.find((a, j) => !a.startsWith('--') && argv[j - 1] !== '--root')
    if (!given) throw new Error('usage: repairAppImage.ts <file.AppImage> [--root <repo>]')
    const appImage = resolve(given)
    if (process.platform !== 'linux')
        throw new Error('an AppImage can only be unpacked on Linux; run this on the Linux runner')
    if (!existsSync(appImage)) throw new Error(`${appImage} not found`)
    chmodSync(appImage, 0o755)
    need('mksquashfs')
    need('unsquashfs')

    const originals = collectOriginals(root)
    if (!originals.some(o => o.required))
        throw new Error(
            `no staged bismuth-core under ${join(root, 'app/src-tauri/binaries')}. Fix: build first with \`cd app && bun run tauri build\``,
        )
    const work = mkdtempSync(join(tmpdir(), 'repair-appimage-'))
    try {
        const appDir = extract(appImage, work)
        const result = repairTree(appDir, originals)
        for (const m of result.missing) console.error(`not in the AppImage: ${m}`)
        if (result.restored.length === 0 && result.stillDiffering.length === 0) {
            console.log(`${result.checked.length} binaries checked, none differ`)
            if (result.missing.length) process.exit(1)
            return
        }
        for (const r of result.restored) console.log(`restored ${r}`)
        for (const r of result.stillDiffering) console.error(`still differs: ${r}`)
        if (result.stillDiffering.length) process.exit(1)

        // Pack again: the runtime is everything before the squashfs.
        const offset = Number(run(appImage, ['--appimage-offset']).trim())
        if (!Number.isInteger(offset) || offset <= 0)
            throw new Error(`could not read the squashfs offset of ${appImage}`)
        const stat = run('unsquashfs', ['-s', '-o', String(offset), appImage])
        const comp = /Compression\s+(\w+)/.exec(stat)?.[1] ?? 'gzip'
        const sqfs = join(work, 'image.squashfs')
        run('mksquashfs', [appDir, sqfs, '-root-owned', '-noappend', '-comp', comp])
        const runtime = readFileSync(appImage).subarray(0, offset)
        writeFileSync(appImage, Buffer.concat([runtime, readFileSync(sqfs)]))
        chmodSync(appImage, 0o755)

        // The repaired image must now hold every original byte for byte.
        rmSync(join(work, 'squashfs-root'), { recursive: true, force: true })
        const again = repairTree(extract(appImage, work), originals)
        if (again.restored.length || again.stillDiffering.length) {
            console.error(
                `repacked image still differs: ${[...again.restored, ...again.stillDiffering].join(', ')}`,
            )
            process.exit(1)
        }
        console.log(`repacked ${appImage} (${comp}), ${result.restored.length} restored, all ${again.checked.length} verified`)
    } finally {
        rmSync(work, { recursive: true, force: true })
    }
}

if (import.meta.main) {
    try {
        main()
    } catch (e) {
        console.error(`Error: ${e instanceof Error ? e.message : String(e)}`)
        process.exit(1)
    }
}
