// The release version: one number kept in seven places across six files, checked and rewritten together.
//
//   bun scripts/release/version.ts                prints the version; exits 1 when the places disagree
//   bun scripts/release/version.ts --set 0.2.0    writes every place (bun install --frozen-lockfile still passes)
//   bun scripts/release/version.ts --tag v0.2.0   as the first, and exits 1 unless the tag is v<version>
//   --root <dir>                                  a checkout other than this one (tests)
//
// The places: app/package.json, core/package.json, app/src-tauri/tauri.conf.json,
// app/src-tauri/Cargo.toml, the `bismuth` entry of app/src-tauri/Cargo.lock, and the `app` and
// `core` workspaces in bun.lock. Each is edited in place with a pattern that keeps the rest of the
// file byte for byte, since bun.lock and Cargo.lock are checked against the manifests.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isVersion } from './assets'

type Place = {
    label: string
    file: string
    /** group 1 = text before the version, 2 = the version, 3 = text after. */
    pattern: RegExp
}

const PLACES: Place[] = [
    {
        label: 'app/package.json',
        file: 'app/package.json',
        pattern: /^(\{\s*"name": "@bismuth\/app",\s*"version": ")([^"]+)(")/,
    },
    {
        label: 'core/package.json',
        file: 'core/package.json',
        pattern: /^(\{\s*"name": "@bismuth\/core",\s*"version": ")([^"]+)(")/,
    },
    {
        label: 'tauri.conf.json',
        file: 'app/src-tauri/tauri.conf.json',
        pattern: /^(\{[^]*?\n  "version": ")([^"]+)(")/,
    },
    {
        label: 'Cargo.toml',
        file: 'app/src-tauri/Cargo.toml',
        pattern: /(\[package\]\s[^[]*?\nversion\s*=\s*")([^"]+)(")/,
    },
    {
        label: 'Cargo.lock (bismuth)',
        file: 'app/src-tauri/Cargo.lock',
        pattern: /(\[\[package\]\]\nname = "bismuth"\nversion = ")([^"]+)(")/,
    },
    {
        label: 'bun.lock (app workspace)',
        file: 'bun.lock',
        pattern: /("name": "@bismuth\/app",\s*"version": ")([^"]+)(")/,
    },
    {
        label: 'bun.lock (core workspace)',
        file: 'bun.lock',
        pattern: /("name": "@bismuth\/core",\s*"version": ")([^"]+)(")/,
    },
]

// A Windows runner checks files out with CRLF. Patterns match LF, so text is matched as LF and
// written back with the file's own line endings.
const toLf = (text: string) => text.replace(/\r\n/g, '\n')
const hasCrlf = (text: string) => text.includes('\r\n')

export type VersionReport = { label: string; version: string }[]

export function readVersions(root: string): VersionReport {
    return PLACES.map(p => {
        const path = join(root, p.file)
        if (!existsSync(path)) throw new Error(`${p.file} not found under ${root}`)
        const m = p.pattern.exec(toLf(readFileSync(path, 'utf8')))
        if (!m)
            throw new Error(
                `no version found in ${p.file} for ${p.label}; the layout changed, update PLACES in scripts/release/version.ts`,
            )
        return { label: p.label, version: m[2] }
    })
}

/** The one version every place agrees on, or throws naming each place's value. */
export function agreedVersion(root: string): string {
    const report = readVersions(root)
    const versions = new Set(report.map(r => r.version))
    if (versions.size === 1) return report[0].version
    throw new Error(
        `version differs between files:\n${report.map(r => `  ${r.label.padEnd(26)} ${r.version}`).join('\n')}\nFix: bun scripts/release/version.ts --set <x.y.z>`,
    )
}

export function setVersions(root: string, version: string): void {
    if (!isVersion(version))
        throw new Error(`${version} is not a version; use x.y.z, for example 0.2.0`)
    const files = new Map<string, { text: string; crlf: boolean }>()
    for (const p of PLACES) {
        const path = join(root, p.file)
        const cur = files.get(path)
        const raw = cur ? undefined : readFileSync(path, 'utf8')
        const text = cur ? cur.text : toLf(raw!)
        const out = text.replace(
            p.pattern,
            (_all, a: string, _v: string, c: string) => `${a}${version}${c}`,
        )
        if (!p.pattern.test(text))
            throw new Error(`no version found in ${p.file} for ${p.label}`)
        files.set(path, { text: out, crlf: cur ? cur.crlf : hasCrlf(raw!) })
    }
    for (const [path, { text, crlf }] of files)
        writeFileSync(path, crlf ? text.replace(/\n/g, '\r\n') : text)
}

if (import.meta.main) {
    const argv = process.argv.slice(2)
    const flag = (name: string): string | undefined => {
        const i = argv.indexOf(name)
        return i === -1 ? undefined : argv[i + 1]
    }
    const root = flag('--root') ?? join(import.meta.dir, '..', '..')
    const fail = (message: string): never => {
        console.error(`Error: ${message}`)
        process.exit(1)
    }
    try {
        const set = flag('--set')
        if (argv.includes('--set')) {
            if (!set) fail('--set needs a version, for example --set 0.2.0')
            setVersions(root, set!)
        }
        const version = agreedVersion(root)
        const tag = flag('--tag')
        if (argv.includes('--tag')) {
            if (!tag) fail('--tag needs a tag, for example --tag v0.2.0')
            if (tag !== `v${version}`)
                fail(
                    `tag ${tag} does not match version ${version} (expected v${version}). Fix: bun scripts/release/version.ts --set ${tag!.replace(/^v/, '')} and commit, or tag v${version}`,
                )
        }
        console.log(version)
    } catch (e) {
        fail(e instanceof Error ? e.message : String(e))
    }
}
