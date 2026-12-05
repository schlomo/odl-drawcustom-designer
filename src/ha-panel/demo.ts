/**
 * The panel's own Load Demo (`MountOptions.demo`): written for Home
 * Assistant — it reads only entities every install has (sun.sun, zone.home,
 * persons) and has no plot. Bundled into the panel module, so there is no
 * fetch that could fail; `ha/tests/test_demo_render.py` renders this same
 * file through the companion at three display geometries.
 */
import type { HostDemo } from '../embed/index.ts'
import payload from './demo/demo.yml?raw'
import demoJson from './demo/demo.json'

export const HA_DEMO: HostDemo = { payload, variables: demoJson.variables }
