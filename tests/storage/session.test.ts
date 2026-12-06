import { describe, expect, it } from 'vitest'
import type { DrawElement } from '../../src/core'
import {
  parseSessionSnapshot,
  readSessionFromDb,
  SESSION_ROW_ID,
  writeSessionToDb,
} from '../../src/storage'

describe('session storage adapter', () => {
  it('round-trips undo/redo stacks with the session row', async () => {
    const elements: DrawElement[] = [{ type: 'text', value: 'Hello', x: 10, y: 20 }]
    const canvas = {
      width: 400,
      height: 300,
      rotation: 0 as const,
      colorMode: 'bwr' as const,
      previewDitherMode: 0 as const,
    }

    await writeSessionToDb({
      name: 'History session',
      canvas,
      elements: [{ type: 'text', value: 'After', x: 0, y: 0 }],
      editHistory: {
        undoStack: [
          {
            elements,
            canvas,
            selectedIndices: [0],
          },
        ],
        redoStack: [],
      },
    })

    const stored = await readSessionFromDb()
    expect(stored?.editHistory?.undoStack).toHaveLength(1)
    expect(stored?.editHistory?.undoStack[0]?.elements).toEqual(elements)
    expect(stored?.editHistory?.redoStack).toEqual([])
  })

  it('round-trips the last session through IndexedDB', async () => {
    const elements: DrawElement[] = [
      { type: 'text', value: 'Hello', x: 10, y: 20 },
    ]

    await writeSessionToDb({
      name: 'Kitchen tag',
      canvas: {
        width: 400,
        height: 300,
        rotation: 90,
        colorMode: 'bwy',
        previewDitherMode: 2,
      },
      service: { background: 'white', rotate: 0 },
      elements,
    })

    const stored = await readSessionFromDb()
    expect(stored?.id).toBe(SESSION_ROW_ID)
    expect(stored?.name).toBe('Kitchen tag')
    expect(stored?.canvas).toEqual({
      width: 400,
      height: 300,
      rotation: 90,
      colorMode: 'bwy',
      previewDitherMode: 2,
    })
    expect(stored?.service).toEqual({ background: 'white', rotate: 0 })
    expect(stored?.elements).toEqual(elements)
    expect(stored?.updatedAt).toBeTypeOf('number')
  })

  it('returns null when no session is stored', async () => {
    expect(await readSessionFromDb()).toBeNull()
  })

  it('parseSessionSnapshot rejects invalid payloads', () => {
    expect(parseSessionSnapshot(null)).toBeNull()
    expect(parseSessionSnapshot({ name: '', canvas: {}, elements: [] })).toBeNull()
    expect(
      parseSessionSnapshot({
        name: 'Ok',
        canvas: { width: 100, height: 100, rotation: 0, colorMode: 'bwr' },
        elements: [{ not: 'an element' }],
      }),
    ).toBeNull()
  })

  it('keeps a kept display choice and drops a malformed one without losing the design', () => {
    const base = {
      name: 'Ok',
      canvas: { width: 100, height: 100, rotation: 0, colorMode: 'bwr' },
      elements: [],
    }
    expect(
      parseSessionSnapshot({ ...base, displayChoice: { targetId: 'display.office', locked: true } })
        ?.displayChoice,
    ).toEqual({ targetId: 'display.office', locked: true })
    expect(
      parseSessionSnapshot({ ...base, displayChoice: { targetId: null, locked: false } })?.displayChoice,
    ).toEqual({ targetId: null, locked: false })
    expect(
      parseSessionSnapshot({ ...base, displayChoice: { targetId: 'display.office', locked: true, rotation: 180 } })
        ?.displayChoice,
    ).toEqual({ targetId: 'display.office', locked: true, rotation: 180 })
    expect(
      parseSessionSnapshot({ ...base, displayChoice: { targetId: 'display.office', locked: true, rotation: 45 } })
        ?.displayChoice,
    ).toEqual({ targetId: 'display.office', locked: true })
    for (const malformed of [{ targetId: 7, locked: true }, { targetId: 'x' }, { targetId: '', locked: true }, 'x']) {
      const parsed = parseSessionSnapshot({ ...base, displayChoice: malformed })
      expect(parsed?.name).toBe('Ok')
      expect(parsed).not.toHaveProperty('displayChoice')
    }
  })

  it('overwrites the single session row on subsequent writes', async () => {
    await writeSessionToDb({
      name: 'First',
      canvas: {
        width: 384,
        height: 184,
        rotation: 0,
        colorMode: 'bwr',
        previewDitherMode: 0,
      },
      elements: [],
    })
    await writeSessionToDb({
      name: 'Second',
      canvas: {
        width: 800,
        height: 480,
        rotation: 180,
        colorMode: 'bwy',
        previewDitherMode: 0,
      },
      elements: [{ type: 'circle', x: 0, y: 0, radius: 10 }],
    })

    const stored = await readSessionFromDb()
    expect(stored?.name).toBe('Second')
    expect(stored?.canvas.width).toBe(800)
    expect(stored?.elements).toHaveLength(1)
  })
})
