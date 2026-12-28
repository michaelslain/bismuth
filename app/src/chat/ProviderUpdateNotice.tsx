// app/src/chat/ProviderUpdateNotice.tsx
// The word beside the model word that says the chat's ai tool is outdated (`update claude code`); a click
// opens the model dialog, whose provider line updates it. Draws nothing when the tool is up to date or
// could not be checked.
import { createEffect, on, onCleanup, onMount, Show, type Component } from 'solid-js'
import styles from './ProviderUpdateNotice.module.css'
import PlainButton from '../ui/PlainButton'
import Text from '../ui/Text'
import { checkProviderUpdate, outdatedProvider } from './providerNotice'
import { versionText } from './providerVersion'

export type ProviderUpdateNoticeProps = {
    /** The connector's backend id. */
    provider: string
    /** Opens the model dialog. */
    onOpen: () => void
    class?: string
}

const ProviderUpdateNotice: Component<ProviderUpdateNoticeProps> = props => {
    const check = () => void checkProviderUpdate(props.provider)
    createEffect(on(() => props.provider, check))
    // back from a terminal or another app, where the tool may have been updated
    onMount(() => window.addEventListener('focus', check))
    onCleanup(() => window.removeEventListener('focus', check))
    return (
        <Show when={outdatedProvider(props.provider)}>
            {s => (
                <Text
                    as="span"
                    inherit
                    class={`${styles.root} ${props.class ?? ''}`}
                    data-chat-update
                    data-testid="chat-update-notice"
                >
                    <PlainButton
                        class={styles.word}
                        title={`${s().label} is outdated: ${versionText(s())}`}
                        aria-haspopup="dialog"
                        onClick={() => props.onOpen()}
                    >
                        update {s().label.toLowerCase()}
                    </PlainButton>
                </Text>
            )}
        </Show>
    )
}

export default ProviderUpdateNotice
