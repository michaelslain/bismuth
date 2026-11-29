import { dirname } from 'node:path'

/** The vault root of a memory dir: memory lives at `<vault>/.daemon/memory`, two levels up. */
export function vaultRootOfMemoryDir(dir: string): string {
    return dirname(dirname(dir))
}
