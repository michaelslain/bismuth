// The config writes of a base file: BaseSettings' SAVE plan, and the one-key writes a view's own
// controls make. The plan itself is pure and lives in baseSettingsPlan.ts.

import { api } from '../api'
import { pushFailureToast } from '../ui/toastStore'
import { deleteBaseConfigKey, setBaseConfigKey } from '../../../core/src/bases/baseFile'
import type { WriteOp } from './baseSettingsPlan'

async function runOp(path: string, o: WriteOp): Promise<void> {
    if (o.op === 'set') await api.setProperty(path, o.key, o.value)
    else await api.deleteProperty(path, o.key)
}

/** Run a plan against the base file, all of it or none: several ops are one write, refused when the
 *  file changed since it was read. */
export async function runOps(path: string, ops: WriteOp[]): Promise<void> {
    if (ops.length < 2) {
        for (const o of ops) await runOp(path, o)
        return
    }
    const before = await api.read(path)
    const next = ops.reduce(
        (text, o) =>
            o.op === 'set'
                ? setBaseConfigKey(path, text, o.key, o.value)
                : deleteBaseConfigKey(path, text, o.key),
        before,
    )
    if (next === before) return
    if ((await api.writeChecked(path, next, before)).conflict)
        throw new Error('the file changed while saving, try again')
}

/** Write one config key (`undefined` removes it), then `refetch`. A refused write is said and
 *  nothing is refetched. */
export async function writeConfig(
    path: string,
    key: string,
    value: unknown,
    refetch?: () => unknown,
): Promise<void> {
    try {
        await runOp(
            path,
            value === undefined ? { op: 'delete', key } : { op: 'set', key, value },
        )
    } catch (e) {
        pushFailureToast(`Could not save the setting: ${(e as Error).message}`, e)
        return
    }
    await refetch?.()
}
