// app/src/chat/ChatModelPicker.tsx
// The ONE model dialog (replaces the provider ▸ / model ▸ / effort ▸ context-menu submenus AND the
// separate `[N providers]` pill): a left column of the saved presets (ChatPresetList — `chat.presets`
// in .settings, each a connector + model + effort) above the connectors (claude code, codex,
// opencode, …), and a right column holding the current connector's version, update, config file and
// terminal (ProviderBar), its models, its effort levels, and
// — for opencode only — the provider manager (OpencodeProviderManager). Picking a preset moves the
// connector ▸ too, and the right column then shows the model and effort it set. Every pick — connector, model, effort —
// applies at once and keeps the dialog open; only `[x]`, Esc or the backdrop close it.
//
// A FormModal: it portals itself over the scrim, owns Esc / backdrop dismiss, the focus trap and
// the `model // <connector>` header. There is no footer — nothing to confirm, a pick applies at once.
// The columns have a fixed height so switching connector never resizes the dialog; the right column
// scrolls on its own and the connector column stays put.
import { createEffect, createSignal, For, Show, untrack, type Component } from 'solid-js'
import styles from './ChatModelPicker.module.css'
import type { ChatControlsView } from './ChatControls'
import type { ChatModelOption } from './chatSession'
import FormModal from '../ui/FormModal'
import ModalBody from '../ui/ModalBody'
import ModalHeader from '../ui/ModalHeader'
import PickRow from '../ui/PickRow'
import SegmentedToggle from '../ui/SegmentedToggle'
import SectionLabel from '../ui/SectionLabel'
import EmptyState from '../ui/EmptyState'
import TextButton from '../ui/TextButton'
import ModelGroupHead from './ModelGroupHead'
import ProviderBar from './ProviderBar'
import { api } from '../api'
import OpencodeProviderManager from './OpencodeProviderManager'
import ChatPresetList from './ChatPresetList'
import { CHAT_PROVIDER_OPTIONS, modelPriceBadge } from './chatProvider'
import { groupModels } from './modelPickerGroups'
import { modelLabelFor } from './chatModelResolution'
import { modelWord } from './modelWord'
import {
    deletePreset,
    savePreset,
    suggestPresetName,
    type ChatPreset,
} from './chatPresets'
import { settings, setSettings } from '../settings'

export type ChatModelPickerProps = {
    session: ChatControlsView
    onClose: () => void
    /** Refetches the connector's models (opencode only); defaults to `api.opencodeRefresh`. */
    onRefresh?: () => Promise<void>
    class?: string
}

const ChatModelPicker: Component<ChatModelPickerProps> = props => {
    // The header subtitle: the connector whose models the right column is showing.
    const connector = () =>
        CHAT_PROVIDER_OPTIONS.find(
            o => o.value === props.session.provider(),
        )?.label.toLowerCase()

    const groups = () =>
        groupModels(props.session.models(), props.session.provider())
    const currentModel = () => props.session.displayModelValue()

    // ── [refresh] (opencode): once on the dialog's first opencode view, and on every press ──
    const [refreshing, setRefreshing] = createSignal(false)
    const refresh = async () => {
        if (refreshing()) return
        setRefreshing(true)
        try {
            await (props.onRefresh ?? api.opencodeRefresh)()
        } catch {
            // a failed refetch leaves the list as it was and the button back at [refresh]
        } finally {
            setRefreshing(false)
        }
    }
    let refreshedOnOpen = false
    createEffect(() => {
        if (props.session.provider() !== 'opencode' || refreshedOnOpen) return
        refreshedOnOpen = true
        untrack(() => void refresh())
    })

    const pickModel = (m: ChatModelOption) => props.session.switchModel(m.value)

    // ── presets (`chat.presets` in .settings) ──
    const providerLabel = (id: string) =>
        CHAT_PROVIDER_OPTIONS.find(o => o.value === id)?.label.toLowerCase() ??
        id
    // A preset on the current connector can use its reported label; another connector's models are
    // not loaded, so its raw id is shown as-is (modelWord only lowercases an id).
    const presetModelWord = (provider: string, model: string) =>
        model
            ? modelWord(
                  provider === props.session.provider()
                      ? modelLabelFor(model, props.session.models())
                      : model,
              )
            : 'default model'
    const describe = (p: ChatPreset) =>
        [providerLabel(p.provider), presetModelWord(p.provider, p.model), p.effort]
            .filter(Boolean)
            .join(' // ')
    // Effort only counts when the model offers a choice — the same rule that shows the effort row.
    const currentEffort = () =>
        props.session.effortOptions().length > 1
            ? props.session.effortValue()
            : ''
    const current = () => ({
        provider: props.session.provider(),
        model: currentModel(),
        effort: currentEffort(),
    })
    const savePresetNamed = (name: string) =>
        setSettings(
            'chat',
            'presets',
            savePreset(settings.chat.presets, { name, ...current() }),
        )

    return (
        <FormModal
            onClose={props.onClose}
            label="model"
            width={640}
            class={props.class}
        >
            <ModalHeader
                title="model"
                subtitle={connector()}
                onClose={props.onClose}
            />
            <ModalBody class={styles.body}>
                <div class={styles.cols}>
                    <div class={styles.connectors}>
                        <ChatPresetList
                            presets={settings.chat.presets}
                            current={current()}
                            suggestedName={suggestPresetName(
                                presetModelWord(
                                    props.session.provider(),
                                    currentModel(),
                                ),
                                currentEffort(),
                            )}
                            {...{ describe }}
                            onApply={props.session.applyPreset}
                            onSave={savePresetNamed}
                            onDelete={i =>
                                setSettings(
                                    'chat',
                                    'presets',
                                    deletePreset(settings.chat.presets, i),
                                )
                            }
                        />
                        <SectionLabel class={styles['connectors-head']}>
                            connectors
                        </SectionLabel>
                        <For each={CHAT_PROVIDER_OPTIONS}>
                            {o => {
                                const current = () =>
                                    o.value === props.session.provider()
                                return (
                                    <PickRow
                                        marked={current()}
                                        label={o.label.toLowerCase()}
                                        onPick={() =>
                                            props.session.switchProvider(o.value)
                                        }
                                    />
                                )
                            }}
                        </For>
                    </div>
                    <div class={styles.detail}>
                        <ProviderBar provider={props.session.provider()} onClose={props.onClose} />
                        <Show when={props.session.provider() === 'opencode'}>
                            <div class={styles['models-head']}>
                                <SectionLabel as="span">models</SectionLabel>
                                <TextButton
                                    disabled={refreshing()}
                                    onClick={() => void refresh()}
                                >
                                    {refreshing() ? 'refreshing' : 'refresh'}
                                </TextButton>
                            </div>
                        </Show>
                        <Show
                            when={props.session.models().length > 0}
                            fallback={
                                <EmptyState compact class={styles.empty}>
                                    no models reported
                                </EmptyState>
                            }
                        >
                            <For each={groups()}>
                                {g => (
                                    <div class={styles.group}>
                                        <Show when={g.name}>
                                            <ModelGroupHead
                                                label={g.name}
                                                detail={g.free ? 'free' : undefined}
                                            />
                                        </Show>
                                        <For each={g.models}>
                                            {m => (
                                                <PickRow
                                                    marked={
                                                        m.value === currentModel()
                                                    }
                                                    label={m.shortLabel}
                                                    detail={
                                                        g.free
                                                            ? undefined
                                                            : modelPriceBadge(
                                                                  m.free,
                                                              )?.toLowerCase()
                                                    }
                                                    onPick={() => pickModel(m)}
                                                />
                                            )}
                                        </For>
                                    </div>
                                )}
                            </For>
                        </Show>
                        <Show when={props.session.effortOptions().length > 1}>
                            <div class={styles.effort}>
                                <SectionLabel as="span">effort</SectionLabel>
                                <SegmentedToggle
                                    options={props.session
                                        .effortOptions()
                                        .map(o => ({
                                            id: o.value,
                                            label: o.label.toLowerCase(),
                                        }))}
                                    value={props.session.effortValue()}
                                    onChange={props.session.switchEffort}
                                />
                            </div>
                        </Show>
                        <Show when={props.session.provider() === 'opencode'}>
                            <OpencodeProviderManager
                                class={styles.manager}
                                onClose={props.onClose}
                            />
                        </Show>
                    </div>
                </div>
            </ModalBody>
        </FormModal>
    )
}

export default ChatModelPicker
