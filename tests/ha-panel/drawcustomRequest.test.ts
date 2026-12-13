import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import golden from '../fixtures/ha/send-call.json'
import {
  actionYaml,
  ditherName,
  renderRequestBody,
  type RequestContext,
  sendCallData,
} from '../../src/ha-panel/drawcustomRequest'

const { elements, displaySpec, context, wwwDir } = golden.input
const liveContext = Object.freeze({ ...context }) as RequestContext & { targetId: string }

describe('sendCallData', () => {
  it('produces the call the real stock drawcustom accepts (golden shared with ha/tests/test_send_e2e.py)', () => {
    expect(sendCallData(elements, displaySpec, liveContext, wwwDir)).toEqual(golden.expected)
  })

  it('follows the live controls on every call — nothing is remembered', () => {
    const first = sendCallData(elements, displaySpec, { ...liveContext, render: { dither: 0, colorMode: 'bwr' } }, wwwDir)
    const second = sendCallData(
      elements,
      displaySpec,
      { ...liveContext, render: { dither: 2, colorMode: 'bwr' }, display: { width: 296, height: 128, rotation: 90 } },
      wwwDir,
    )
    expect([first.dither, first.rotate]).toEqual(['none', 270])
    expect([second.dither, second.rotate]).toEqual(['ordered', 0])
  })

  it('refuses a display whose description is missing instead of assuming rotation 0', () => {
    expect(() => sendCallData(elements, undefined, liveContext, wwwDir)).toThrow(/description/)
  })

  it('never mutates the frozen designer context or the elements', () => {
    const frozen = Object.freeze(structuredClone(elements))
    expect(() => sendCallData(frozen, displaySpec, liveContext, wwwDir)).not.toThrow()
    expect(frozen[1]).toEqual(elements[1])
  })
})

describe('renderRequestBody', () => {
  it('derives the same dither and rotate as the send, from one context', () => {
    const body = renderRequestBody(elements, displaySpec, liveContext)
    expect(body).toMatchObject({ device_id: 'DEVICE_ID', dither: 'ordered', rotate: 270, background: 'white' })
    // The preview keeps /local/: the companion expands it with the same rules.
    expect(body.payload).toBe(elements)
  })

  it('previews the Virtual display by geometry and the colour mode the user picked, rotate 0', () => {
    expect(renderRequestBody(elements, undefined, { ...liveContext, targetId: undefined })).toEqual({
      display: { width: 128, height: 296, color_scheme: 1 },
      payload: elements,
      background: 'white',
      dither: 'ordered',
      rotate: 0,
    })
  })

  it('maps every designer colour mode onto the e-paper colour scheme it paints', () => {
    const scheme = (colorMode: 'bw' | 'bwr' | 'bwy' | 'four' | 'six') =>
      renderRequestBody(elements, undefined, {
        ...liveContext,
        targetId: undefined,
        render: { dither: 2, colorMode },
      }).display?.color_scheme
    expect([scheme('bw'), scheme('bwr'), scheme('bwy'), scheme('four'), scheme('six')]).toEqual([0, 1, 2, 3, 4])
  })

  it('refuses a Virtual RGB preview: RGB has no e-paper palette', () => {
    expect(() =>
      renderRequestBody(elements, undefined, { ...liveContext, targetId: undefined, render: { dither: 2, colorMode: 'rgb' } }),
    ).toThrow(/RGB/)
  })

  it('refuses a display whose description is missing instead of assuming rotation 0', () => {
    expect(() => renderRequestBody(elements, undefined, liveContext)).toThrow(/description/)
  })
})

describe('ditherName', () => {
  it('maps the designer numbers to drawcustom names (names only since stock 4.0)', () => {
    // Before names, OpenDisplay's numbers were epaper-dithering's DitherMode
    // values (6.x: NONE = 0, BURKES = 1, ORDERED = 2).
    expect([ditherName(0), ditherName(1), ditherName(2)]).toEqual(['none', 'burkes', 'ordered'])
  })
})

describe('actionYaml', () => {
  it('is a pasteable action that carries exactly the send data', () => {
    const data = sendCallData(elements, displaySpec, liveContext, wwwDir)
    expect(parse(actionYaml(data))).toEqual([{ action: 'opendisplay.drawcustom', data: golden.expected }])
  })
})
