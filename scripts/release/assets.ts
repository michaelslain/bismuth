// The one table of release asset names and updater platform keys. version.ts, collect.ts,
// manifest.ts and the release workflow all read it, so a name is spelled once.

export const REPO = 'michaelslain/bismuth'
export const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`

export type PlatformKey =
    | 'darwin-aarch64'
    | 'darwin-x86_64'
    | 'linux-x86_64'
    | 'windows-x86_64'

export type Platform = {
    /** The key under `platforms` in latest.json (Tauri's updater names). */
    key: PlatformKey
    /** The file the updater downloads and verifies; its `.sig` sits beside it. */
    update: (version: string) => string
    /** Files for a person to download by hand (the update file counts when it is also one). */
    installers: (version: string) => string[]
}

export const PLATFORMS: Platform[] = [
    {
        key: 'darwin-aarch64',
        update: v => `Bismuth_${v}_macos_arm64.app.tar.gz`,
        installers: v => [`Bismuth_${v}_macos_arm64.dmg`],
    },
    {
        key: 'darwin-x86_64',
        update: v => `Bismuth_${v}_macos_intel.app.tar.gz`,
        installers: v => [`Bismuth_${v}_macos_intel.dmg`],
    },
    {
        key: 'linux-x86_64',
        update: v => `Bismuth_${v}_linux_x64.AppImage`,
        installers: v => [
            `Bismuth_${v}_linux_x64.AppImage`,
            `Bismuth_${v}_linux_x64.deb`,
        ],
    },
    {
        key: 'windows-x86_64',
        update: v => `Bismuth_${v}_windows_x64_setup.exe`,
        installers: v => [`Bismuth_${v}_windows_x64_setup.exe`],
    },
]

/** The entry of the machine running this: the key mapping collect.ts builds by. */
export function currentPlatform(platform: string = process.platform, arch: string = process.arch): Platform {
    const key: PlatformKey =
        platform === 'darwin'
            ? arch === 'arm64'
                ? 'darwin-aarch64'
                : 'darwin-x86_64'
            : platform === 'win32'
              ? 'windows-x86_64'
              : 'linux-x86_64'
    return PLATFORMS.find(p => p.key === key)!
}

/** The version in a `Bismuth_<version>_…` file name, or null. */
export const versionInName = (file: string): string | null => /^Bismuth_([^_]+)_/.exec(file)?.[1] ?? null

/** Each Mac dmg is uploaded a second time under this version-less name, so
 *  `releases/latest/download/<name>` always serves the newest one; the Homebrew cask
 *  (`Casks/bismuth.rb` in michaelslain/homebrew-tap) downloads it. */
export const latestDmgName = (arch: 'arm64' | 'intel'): string => `Bismuth_macos_${arch}.dmg`

export const CHECKSUMS_NAME = 'SHA256SUMS'
export const MANIFEST_NAME = 'latest.json'

export const sigName = (file: string): string => `${file}.sig`

export const downloadUrl = (version: string, file: string): string =>
    `https://github.com/${REPO}/releases/download/v${version}/${file}`

/** Every file a complete release holds, in a stable order. */
export function releaseAssetNames(version: string): string[] {
    const names: string[] = []
    for (const p of PLATFORMS) {
        for (const f of p.installers(version)) if (!names.includes(f)) names.push(f)
        const u = p.update(version)
        if (!names.includes(u)) names.push(u)
        names.push(sigName(u))
    }
    names.push(CHECKSUMS_NAME, MANIFEST_NAME)
    return names
}

const VERSION = /^\d+\.\d+\.\d+$/

export const isVersion = (v: string): boolean => VERSION.test(v)

/** The version the update files in `files` share, or throws when there are none or they differ. */
export function versionOfAssets(files: string[]): string {
    const found = new Set<string>()
    for (const f of files) {
        for (const p of PLATFORMS) {
            const m = /^Bismuth_(\d+\.\d+\.\d+)_/.exec(f)
            if (m && f === p.update(m[1])) found.add(m[1])
        }
    }
    if (found.size === 0)
        throw new Error(
            'no update file (.app.tar.gz, .AppImage or _setup.exe) with a Bismuth_<version>_ name in this directory',
        )
    if (found.size > 1)
        throw new Error(
            `update files from different versions: ${[...found].sort().join(', ')}`,
        )
    return [...found][0]
}
