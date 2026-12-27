// bench/readme/fixedDay.ts — sets a clock to the morning the pictures are taken on.
//
// The page and core both need it: a card graded in one is scheduled by the other. The page runs `setClock`'s
// code before the app's; core preloads this file, with the day in README_DAY.

/** Code that moves `Date` so that now is that morning, and lets it run on from there. */
export const setClock = (day: string) => `{
  const RealDate = Date, shift = new RealDate('${day}T09:40:00').getTime() - RealDate.now()
  globalThis.Date = class Date extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(RealDate.now() + shift) }
    static now() { return RealDate.now() + shift }
  }
}`

if (process.env.README_DAY) (0, eval)(setClock(process.env.README_DAY))
