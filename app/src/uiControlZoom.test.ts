import { expect, test } from 'bun:test'
import { parseZoomOp } from './uiControlClient'

test('parseZoomOp accepts one of by/to/fit and names what is wrong otherwise', () => {
    expect(parseZoomOp(undefined)).toBeUndefined()
    expect(parseZoomOp({ by: 1.2 })).toEqual({ by: 1.2 })
    expect(parseZoomOp({ to: 1.5 })).toEqual({ to: 1.5 })
    expect(parseZoomOp({ fit: true })).toEqual({ fit: true })
    expect(parseZoomOp({ by: 0 })).toBeTypeOf('string')
    expect(parseZoomOp({ to: -1 })).toBeTypeOf('string')
    expect(parseZoomOp({ to: 'big' })).toBeTypeOf('string')
    expect(parseZoomOp({ fit: false })).toBeTypeOf('string')
    expect(parseZoomOp({ by: 2, to: 2 })).toBeTypeOf('string')
    expect(parseZoomOp({ sideways: 1 })).toBeTypeOf('string')
    expect(parseZoomOp(5)).toBeTypeOf('string')
})
