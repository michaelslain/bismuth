// app/src/UpdateBanner.tsx
// A slim top bar shown when a newer Bismuth is available (auto-detected by updateCheck.ts):
// commits on origin/main for a source build, a newer GitHub release for a downloaded one,
// and for as long as an update runs. `update` starts the shared run (updateRun.ts),
// the same one the commands, auto-update and the CLI drive, so the phase readout and the `cancel`
// that replaces `update` mid-run match the progress toast whoever started it.
//
// It IS a ViewBar, not a callout: the message is the identity, the phase is a readout, update +
// dismiss are the actions. That is what puts it on the toolbars' edges — same --h-band height, the
// same --sp-5 inset (ViewBar renders through ui/Band), the same hairline and the same 18px `sm`
// icon box, so the dismiss [x] sits in the column a toolbar's last icon sits in. It used to compose
// ui/Callout, whose accent left edge and --sp-4 vertical padding made it the one strip in the
// column that lined up with nothing. It has no stylesheet of its own on purpose: narrowing, too, is
// ViewBar's — below its floor tier the message scrolls under the fade mask and the actions stay
// pinned, exactly as a toolbar's lead does.
import { createSignal, Show } from 'solid-js'
import {
    updateStatus,
    updateRun,
    updateHeadline,
    applyUpdateAndRelaunch,
    cancelUpdate,
} from './updateCheck'
import { updateReadoutText } from './updateFailure'
import { openExternalUrl } from './appWindow'
import ViewBar from './ui/ViewBar'
import Text from './ui/Text'
import TextButton from './ui/TextButton'
import CloseButton from './ui/CloseButton'

export type UpdateBannerProps = {
    /** Merged onto the root, so a caller can adjust one instance without forking the banner. */
    class?: string
}

export function UpdateBanner(props: UpdateBannerProps) {
    const [dismissed, setDismissed] = createSignal(false)

    // A release copy that cannot replace itself offers the release page instead of an update.
    const manualPage = () =>
        updateStatus()?.release?.manual ? updateStatus()?.release?.page : undefined
    // The run is shared (updateRun.ts): one started from the command, auto-update or the CLI shows
    // here too, even after the banner was dismissed.
    const run = updateRun
    const show = () =>
        !!run() || (!!updateStatus()?.available && !dismissed())

    return (
        <Show when={show()}>
            <ViewBar
                class={props.class}
                identity={
                    <Text as="span" size="ui" tone="muted">
                        <Show
                            when={updateStatus()?.available}
                            fallback="Updating Bismuth"
                        >
                            {updateHeadline(updateStatus())}
                        </Show>
                    </Text>
                }
                readouts={
                    <Show when={run()}>
                        {r => (
                            <Text as="span" size="micro" tone="muted">
                                {updateReadoutText(
                                    r().phase,
                                    r().progress,
                                    r().cancelling,
                                )}
                            </Text>
                        )}
                    </Show>
                }
                actions={
                    <Show
                        when={run()}
                        fallback={
                            <>
                                <Show
                                    when={manualPage()}
                                    fallback={
                                        <TextButton
                                            onClick={() =>
                                                void applyUpdateAndRelaunch()
                                            }
                                            primary
                                        >
                                            update
                                        </TextButton>
                                    }
                                >
                                    {page => (
                                        <TextButton
                                            onClick={() =>
                                                void openExternalUrl(page())
                                            }
                                            primary
                                        >
                                            download
                                        </TextButton>
                                    )}
                                </Show>
                                <CloseButton
                                    label="Dismiss"
                                    onClick={() => setDismissed(true)}
                                />
                            </>
                        }
                    >
                        {r => (
                            <TextButton
                                onClick={() => void cancelUpdate()}
                                disabled={
                                    r().cancelling ||
                                    r().phase === 'installing' ||
                                    r().phase === 'ready'
                                }
                            >
                                {r().cancelling ? 'cancelling…' : 'cancel'}
                            </TextButton>
                        )}
                    </Show>
                }
            />
        </Show>
    )
}
