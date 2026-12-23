export interface Category {
    name: string
    color: string
}

export type RecurrenceType = 'daily' | 'weekly' | 'biweekly' | 'monthly'

export interface Recurrence {
    type: RecurrenceType
    daysOfWeek?: number[] // 0–6, Sunday=0
    startDate: string // "YYYY-MM-DD"
    endDate?: string // "YYYY-MM-DD"
    seriesId: string
}

export interface CalendarEvent {
    id: string
    title: string
    date: string // "YYYY-MM-DD"
    startTime?: string // "HH:MM" — undefined = all-day
    endTime?: string
    location?: string
    link?: string
    description?: string
    // Single category (legacy + backward-compatible). When an event belongs to multiple
    // categories, `categories` holds the full ordered list and `category` mirrors the first
    // (so single-category events, Google Calendar colour mapping, etc. keep round-tripping).
    category?: string
    categories?: string[]
    recurrence?: Recurrence
    // ISO timestamp stamped on every local create/edit (EventStore). Used by Google
    // Calendar sync as the last-write-wins tiebreaker against the remote `updated` time.
    localUpdated?: string
    // The row's columns the calendar does not model, carried through every edit and split.
    extra?: Record<string, unknown>
}

export interface EventsFile {
    events: CalendarEvent[]
    categories: Category[]
}

export type ViewType = 'month' | 'week' | '3day' | 'day'

/** The `defaultView` setting: a grid, or `auto` for the grid that fits the calendar's width when
 *  it opens (`gridFit.ts`). */
export type DefaultView = ViewType | 'auto'

export interface CalendarSettings {
    defaultView: DefaultView
    weekStartsOnMonday: boolean
    militaryTime: boolean
}
