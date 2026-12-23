import { realpathSync } from 'node:fs'

/** The person's own vault: the folder `flag` names, else `BISMUTH_VAULT`; null when neither names one.
 *  A folder that does not exist throws, so a read-deny never covers nothing. */
export const realVault = (flag?: string, env: Record<string, string | undefined> = process.env): string | null => {
    const dir = flag || env.BISMUTH_VAULT
    return dir ? realpathSync(dir) : null
}
