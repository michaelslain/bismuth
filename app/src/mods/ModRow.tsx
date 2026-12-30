// app/src/mods/ModRow.tsx: one mod on the mods page, a row of ModsPage's list grid (it subgrids the
// page's columns): a [ ] / [x] box, the name, a few words on what it does, and a hover `open` for
// its mod.json. The whole row is the switch. A broken mod's box reads [!]; hovering or focusing the
// row swaps its words for why it is not running, and its tooltip holds the full account. A mod that core tells as off
// with a reason keeps its [ ] box and shows the reason the same way.
import { Show, type Component } from 'solid-js'
import type { ModListEntry } from '../../../core/src/mods/types'
import Text from '../ui/Text'
import TextButton from '../ui/TextButton'
import BracketToggle from '../ui/BracketToggle'
import { isConfirmKey } from '../ui/widgetKeys'
import { useTabStop } from '../ui/tabScopeContext'
import { troubleDetail, troubleShort } from './modTrouble'
import styles from './ModRow.module.css'

export type ModRowProps = {
    mod: ModListEntry
    onSwitch: (on: boolean) => void
    onOpenManifest: () => void
    tabindex?: number
    class?: string
}

const ModRow: Component<ModRowProps> = props => {
    const tabStop = useTabStop()
    const on = () => props.mod.state === 'on'
    const trouble = () => troubleShort(props.mod)
    // An invalid mod cannot be switched on: its row opens the mod.json that needs fixing instead.
    const act = () => (props.mod.valid ? props.onSwitch(!on()) : props.onOpenManifest())
    return (
        <div
            role="switch"
            aria-checked={on()}
            aria-disabled={props.mod.valid ? undefined : 'true'}
            tabindex={props.tabindex ?? tabStop()}
            title={troubleDetail(props.mod, new Date()) ?? undefined}
            data-mod={props.mod.id}
            class={[styles.row, trouble() ? styles.broken : '', props.class ?? '']
                .filter(Boolean)
                .join(' ')}
            onClick={act}
            onKeyDown={e => {
                // ui-confirm (rebindable) plus Space, a switch's own activation key (WAI-ARIA).
                if (!isConfirmKey(e) && e.key !== ' ') return
                e.preventDefault()
                act()
            }}
        >
            {/* one that core holds off reads as switched off: switching it on is what starts it */}
            <BracketToggle checked={on()} state={trouble() && !props.mod.reason ? 'blocked' : undefined} />
            <Text as="span" size="ui" tone={on() ? 'default' : 'muted'} class={`${styles.cell} ${styles.name}`}>
                {props.mod.name}
            </Text>
            <div class={styles.cell}>
                <Text as="span" size="ui" tone="muted" class={styles.description}>
                    {props.mod.description}
                </Text>
                <Show when={trouble()}>
                    {t => (
                        <Text as="span" size="ui" tone="danger" class={styles.trouble} data-testid="mod-trouble">
                            {props.mod.state}: {t()}
                        </Text>
                    )}
                </Show>
            </div>
            <div
                class={styles.actions}
                onClick={e => e.stopPropagation()}
                onKeyDown={e => {
                    if (isConfirmKey(e) || e.key === ' ') e.stopPropagation()
                }}
            >
                <TextButton onClick={() => props.onOpenManifest()}>open</TextButton>
            </div>
        </div>
    )
}

export default ModRow
