import { createContext, createSignal, useContext } from 'solid-js'
import { CalendarEvent, Category, ViewType, CalendarSettings } from './types'
import { settings as appSettings, setSettings } from '../settings'
import { fitGrid, type ChipNeeds } from './gridFit'
import type { Row } from '../../../core/src/bases/types'

export type Box<T> = { value: T }

function createBox<T>(initial: T): Box<T> {
    const [get, set] = createSignal<T>(initial)
    return {
        get value() {
            return get()
        },
        set value(v: T) {
            set(() => v)
        },
    }
}

// Calendar settings now live in the unified store under `settings.calendar`.
// This box is a thin adapter preserving the historic `settings.value.X` shape
// for the 8 calendar consumers: reads proxy the unified store, writes funnel
// each field back through `setSettings`. The unified store owns persistence
// (settings.yaml), so the old `three-brains.calendar.settings` localStorage box
// is gone.
export const settings = {
    get value(): CalendarSettings {
        return {
            defaultView: appSettings.calendar.defaultView,
            weekStartsOnMonday: appSettings.calendar.weekStartsOnMonday,
            militaryTime: appSettings.calendar.militaryTime,
        }
    },
    set value(v: CalendarSettings) {
        setSettings('calendar', {
            defaultView: v.defaultView,
            weekStartsOnMonday: v.weekStartsOnMonday,
            militaryTime: v.militaryTime,
        })
    },
}
/** One calendar's navigation: which period it shows and which date anchors it. Every calendar
 *  owns its own, so a period picked on one calendar never shows up on another.
 *
 *  `view` reads the saved `defaultView` until this calendar picks one, then keeps its own pick.
 *  Settings hydrate asynchronously, so a calendar opened before the hydration lands still ends
 *  up on the saved default rather than the DEFAULTS seed.
 *
 *  A `defaultView` of `auto` reads the grid `opened` last fitted to the calendar's width. The
 *  calendar calls `opened` once each time it mounts, never on a resize, so an open calendar keeps
 *  its grid while its pane is resized. */
export type CalendarNav = {
    view: { value: ViewType }
    date: { value: Date }
    /** The calendar just opened with `columnsWidth` px for its day columns, holding chips with
     *  these `needs` (events or tasks). */
    opened: (columnsWidth: number, needs: ChipNeeds) => void
}

/** The grid `auto` shows before the calendar has measured its width. */
const AUTO_UNMEASURED: ViewType = 'week'

export function createCalendarNav(): CalendarNav {
    const [picked, setPicked] = createSignal<ViewType | undefined>()
    const [fitted, setFitted] = createSignal<ViewType | undefined>()
    return {
        view: {
            get value() {
                const saved = settings.value.defaultView
                return picked() ?? (saved === 'auto' ? fitted() ?? AUTO_UNMEASURED : saved)
            },
            set value(v: ViewType) {
                setPicked(() => v)
            },
        },
        date: createBox<Date>(new Date()),
        opened: (columnsWidth, needs) => setFitted(() => fitGrid(columnsWidth, needs)),
    }
}

// Keyed by the base's path. Module scope so a calendar keeps its period and date across a tab
// switch or a pane remount, but not across an app reload, matching the flashcards session store.
const navs = new Map<string, CalendarNav>()

/** The nav for the calendar base at `path`, created on first use. */
export function calendarNavFor(path: string): CalendarNav {
    let nav = navs.get(path)
    if (!nav) {
        nav = createCalendarNav()
        navs.set(path, nav)
    }
    return nav
}

/** The nav a calendar reads when no base supplies one: stories and fixtures render a calendar on
 *  its own and seed it through `currentView` / `currentDate`. */
export const fallbackNav = createCalendarNav()
export const currentView = fallbackNav.view
export const currentDate = fallbackNav.date

/** BaseView provides the nav of the base on screen. Everything below it reads it from here. */
export const CalendarNavContext = createContext<CalendarNav>(fallbackNav)

export function useCalendarNav(): CalendarNav {
    return useContext(CalendarNavContext)
}
export type EventModalRequest = {
    date?: string
    event?: CalendarEvent
    masterId?: string
    occurrenceDate?: string
    startTime?: string
    endTime?: string
}

export type DragState =
    | {
          type: 'create'
          date: string
          startMinutes: number
          currentMinutes: number
      }
    | {
          type: 'move'
          event: CalendarEvent
          masterId?: string
          date: string
          startMinutes: number
          currentMinutes: number
          offsetMinutes: number
      }

export type RecurrenceAction = {
    type: 'edit' | 'delete'
    masterId: string
    occurrenceDate: string
    updates?: Partial<CalendarEvent>
}

/** What one calendar pane holds: its rows, its open dialogs, its drag and its pending focus. Every
 *  pane owns its own, two panes on one base included, so a dialog opens only where it was asked for
 *  and saves to that pane's base. */
export type CalendarState = {
    events: Box<CalendarEvent[]>
    categories: Box<Category[]>
    showEventModal: Box<EventModalRequest | null>
    recurrenceAction: Box<RecurrenceAction | null>
    showCategoryPanel: Box<boolean>
    showCalendarSettings: Box<boolean>
    dragState: Box<DragState | null>
    /** The `taskKey` of the task chip that should take focus when it next mounts. A keyboard
     *  reschedule or toggle rewrites the row, and the refetch renders the chip as a NEW element,
     *  often in another cell, so focus would otherwise fall back to <body>. Cleared by the chip that
     *  consumes it, or after 3s if no chip ever mounts (the write failed and nothing re-rendered). */
    focusTaskKey: Box<string | null>
    /** Whether the chip that consumes `focusTaskKey` scrolls itself into view. Only a reschedule
     *  does: the person moved the chip and the view follows it. Marking a task never scrolls: an
     *  overdue task shown on today goes back to its own day once it is done, and following it there
     *  jumps the grid weeks up from where the person was working. */
    focusTaskScrolls: Box<boolean>
    /** The task whose chip takes the keyboard focus now, cleared by the chip that takes it. Set when
     *  a cancelled task has left the grid and its neighbour's chip is already drawn. */
    focusTask: Box<Row | null>
}

export function createCalendarState(): CalendarState {
    return {
        events: createBox<CalendarEvent[]>([]),
        categories: createBox<Category[]>([]),
        showEventModal: createBox<EventModalRequest | null>(null),
        recurrenceAction: createBox<RecurrenceAction | null>(null),
        showCategoryPanel: createBox(false),
        showCalendarSettings: createBox(false),
        dragState: createBox<DragState | null>(null),
        focusTaskKey: createBox<string | null>(null),
        focusTaskScrolls: createBox(false),
        focusTask: createBox<Row | null>(null),
    }
}

/** The state a calendar reads when no pane supplies one: stories and fixtures render a calendar on
 *  its own and seed it through the boxes below. */
export const fallbackCalendarState = createCalendarState()
export const {
    events,
    categories,
    showEventModal,
    recurrenceAction,
    showCategoryPanel,
    showCalendarSettings,
} = fallbackCalendarState

/** BaseView provides the state of its own pane. Everything below it reads it from here. */
export const CalendarStateContext = createContext<CalendarState>(fallbackCalendarState)

export function useCalendarState(): CalendarState {
    return useContext(CalendarStateContext)
}

/** How long a write has to bring its chip back before the focus it asked for is dropped. */
export const FOCUS_WAIT_MS = 3000

export function requestTaskFocus(
    state: CalendarState,
    key: string,
    opts: { scroll?: boolean } = {},
): void {
    state.focusTaskKey.value = key
    state.focusTaskScrolls.value = opts.scroll ?? false
    setTimeout(() => {
        if (state.focusTaskKey.value === key) state.focusTaskKey.value = null
    }, FOCUS_WAIT_MS)
}
