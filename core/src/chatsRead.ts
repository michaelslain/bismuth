// Where the daemon keeps how far it read each chat of a vault (daemon/src/daemon/newChats.ts), and the note it leaves
// for the doctor while it cannot read any. Both are this computer's, as the chat logs are, so neither is in the vault.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { realpathLoose } from './realPath'
import { daemonMachineDir } from './vaultRegistry'

const place = (root: string) => join(daemonMachineDir(), 'chats-read', createHash('sha256').update(realpathLoose(root)).digest('hex').slice(0, 24))

export const chatsReadFile = (root: string): string => `${place(root)}.json`
/** Empty: what could not be read may be a hidden name. */
export const chatsNotReadFile = (root: string): string => `${place(root)}.stopped`
