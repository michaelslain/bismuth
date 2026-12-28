// The sidecar of a daemon button press, `<vault>/.daemon/buttons/.state/<key>.json`. Its own module so that the daemon,
// which writes the outcome, does not load the settings chain a press needs (buttonState.ts).
import { readAllKept, writeKept } from '../keptFolder'
import type { ButtonState } from './buttonTypes'

export const BUTTON_STATE = '.daemon/buttons/.state'

const isButtonState = (data: unknown): boolean => {
    const { status, host, prompt } = (data ?? {}) as Partial<ButtonState>
    return typeof host === 'string' && typeof prompt === 'string' && ['working', 'done', 'failed'].includes(status ?? '')
}

/** The stored states for `keys`. One that is missing or malformed is absent, and so are all where a link leads to files
 *  that are no button's. */
export function readButtonStates(vault: string, keys: string[]): Record<string, ButtonState> {
    const texts = readAllKept(vault, BUTTON_STATE, keys.map(key => `${key}.json`))
    const states: Record<string, ButtonState> = {}
    for (const key of keys) {
        try {
            const state = JSON.parse(texts.get(`${key}.json`) ?? 'null') as ButtonState | null
            if (state) states[key] = state
        } catch {
            // half a file is no state
        }
    }
    return states
}

export const readButtonState = (vault: string, key: string): ButtonState | null => readButtonStates(vault, [key])[key] ?? null

/** Write a button's sidecar, whole or not at all: core and the daemon read each other's. */
export function writeButtonState(vault: string, key: string, state: ButtonState, may?: (real: string) => boolean): void {
    writeKept(vault, BUTTON_STATE, `${key}.json`, JSON.stringify(state, null, 2), isButtonState, may)
}
