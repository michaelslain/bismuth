// The oldest Bun that can build and run Bismuth, and the check that refuses an older one.
//
// Under Bun 1.3.14 every build step succeeds and the backend then dies with "Segmentation fault at
// address 0x0" on the first graph layout, in the compiled sidecar and from source alike. So a build,
// `dev:browser`, `dev:app` and a source update (core/src/selfUpdate.ts, which runs this file as a
// script from the clone it just pulled) all ask here first.
//
// It runs on the very Buns it refuses: keep it free of imports and of Bun APIs an old one may lack.

/** The release workflow's own floor (.github/workflows/release.yml): before 1.4.3 `Bun.spawnSync` can
 *  spin forever, and a built app carries the Bun it was built with. The layout crash ends earlier:
 *  serving a vault of linked notes, 1.3.14 crashes and 1.4.0 answers. docs/overview/install.md
 *  names the same version (bunVersion.test.ts). */
export const MIN_BUN = '1.4.3'

/** What to tell the person when `version` is older than MIN_BUN, or null when it is new enough.
 *  `path` is the Bun that ran, since a machine can hold more than one. */
export function tooOldBun(version: string, path: string): string | null {
    if (version.localeCompare(MIN_BUN, 'en', { numeric: true }) >= 0) return null
    return `Bun ${version} (${path}) is too old for Bismuth, which needs Bun ${MIN_BUN} or newer. Run \`bun upgrade\`, or \`brew upgrade bun\` if Homebrew installed it, then try again.`
}

/** Exit with that message when the Bun running this process is too old. */
export function requireBun(): void {
    const refusal = tooOldBun(Bun.version, process.execPath)
    if (!refusal) return
    console.error(refusal)
    process.exit(1)
}

if (import.meta.main) requireBun()
