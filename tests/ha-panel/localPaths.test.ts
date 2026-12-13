import { describe, expect, it } from 'vitest'
import table from '../fixtures/ha/local-references.json'
import { expandLocalReference, expandPayloadImages } from '../../src/ha-panel/localPaths'

// Same table as ha/tests/test_local_paths.py: the panel (what is sent) and
// the companion (what is previewed) must expand /local/ identically.
describe('expandLocalReference', () => {
  it.each(table.cases)('$reference', ({ reference, expected }) => {
    expect(expandLocalReference(reference, table.www_dir)).toBe(expected)
  })
})

describe('expandPayloadImages', () => {
  it('expands dlimg urls only, leaving text that looks like a path alone', () => {
    expect(
      expandPayloadImages(
        [{ type: 'dlimg', url: '/local/a.png' }, { type: 'text', value: '/local/a.png' }, 'raw'],
        '/w/',
      ),
    ).toEqual([{ type: 'dlimg', url: '/w/a.png' }, { type: 'text', value: '/local/a.png' }, 'raw'])
  })
})
