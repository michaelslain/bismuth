// app/src/ui/menuKeys.ts
// A menu opened from a field takes its keys on the document (ui/ContextMenu) while the focus stays in
// the field, so the field sees each one first. A field asks this and leaves the key alone: typing it
// too would change the words the picked row is about.
import { hasActiveMenu } from '../activeMenu'
import { isConfirmKey, isDismissKey } from './widgetKeys'

const MOVES = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']

/** Whether `e` is for the open menu, not for the field that has the focus. */
export function isMenuKey(e: KeyboardEvent): boolean {
    return hasActiveMenu() && (MOVES.includes(e.key) || isConfirmKey(e) || isDismissKey(e))
}
