// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { containKeyEvents } from '../../src/ha-panel/keyContainment'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn()
  document.body.innerHTML = ''
})

/** A panel host with a shadow root holding a CodeMirror-like editor and a canvas. */
function setup() {
  const host = document.createElement('div')
  document.body.append(host)
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = '<div class="cm-editor"><div class="cm-content" tabindex="0"></div></div><canvas tabindex="0"></canvas>'
  const reachedWindow: string[] = []
  const onWindow = (event: KeyboardEvent) => reachedWindow.push(`${event.type}:${event.key}`)
  window.addEventListener('keydown', onWindow)
  window.addEventListener('keyup', onWindow)
  cleanup.push(containKeyEvents(host), () => {
    window.removeEventListener('keydown', onWindow)
    window.removeEventListener('keyup', onWindow)
  })
  const press = (target: Element, key: string, init: KeyboardEventInit = {}, type = 'keydown') =>
    target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, composed: true, ...init }))
  return { root, reachedWindow, press }
}

describe('containKeyEvents', () => {
  it('keeps bare letters from HA quick-bar shortcuts — in the editor and on the canvas', () => {
    const { root, reachedWindow, press } = setup()
    press(root.querySelector('.cm-content')!, 'e')
    press(root.querySelector('canvas')!, 'd')
    press(root.querySelector('canvas')!, 'c', {}, 'keyup')
    expect(reachedWindow).toEqual([])
  })

  it('lets the designer’s own window shortcuts through from the canvas', () => {
    const { root, reachedWindow, press } = setup()
    const canvas = root.querySelector('canvas')!
    press(canvas, 'Delete')
    press(canvas, 'z', { ctrlKey: true })
    press(canvas, 'ArrowLeft')
    press(canvas, 'Escape')
    expect(reachedWindow).toEqual(['keydown:Delete', 'keydown:z', 'keydown:ArrowLeft', 'keydown:Escape'])
  })

  it('contains every key typed into the editor, and stops after dispose', () => {
    const { root, reachedWindow, press } = setup()
    press(root.querySelector('.cm-content')!, 'Backspace')
    expect(reachedWindow).toEqual([])
    for (const fn of cleanup.splice(0, 1)) fn()
    press(root.querySelector('canvas')!, 'e')
    expect(reachedWindow).toEqual(['keydown:e'])
  })
})
