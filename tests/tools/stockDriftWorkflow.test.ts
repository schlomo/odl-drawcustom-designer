import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

// stock-drift.yml runs upstream's newest stock release: code nobody here has
// read and no recorded hash vouches for. Whatever that job could hand on to
// another workflow (a cache the release workflow restores, a token) is the
// way out of it, so the job must have none (ADR-019, AGENTS.md CI notes).

interface Step {
  uses?: string
  with?: Record<string, unknown>
  run?: string
}

const workflow = parse(readFileSync('.github/workflows/stock-drift.yml', 'utf8')) as {
  permissions: unknown
  jobs: Record<string, { permissions: unknown; steps: Step[] }>
}
const jobs = Object.values(workflow.jobs)
const steps = jobs.flatMap((job) => job.steps)
const using = (action: string) => steps.filter((step) => step.uses?.startsWith(`${action}@`))

describe('stock-drift.yml runs unpinned upstream code', () => {
  it('runs it', () => {
    expect(steps.map((step) => step.run)).toContain('npm run test:ha:latest')
  })

  it('writes no cache and uploads nothing', () => {
    expect(using('actions/cache')).toEqual([])
    expect(using('actions/cache/save')).toEqual([])
    expect(using('actions/upload-artifact')).toEqual([])
    for (const node of using('actions/setup-node')) expect(node.with).not.toHaveProperty('cache')
    const uv = using('astral-sh/setup-uv')
    expect(uv).toHaveLength(1)
    expect(uv[0].with?.['enable-cache']).toBe(false)
  })

  it('keeps no credentials in the checkout and holds a read-only token', () => {
    const checkouts = using('actions/checkout')
    expect(checkouts).toHaveLength(1)
    expect(checkouts[0].with?.['persist-credentials']).toBe(false)
    expect(workflow.permissions).toEqual({ contents: 'read' })
    for (const job of jobs) expect(job.permissions).toEqual({ contents: 'read' })
  })
})
