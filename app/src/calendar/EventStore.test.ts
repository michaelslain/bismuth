import { test, expect } from 'bun:test'
import { EventStore, MemoryBackend } from './EventStore'

async function freshStore() {
    const s = new EventStore(new MemoryBackend())
    await s.load()
    return s
}

test('non-recurring event appears only in its range', async () => {
    const s = await freshStore()
    await s.addEvent({ title: 'A', date: '2026-05-10' })
    expect(s.getEventsForRange('2026-05-01', '2026-05-31').length).toBe(1)
    expect(s.getEventsForRange('2026-06-01', '2026-06-30').length).toBe(0)
})

test('daily recurrence expands across the range', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'Daily',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'x' },
    })
    expect(s.getEventsForRange('2026-05-01', '2026-05-05').length).toBe(5)
})

test('deleteOccurrence removes exactly one day and keeps the rest', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'D',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'x' },
    })
    await s.deleteOccurrence((s as any).data.events[0].id, '2026-05-03')
    const days = s
        .getEventsForRange('2026-05-01', '2026-05-05')
        .map(e => e.date)
        .sort()
    expect(days).toEqual([
        '2026-05-01',
        '2026-05-02',
        '2026-05-04',
        '2026-05-05',
    ])
})

test('editSeries updates every master in the series', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'Old',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'sid' },
    })
    await s.editSeries('sid', { title: 'New' })
    expect(
        s
            .getEventsForRange('2026-05-01', '2026-05-02')
            .every(e => e.title === 'New'),
    ).toBe(true)
})

test('editFollowing preserves recurrence-rule edits (type/daysOfWeek) on the new segment', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'D',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'sid' },
    })
    const masterId = (s as any).data.events[0].id
    // From 2026-05-04 onward, switch the rule from daily to weekly-on-Mondays.
    await s.editFollowing(masterId, '2026-05-04', {
        title: 'D',
        recurrence: {
            type: 'weekly',
            daysOfWeek: [1],
            startDate: '2026-05-04',
            seriesId: 'ignored',
        },
    })
    // Before the split: still daily (5/01–5/03 inclusive = 3 days).
    expect(s.getEventsForRange('2026-05-01', '2026-05-03').length).toBe(3)
    // After the split: only Mondays (5/04, 5/11, 5/18, 5/25), not every day.
    expect(
        s
            .getEventsForRange('2026-05-04', '2026-05-31')
            .map(e => e.date)
            .sort(),
    ).toEqual(['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25'])
})

test('category delete with no reassignTo clears the category (events become uncategorized)', async () => {
    const s = await freshStore()
    await s.addCategory({ name: 'work', color: '#fff' })
    await s.addEvent({ title: 'A', date: '2026-05-10', category: 'work' })
    await s.deleteCategory('work')
    expect(
        s.getEventsForRange('2026-05-01', '2026-05-31')[0].category,
    ).toBeUndefined()
})

test('category delete reassigns events to an explicit stable default target', async () => {
    const s = await freshStore()
    await s.addCategory({ name: 'Uncategorized', color: '#ccc' })
    await s.addCategory({ name: 'work', color: '#fff' })
    await s.addEvent({ title: 'A', date: '2026-05-10', category: 'work' })
    // Deleting 'work' moves its events to the stable default, not an arbitrary neighbor.
    await s.deleteCategory('work', 'Uncategorized')
    expect(s.getEventsForRange('2026-05-01', '2026-05-31')[0].category).toBe(
        'Uncategorized',
    )
})

test('category rename rewrites both the legacy single field and the categories array', async () => {
    const s = await freshStore()
    await s.addCategory({ name: 'work', color: '#fff' })
    await s.addCategory({ name: 'home', color: '#000' })
    await s.addEvent({ title: 'single', date: '2026-05-10', category: 'work' })
    await s.addEvent({
        title: 'multi',
        date: '2026-05-11',
        category: 'work',
        categories: ['work', 'home'],
    })
    await s.updateCategory('work', { name: 'office' })
    const evs = s.getEventsForRange('2026-05-01', '2026-05-31')
    expect(evs.find(e => e.title === 'single')!.category).toBe('office')
    expect(evs.find(e => e.title === 'multi')!.categories).toEqual([
        'office',
        'home',
    ])
})

test('category delete drops the name from a multi-category event and dedupes', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'multi',
        date: '2026-05-10',
        category: 'work',
        categories: ['work', 'home'],
    })
    await s.deleteCategory('work')
    const ev = s.getEventsForRange('2026-05-01', '2026-05-31')[0]
    expect(ev.categories).toEqual(['home'])
})

test('category delete reassigns a multi-category member without duplicating an existing one', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'multi',
        date: '2026-05-10',
        categories: ['work', 'home'],
    })
    // Reassign 'work' → 'home', which the event already has: expect a single 'home'.
    await s.deleteCategory('work', 'home')
    const ev = s.getEventsForRange('2026-05-01', '2026-05-31')[0]
    expect(ev.categories).toEqual(['home'])
})

// editOccurrence had no coverage at all, yet it shares its whole series-splitting body with
// deleteOccurrence (both now call the private splitSeriesAroundOccurrence). These pin the edited
// day, the untouched neighbours, and the two branches the split has: the FIRST occurrence (no head
// segment — the master is dropped rather than left with endDate < startDate) and a mid-series one.
test('editOccurrence changes exactly one day and leaves its neighbours on the series', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'D',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'x' },
    })
    await s.editOccurrence((s as any).data.events[0].id, '2026-05-03', {
        title: 'Special',
    })
    const range = s.getEventsForRange('2026-05-01', '2026-05-05')
    expect(range.map(e => e.date).sort()).toEqual([
        '2026-05-01',
        '2026-05-02',
        '2026-05-03',
        '2026-05-04',
        '2026-05-05',
    ])
    expect(range.find(e => e.date === '2026-05-03')!.title).toBe('Special')
    expect(range.filter(e => e.title === 'D').length).toBe(4)
})

test('editOccurrence on the FIRST occurrence keeps the day count (master dropped, not zombied)', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'D',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'x' },
    })
    await s.editOccurrence((s as any).data.events[0].id, '2026-05-01', {
        title: 'First',
    })
    const range = s.getEventsForRange('2026-05-01', '2026-05-04')
    expect(range.map(e => e.date).sort()).toEqual([
        '2026-05-01',
        '2026-05-02',
        '2026-05-03',
        '2026-05-04',
    ])
    expect(range.find(e => e.date === '2026-05-01')!.title).toBe('First')
})

test('deleteOccurrence on the FIRST occurrence drops just that day', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'D',
        date: '2026-05-01',
        recurrence: { type: 'daily', startDate: '2026-05-01', seriesId: 'x' },
    })
    await s.deleteOccurrence((s as any).data.events[0].id, '2026-05-01')
    expect(
        s
            .getEventsForRange('2026-05-01', '2026-05-04')
            .map(e => e.date)
            .sort(),
    ).toEqual(['2026-05-02', '2026-05-03', '2026-05-04'])
})

// A weekly Wednesday series (2026-11-04, 11, 18, 25), with the 11th dragged back to Tuesday the
// 10th — the calendar's drag sends the new day as `date` beside the new times.
async function wednesdays() {
    const s = await freshStore()
    const m = await s.addEvent({
        title: 'Gym',
        date: '2026-11-04',
        startTime: '10:00',
        endTime: '11:00',
        recurrence: {
            type: 'weekly',
            daysOfWeek: [3],
            startDate: '2026-11-04',
            seriesId: 'gym',
        },
    })
    return { s, id: m.id }
}
const DRAG = { startTime: '10:00', endTime: '11:00', date: '2026-11-10' }
const novDays = (s: EventStore) =>
    s
        .getEventsForRange('2026-11-01', '2026-11-30')
        .map(e => `${e.date}${e.recurrence ? '' : ' single'}`)
        .sort()

test('moving ONE occurrence to another day lands it there and empties its old day', async () => {
    const { s, id } = await wednesdays()
    await s.editOccurrence(id, '2026-11-11', DRAG)
    expect(novDays(s)).toEqual([
        '2026-11-04',
        '2026-11-10 single',
        '2026-11-18',
        '2026-11-25',
    ])
})

test('moving an occurrence and the following ones shifts the rest of the series without a duplicate', async () => {
    const { s, id } = await wednesdays()
    await s.editFollowing(id, '2026-11-11', DRAG)
    expect(novDays(s)).toEqual([
        '2026-11-04',
        '2026-11-10',
        '2026-11-17',
        '2026-11-24',
    ])
})

test('moving a daily series earlier from one occurrence on does not double the day before', async () => {
    const s = await freshStore()
    const m = await s.addEvent({
        title: 'Night',
        date: '2026-11-01',
        recurrence: { type: 'daily', startDate: '2026-11-01', seriesId: 'n' },
    })
    await s.editFollowing(m.id, '2026-11-06', { date: '2026-11-05' })
    const days = s.getEventsForRange('2026-11-01', '2026-11-08').map(e => e.date)
    expect(days.sort()).toEqual([
        '2026-11-01',
        '2026-11-02',
        '2026-11-03',
        '2026-11-04',
        '2026-11-05',
        '2026-11-06',
        '2026-11-07',
        '2026-11-08',
    ])
})

test('moving every occurrence shifts the whole series and keeps it one recurring event', async () => {
    const { s } = await wednesdays()
    await s.editSeries('gym', DRAG, '2026-11-11')
    expect(novDays(s)).toEqual([
        '2026-11-03',
        '2026-11-10',
        '2026-11-17',
        '2026-11-24',
    ])
    expect((s as any).data.events.length).toBe(1)
})

test('moving the FIRST occurrence and the following ones replaces the series instead of leaving an empty one', async () => {
    const { s, id } = await wednesdays()
    await s.editFollowing(id, '2026-11-04', { date: '2026-11-03' })
    expect(novDays(s)).toEqual([
        '2026-11-03',
        '2026-11-10',
        '2026-11-17',
        '2026-11-24',
    ])
    expect((s as any).data.events.length).toBe(1)
})

test('deleteOccurrence keeps a biweekly series on its own fortnight', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'B',
        date: '2026-12-08',
        recurrence: { type: 'biweekly', startDate: '2026-12-08', seriesId: 'b' },
    })
    await s.deleteOccurrence((s as any).data.events[0].id, '2026-12-08')
    expect(
        s.getEventsForRange('2026-12-01', '2027-01-31').map(e => e.date).sort(),
    ).toEqual(['2026-12-22', '2027-01-05', '2027-01-19'])
})

test('deleteOccurrence keeps a monthly series on the 31st, short months included', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'M',
        date: '2026-01-31',
        recurrence: { type: 'monthly', startDate: '2026-01-31', seriesId: 'm' },
    })
    await s.deleteOccurrence((s as any).data.events[0].id, '2026-01-31')
    expect(
        s.getEventsForRange('2026-01-01', '2026-05-31').map(e => e.date).sort(),
    ).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'])
})

test('the days kept apart by a cut stay in the series, so deleting the series takes them too', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'TT',
        date: '2026-09-15',
        recurrence: { type: 'biweekly', startDate: '2026-09-15', daysOfWeek: [2, 4], seriesId: 'tt' },
    })
    await s.deleteOccurrence((s as any).data.events[0].id, '2026-09-15')
    expect(
        s.getEventsForRange('2026-09-14', '2026-10-04').map(e => e.date).sort(),
    ).toEqual(['2026-09-17', '2026-09-29', '2026-10-01'])
    await s.deleteSeries('tt')
    expect(s.getEventsForRange('2026-09-01', '2026-12-31')).toEqual([])
})

test('editing the whole series from a kept-apart day or the tail keeps every segment on its days', async () => {
    for (const from of ['2026-09-17', '2026-09-29']) {
        const s = await freshStore()
        await s.addEvent({
            title: 'TT',
            date: '2026-09-15',
            recurrence: { type: 'biweekly', startDate: '2026-09-15', daysOfWeek: [2, 4], seriesId: 'tt' },
        })
        await s.deleteOccurrence((s as any).data.events[0].id, '2026-09-15')
        const clicked = (s as any).data.events.find(
            (e: any) => e.recurrence.startDate <= from && (e.recurrence.endDate ?? '9999') >= from,
        )
        // What the event form sends: every field, the rule as the clicked segment holds it.
        const { id: _id, ...form } = clicked
        await s.editSeries('tt', { ...form, title: 'X', date: from }, from)
        expect(
            s.getEventsForRange('2026-09-14', '2026-10-18').map(e => `${e.date} ${e.title}`).sort(),
        ).toEqual(['2026-09-17 X', '2026-09-29 X', '2026-10-01 X', '2026-10-13 X', '2026-10-15 X'])
    }
})

test('editing a biweekly series from a mid-fortnight day on keeps the same fortnight', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'TT',
        date: '2026-09-15',
        recurrence: { type: 'biweekly', startDate: '2026-09-15', daysOfWeek: [2, 4], seriesId: 'tt' },
    })
    // From Thursday Sep 17, the second day of the series' first fortnight.
    await s.editFollowing((s as any).data.events[0].id, '2026-09-17', { title: 'X' })
    expect(
        s.getEventsForRange('2026-09-14', '2026-10-18').map(e => `${e.date} ${e.title}`).sort(),
    ).toEqual(['2026-09-15 TT', '2026-09-17 X', '2026-09-29 X', '2026-10-01 X', '2026-10-13 X', '2026-10-15 X'])
    // The kept-apart day belongs to the new segment, so editing it as a series reaches the rest.
    const thu = (s as any).data.events.find((e: any) => e.date === '2026-09-17')
    await s.editSeries(thu.recurrence.seriesId, { title: 'Y' })
    expect(s.getEventsForRange('2026-09-16', '2026-10-18').every(e => e.title === 'Y')).toBe(true)
})

test('moving a mid-fortnight day of a biweekly series and the following ones keeps the fortnight', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'TT',
        date: '2026-09-15',
        recurrence: { type: 'biweekly', startDate: '2026-09-15', daysOfWeek: [2, 4], seriesId: 'tt' },
    })
    // Thursday Oct 1 dragged to Friday Oct 2: from there on the series is Wednesdays and Fridays.
    await s.editFollowing((s as any).data.events[0].id, '2026-10-01', { date: '2026-10-02' })
    expect(s.getEventsForRange('2026-09-14', '2026-10-25').map(e => e.date).sort()).toEqual([
        '2026-09-15',
        '2026-09-17',
        '2026-09-29',
        '2026-10-02',
        '2026-10-14',
        '2026-10-16',
    ])
})

const tueThu = async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'TT',
        date: '2026-09-15',
        recurrence: { type: 'biweekly', startDate: '2026-09-15', daysOfWeek: [2, 4], seriesId: 'tt' },
    })
    await s.editFollowing((s as any).data.events[0].id, '2026-09-17', { title: 'X' })
    const thu = (s as any).data.events.find((e: any) => e.date === '2026-09-17')
    return { s, thu }
}
const fall = (s: EventStore) =>
    s.getEventsForRange('2026-09-14', '2026-10-18').map(e => `${e.date} ${e.title}`).sort()

test('deleting this and following from a kept-apart day takes the rest of the series', async () => {
    const { s, thu } = await tueThu()
    await s.deleteFollowing(thu.id, '2026-09-17')
    expect(fall(s)).toEqual(['2026-09-15 TT'])
})

test('editing this and following again from a kept-apart day reaches the rest of the series', async () => {
    const { s, thu } = await tueThu()
    await s.editFollowing(thu.id, '2026-09-17', { title: 'Y' })
    expect(fall(s)).toEqual(['2026-09-15 TT', '2026-09-17 Y', '2026-09-29 Y', '2026-10-01 Y', '2026-10-13 Y', '2026-10-15 Y'])
})

test('editing this and following does not bring back a day deleted or edited apart', async () => {
    const s = await freshStore()
    await s.addEvent({
        title: 'W',
        date: '2026-09-01',
        recurrence: { type: 'weekly', startDate: '2026-09-01', seriesId: 'w' },
    })
    const id = (s as any).data.events[0].id
    await s.deleteOccurrence(id, '2026-09-15')
    const tail = (s as any).data.events.find((e: any) => e.recurrence?.startDate === '2026-09-22')
    await s.editOccurrence(tail.id, '2026-09-22', { title: 'ONE' })
    await s.editFollowing(id, '2026-09-08', { title: 'N' })
    expect(
        s.getEventsForRange('2026-09-01', '2026-10-06').map(e => `${e.date} ${e.title}`).sort(),
    ).toEqual(['2026-09-01 W', '2026-09-08 N', '2026-09-22 ONE', '2026-09-29 N', '2026-10-06 N'])
})
