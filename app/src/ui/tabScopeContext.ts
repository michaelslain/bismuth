import { createContext, useContext } from 'solid-js'

/** True inside a `<TabScope>`: a form whose fields and buttons Tab cycles through. */
export const TabScopeContext = createContext(false)

/** The tabindex a focusable primitive renders when its caller passed none: 0 inside a TabScope,
 *  -1 outside, so chrome is never a Tab stop. */
export function useTabStop(): () => 0 | -1 {
    const inScope = useContext(TabScopeContext)
    return () => (inScope ? 0 : -1)
}
