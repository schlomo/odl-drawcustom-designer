import { expect, test, type Page } from '@playwright/test'

/**
 * A host that unmounts the designer on navigation (the Home Assistant panel:
 * a sidebar click) must not lose YAML the user typed just before it. The
 * click lands outside the mount, so focus leaves the editor first — real
 * CodeMirror focus handling that jsdom does not model — and `destroy()`
 * follows in the same task or the next one.
 */

const embedUrl = () => `http://localhost:${process.env.PW_EMBED_PORT}/`

const PAYLOAD = ['- type: text', '  value: First', '  x: 10', '  y: 10', ''].join('\n')

async function mountKept(page: Page, key: string): Promise<void> {
  await page.evaluate(
    async ({ key, payload }) => {
      const { mount } = await import('./odl-drawcustom-designer.js')
      const slot = document.createElement('div')
      slot.id = 'kept'
      slot.style.height = '600px'
      document.body.prepend(slot)
      const w = window as unknown as { keptHandle: unknown }
      w.keptHandle = mount(slot, { payload, persistence: { key } })
    },
    { key, payload: PAYLOAD },
  )
  await expect(page.locator('#kept [data-testid="element-list-row"]')).toHaveCount(1)
}

async function addLeaveLink(page: Page, when: 'same-task' | 'next-task'): Promise<void> {
  await page.evaluate((when) => {
    const link = document.createElement('a')
    link.id = 'leave'
    link.href = '#elsewhere'
    link.textContent = 'Leave'
    link.style.cssText = 'position:fixed;top:0;right:0;z-index:99999;padding:8px;background:#fff'
    link.addEventListener('click', (event) => {
      event.preventDefault()
      const w = window as unknown as { keptHandle: { destroy(): void } | null }
      const leave = () => {
        w.keptHandle?.destroy()
        w.keptHandle = null
        document.getElementById('kept')?.remove()
      }
      if (when === 'same-task') leave()
      else setTimeout(leave, 0)
    })
    document.body.append(link)
  }, when)
}


/**
 * Put the caret at the end of the `value:` line. Clicking a line selects its
 * element, and that selection's own sync can still move the caret right after
 * the click; wait for it to settle so the keystrokes land where intended —
 * the scenario under test starts at the typing, which then has no pause.
 */
async function caretAtValueEnd(page: Page): Promise<void> {
  // One input event, not one per key: a parse committed between keystrokes
  // can move the caret (a separate, pre-existing race), which would make the
  // keystrokes, not the leave, decide the outcome.
  const line = page.locator('#kept .cm-line', { hasText: 'value: First' })
  await line.click()
  await expect(page.locator('#kept [data-testid="element-list-row"]')).toHaveAttribute('aria-pressed', 'true')
  await page.waitForTimeout(150)
  await line.click()
  await page.keyboard.press('End')
}

for (const when of ['same-task', 'next-task'] as const) {
  test(`YAML typed right before a click outside that destroys the mount (${when}) is kept`, async ({ page }) => {
    await page.goto(embedUrl())
    const key = `e2e-destroy-${when}-${Date.now()}`
    await mountKept(page, key)
    await addLeaveLink(page, when)

    await caretAtValueEnd(page)
    // One input, no per-key events: nothing for autocomplete to act on.
    await page.keyboard.insertText('Typed')
    // No pause: well inside the editor's parse delay.
    await page.locator('#leave').click()
    await expect(page.locator('#kept')).toHaveCount(0)

    await mountKept(page, key)
    const payload = await page.evaluate(
      () => (window as unknown as { keptHandle: { getPayload(): string } }).keptHandle.getPayload(),
    )
    expect(payload).toContain('FirstTyped')
  })
}

test('YAML typed right before focus moves outside and the mount is destroyed in that task is kept', async ({ page }) => {
  // The deterministic form of the race above: the editor's blur and the
  // destroy() run in one task, so no later render can save the parse.
  await page.goto(embedUrl())
  const key = `e2e-destroy-focus-${Date.now()}`
  await mountKept(page, key)
  await addLeaveLink(page, 'same-task')

  await caretAtValueEnd(page)
  await page.keyboard.insertText('Typed')
  await page.evaluate(() => {
    document.getElementById('leave')!.focus()
    const w = window as unknown as { keptHandle: { destroy(): void } | null }
    w.keptHandle?.destroy()
    w.keptHandle = null
    document.getElementById('kept')?.remove()
  })

  await mountKept(page, key)
  const payload = await page.evaluate(
    () => (window as unknown as { keptHandle: { getPayload(): string } }).keptHandle.getPayload(),
  )
  expect(payload).toContain('FirstTyped')
})

test('YAML typed right before a click outside, staying on the page, is neither lost nor reverted', async ({ page }) => {
  await page.goto(embedUrl())
  await mountKept(page, `e2e-stay-${Date.now()}`)
  await page.evaluate(() => {
    const spot = document.createElement('button')
    spot.id = 'elsewhere'
    spot.textContent = 'Elsewhere'
    spot.style.cssText = 'position:fixed;top:0;right:0;z-index:99999;padding:8px'
    document.body.append(spot)
  })

  await caretAtValueEnd(page)
  await page.keyboard.insertText('Typed')
  await page.locator('#elsewhere').click()

  await expect(page.locator('#kept .cm-line', { hasText: 'value: FirstTyped' })).toHaveCount(1)
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { keptHandle: { getPayload(): string } }).keptHandle.getPayload()))
    .toContain('FirstTyped')
  await page.waitForTimeout(400)
  await expect(page.locator('#kept .cm-line', { hasText: 'value: FirstTyped' })).toHaveCount(1)
})
