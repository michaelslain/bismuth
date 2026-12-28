// Where the machine folder (bismuthHome.ts) really is: links followed, and whether BISMUTH_HOME moved
// it. Apart from bismuthHome.ts because it reads the disk.
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { bismuthHome } from './bismuthHome'

/** `p` with symlinks followed, as far as it exists. */
export function realPath(p: string): string {
    const full = resolve(p)
    try {
        return realpathSync.native(full)
    } catch {
        const up = dirname(full)
        return up === full ? full : join(realPath(up), basename(full))
    }
}

/** True when the machine folder is somewhere other than ~/.bismuth. */
export function isMoved(): boolean {
    const dir = bismuthHome()
    return !isAbsolute(dir) || realPath(dir) !== realPath(join(homedir(), '.bismuth'))
}

/** Whether `path` is the installed binary `file` of the machine folder at `home`, whichever name for that
 *  folder it is written with. */
export function isInstalledBinary(path: string, file: string, home: string): boolean {
    const bin = dirname(path)
    return isAbsolute(path) && basename(path) === file && basename(bin) === 'bin' && realPath(dirname(bin)) === realPath(home)
}

/** The link that leads nowhere on the way to `path`, itself included, and where it points; null when
 *  there is none. No folder can be made at such a path. */
export function brokenLink(path: string): { link: string; target: string } | null {
    for (let p = resolve(path); !existsSync(p) && dirname(p) !== p; p = dirname(p)) {
        try {
            if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
                return { link: p, target: resolve(dirname(p), readlinkSync(p)) }
        } catch {
            // not readable: whoever writes there reports it
        }
    }
    return null
}
