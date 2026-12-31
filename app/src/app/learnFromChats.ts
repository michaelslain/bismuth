// The one question about `daemon.saveSessions`: when it is put, and what an answer saves.

/** `saved` is whether `.settings` holds the switch, undefined until the file was read. */
export function shouldAskToLearn(daemon: boolean, saved: boolean | undefined, answered: boolean): boolean {
    return daemon && saved === false && !answered
}

export type LearnAnswerApi = {
    setSetting: (path: string[], value: unknown) => Promise<unknown>
    setCronEnabled: (name: string, enabled: boolean) => Promise<unknown>
}

/** A yes turns the dream cron on too, which is what reads the chats. The cron goes first: a failure
 *  of either write leaves the switch unsaved, so the question is put again. */
export async function saveLearnAnswer(api: LearnAnswerApi, yes: boolean): Promise<void> {
    if (yes) await api.setCronEnabled('dream', true)
    await api.setSetting(['daemon', 'saveSessions'], yes)
}
