import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, firefox } from 'playwright'
import { withCanvasFixture } from '../canvas-shared/fixture.mjs'
import { collaborate } from './browser.ts'

/** @type {{status: 'passed' | 'failed', passed: string[], failure_stage: string | null, visible_before_reload: import('./browser.ts').Gap}} */
const result = {
  status: 'failed',
  passed: [],
  failure_stage: null,
  visible_before_reload: { drawing: null, chat: null }
}

/**
 * @template T
 * @param {string} name
 * @param {() => Promise<T>} check
 */
async function step(name, check) {
  result.failure_stage = name
  const value = await check()
  result.passed.push(name)
  result.failure_stage = null
  return value
}

try {
  await withCanvasFixture({ realtime: true }, async (fixture) => {
    const owner = await step('chromium', () => chromium.launch())
    let editor
    try {
      editor = await step('firefox', () => firefox.launch())
      await collaborate(
        fixture,
        owner,
        editor,
        step,
        result.visible_before_reload
      )
    } finally {
      await Promise.all([owner.close(), editor?.close()])
    }
  })
  result.status = 'passed'
} catch (error) {
  // Raw Playwright and Supabase errors may contain credentials.
  const stages = ['supabase_setup', 'seed', 'build', 'preview', 'cleanup']
  result.failure_stage ??=
    error instanceof Error && stages.includes(error.message)
      ? error.message
      : 'browser'
  process.exitCode = 1
}

/** @param {boolean | null} visible */
function describeGap(visible) {
  if (visible === null) return 'unverified'
  return visible ? 'visible' : 'missed'
}

const gap = result.visible_before_reload
const summary = [
  '## Canvas realtime verification',
  '',
  result.failure_stage
    ? `Failed during \`${result.failure_stage}\`.`
    : 'Passed in Chromium and Firefox.',
  '',
  `Passed checks: ${result.passed.join(', ') || 'none'}.`,
  '',
  'Changes made while Firefox was disconnected, before reload (diagnostic only)',
  '',
  `- Drawing: ${describeGap(gap.drawing)}`,
  `- Member chat: ${describeGap(gap.chat)}`,
  ''
].join('\n')
console.log(summary)
try {
  if (process.env.RUNNER_TEMP) {
    await writeFile(
      join(process.env.RUNNER_TEMP, 'canvas-realtime.json'),
      `${JSON.stringify(result, null, 2)}\n`
    )
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary)
  }
} catch {
  console.error('Canvas realtime verification could not finish reporting.')
  process.exitCode = 1
}
