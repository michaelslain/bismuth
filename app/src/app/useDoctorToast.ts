import { createEffect } from 'solid-js'
import { api } from '../api'
import { settingsHydrated } from '../settings'
import { showDoctorToast } from '../doctorToast'

// Doctor consent toast: ONCE per window, after GET /settings has landed (the first proof the
// backend answers). The latch makes the effect inert after its single firing. Safe repairs already
// ran at core boot; this only asks about the destructive ones, and says nothing when /doctor
// errors (mobile, an old core) or nothing is waiting.
export function useDoctorToast(): void {
    let doctorAsked = false
    createEffect(() => {
        if (!settingsHydrated() || doctorAsked) return
        doctorAsked = true
        void showDoctorToast({
            getDoctor: api.getDoctor,
            fixDoctor: api.fixDoctor,
        })
    })
}
