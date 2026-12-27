// A link inside the vault that an agent's script left where the app keeps something of its own. The app writes there
// for the person, whom no visibility rule holds back, so following the link would write over a hidden note, over
// `.settings`, or into `.daemon/processes`, whose definitions the daemon runs.
import { readlinkSync } from 'node:fs'
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path'
import { AGENT_PROTECTED_PATHS, leadsTo, normalizeForCompare } from './visibility'

const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder + sep)

/** As many links as a system follows at the most. */
const MAX_LINKS = 64

/** What the link `path` holds, or undefined for anything else, such as a name too long to be one. */
function linkAt(path: string): string | undefined {
    try {
        return readlinkSync(path)
    } catch {
        return undefined
    }
}

/** Every place the links on `path` lead to, one link at a time: a protected file is known by its path, which the end
 *  of a chain does not show when that file is a link itself. */
function linkTargets(path: string): string[] {
    const targets: string[] = []
    const from = resolve(path)
    let at = parse(from).root
    let names = from.slice(at.length).split(sep).filter(n => n !== '')
    while (names.length > 0 && targets.length < MAX_LINKS) {
        const [name, ...rest] = names as [string, ...string[]]
        names = rest
        // each part of `at` is real, so `..` is the folder above it
        const next = join(at, name)
        const to = linkAt(next)
        if (to === undefined) {
            at = next
            continue
        }
        const { root } = parse(to)
        if (root) at = root
        names = [...to.slice(root.length).split(sep).filter(n => n !== '' && n !== '.'), ...rest]
        targets.push(join(at, ...names))
    }
    return targets
}

/** Whether a link on `path` leads to what decides what is hidden or what the daemon runs, in this vault or another:
 *  one of the {@link AGENT_PROTECTED_PATHS}, also when that is a link itself. */
export const leadsToProtected = (path: string): boolean =>
    linkTargets(path).some(p => {
        const at = `/${normalizeForCompare(p)}/`
        return AGENT_PROTECTED_PATHS.some(kept => at.includes(`/${kept}/`))
    })

/** {@link leadsToProtected} for `rel` in the vault, whose own protected files may be kept under other names. */
export function isLinkToProtected(vault: string, rel: string): boolean {
    const root = resolve(vault)
    const at = (path: string) => normalizeForCompare(leadsTo(path))
    const real = at(join(root, rel))
    return leadsToProtected(join(root, rel)) || AGENT_PROTECTED_PATHS.some(p => isWithin(real, at(join(root, p))))
}

/** Whether `rel` in the vault goes through a link to another place of the same vault, or to a protected file of any.
 *  Any other link that leads outside is the person's own arrangement, and so is a `.daemon` kept elsewhere. */
export function isStrayLink(vault: string, rel: string): boolean {
    const root = resolve(vault)
    const own = join(root, rel)
    const real = normalizeForCompare(leadsTo(own))
    const tops = [root, join(root, '.daemon')].map(top => ({ inner: relative(top, own), real: leadsTo(top) }))
    if (tops.some(t => !t.inner.startsWith('..') && normalizeForCompare(join(t.real, t.inner)) === real)) return false
    return isLinkToProtected(vault, rel) || tops.some(t => isWithin(real, normalizeForCompare(t.real)))
}

/** Whether a link on the way to `rel` in the vault has it land in or on a protected file of any vault, or on a folder
 *  that holds one of this vault. `rel` itself may be a link: it is what is moved. The protected files by their own path
 *  are not meant, since those are the person's to change, and neither is a folder of the vault that one of them is a
 *  link to. */
export function isThroughLinkToProtected(vault: string, rel: string): boolean {
    if (AGENT_PROTECTED_PATHS.some(p => rel === p || rel.startsWith(`${p}/`))) return false
    const root = resolve(vault)
    const landing = (path: string) => join(leadsTo(join(root, dirname(path))), basename(path))
    // letter for letter: where the disk tells case apart, `.Daemon` may be a link to `.daemon`
    if (landing(rel) === join(leadsTo(root), rel)) return false
    if (isLinkToProtected(vault, dirname(rel))) return true
    const lands = normalizeForCompare(landing(rel))
    // a protected file that is a link itself is at two places
    const kept = AGENT_PROTECTED_PATHS.flatMap(p => [landing(p), leadsTo(join(root, p))]).map(p => normalizeForCompare(p))
    if (kept.some(p => isWithin(lands, p) || isWithin(p, lands))) return true
    // of another vault; a `settings.yaml` outside is any program's
    return /\/(\.settings|\.daemon(\/processes)?)$/.test(lands.replaceAll(sep, '/'))
}
