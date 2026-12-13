import { describe, expect, it } from 'vitest'
import { devicePageUrl } from '../../src/ha-panel/hostData'

describe('devicePageUrl', () => {
  it('stays on the origin the panel was loaded from, at Home Assistant’s root path', () => {
    expect(devicePageUrl('dev1', 'http://192.168.1.20:8123/odl-designer')).toBe(
      'http://192.168.1.20:8123/config/devices/device/dev1',
    )
    expect(devicePageUrl('dev1', 'https://home.example.test/some/panel/path?x=1#y')).toBe(
      'https://home.example.test/config/devices/device/dev1',
    )
  })

  it('keeps an id with reserved characters one path segment', () => {
    expect(devicePageUrl('a/b c?d#e', 'http://ha.test:8123/')).toBe(
      'http://ha.test:8123/config/devices/device/a%2Fb%20c%3Fd%23e',
    )
  })
})
