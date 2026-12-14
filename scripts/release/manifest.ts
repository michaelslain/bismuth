// Writes latest.json (what the updater reads) and SHA256SUMS for a directory of release assets.
//
//   bun scripts/release/manifest.ts --dir <dir> [--pub-date <iso>]
//
// The directory holds each platform's update file with its `.sig` beside it (made by
// `tauri signer sign`). Fails, naming the fix, when an update file has no `.sig`, when a platform's
// update file is missing, or when the files come from different versions.
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    CHECKSUMS_NAME,
    MANIFEST_NAME,
    PLATFORMS,
    downloadUrl,
    sigName,
    versionOfAssets,
} from './assets'

export type Manifest = {
    version: string
    notes: string
    pub_date: string
    platforms: Record<string, { signature: string; url: string }>
}

export function buildManifest(dir: string, pubDate: string): Manifest {
    const files = readdirSync(dir)
    const version = versionOfAssets(files)
    const platforms: Manifest['platforms'] = {}
    const problems: string[] = []
    for (const p of PLATFORMS) {
        const file = p.update(version)
        if (!files.includes(file)) {
            problems.push(`${p.key}: ${file} is missing`)
            continue
        }
        const sig = join(dir, sigName(file))
        if (!existsSync(sig)) {
            problems.push(
                `${p.key}: ${sigName(file)} is missing; sign it with \`tauri signer sign\``,
            )
            continue
        }
        // The whole content of the .sig file; trailing whitespace is not part of the base64.
        platforms[p.key] = {
            signature: readFileSync(sig, 'utf8').trim(),
            url: downloadUrl(version, file),
        }
    }
    if (problems.length)
        throw new Error(`cannot write ${MANIFEST_NAME}:\n  ${problems.join('\n  ')}`)
    return { version, notes: '', pub_date: pubDate, platforms }
}

export function checksums(dir: string): string {
    const names = readdirSync(dir)
        .filter(n => n !== CHECKSUMS_NAME && n !== MANIFEST_NAME)
        .sort()
    return names
        .map(n => `${createHash('sha256').update(readFileSync(join(dir, n))).digest('hex')}  ${n}\n`)
        .join('')
}

if (import.meta.main) {
    const argv = process.argv.slice(2)
    const flag = (name: string): string | undefined => {
        const i = argv.indexOf(name)
        return i === -1 ? undefined : argv[i + 1]
    }
    const dir = flag('--dir')
    if (!dir) {
        console.error('Error: --dir <dir> is required, for example --dir release-assets')
        process.exit(1)
    }
    try {
        const manifest = buildManifest(dir!, flag('--pub-date') ?? new Date().toISOString())
        writeFileSync(join(dir!, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n')
        // After latest.json is excluded by name, so the sums never depend on it.
        writeFileSync(join(dir!, CHECKSUMS_NAME), checksums(dir!))
        console.log(`${MANIFEST_NAME}: ${manifest.version}, ${Object.keys(manifest.platforms).join(', ')}`)
    } catch (e) {
        console.error(`Error: ${e instanceof Error ? e.message : String(e)}`)
        process.exit(1)
    }
}
