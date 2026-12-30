import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withCanvasFixture } from '../canvas-shared/fixture.mjs'
import { seedText } from '../canvas-shared/seed.mjs'
import { measureCanvas } from './browser.mjs'

/** @typedef {{ fcpMs: number, lcpMs: number, canvasReadyMs: number }} Measurement */
/** @typedef {{ fcp_ms: number, lcp_ms: number, canvas_ready_ms: number }} Metrics */
/** @typedef {{ status: 'passed', samples: Metrics[], median: Metrics } | { status: 'failed', failure_stage: string, samples: [], median: null }} Result */

const failureStages = new Set([
  'supabase_setup',
  'seed',
  'build',
  'preview',
  'cleanup',
  'sign_in',
  'canvas_ready',
  'metrics',
  'editor_interaction',
  'browser'
])
const labels = {
  fcp_ms: 'FCP',
  lcp_ms: 'LCP',
  canvas_ready_ms: 'Canvas ready'
}

/** @param {Measurement[]} measurements */
function summarize(measurements) {
  if (measurements.length !== 3) throw new Error('metrics')
  const samples = measurements.map(({ fcpMs, lcpMs, canvasReadyMs }) => {
    const values = {
      fcp_ms: fcpMs,
      lcp_ms: lcpMs,
      canvas_ready_ms: canvasReadyMs
    }
    if (
      Object.values(values).some(
        (value) => !Number.isFinite(value) || value < 0
      )
    ) {
      throw new Error('metrics')
    }
    return values
  })
  /** @param {keyof Metrics} key */
  function medianFor(key) {
    return Math.round(
      samples.map((sample) => sample[key]).sort((a, b) => a - b)[1]
    )
  }
  const median = {
    fcp_ms: medianFor('fcp_ms'),
    lcp_ms: medianFor('lcp_ms'),
    canvas_ready_ms: medianFor('canvas_ready_ms')
  }
  return { samples, median }
}

/** @param {Result} result */
async function report(result) {
  const { median } = result
  const failureStage = result.status === 'failed' ? result.failure_stage : null
  const rows = Object.entries(labels).map(
    ([key, label]) =>
      `| ${label} | ${median ? `${median[/** @type {keyof Metrics} */ (key)]} ms` : '—'} |`
  )
  const summary = [
    '## Canvas performance',
    '',
    failureStage
      ? `Check failed during \`${failureStage}\`.`
      : 'Three authenticated Chromium loads passed.',
    '',
    '| Metric | Median |',
    '| --- | ---: |',
    ...rows,
    ''
  ].join('\n')
  process.stdout.write(`${summary}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary)
  }
  if (process.env.RUNNER_TEMP) {
    await writeFile(
      join(process.env.RUNNER_TEMP, 'canvas-performance.json'),
      `${JSON.stringify(result, null, 2)}\n`
    )
  }
  if (process.env.GITHUB_OUTPUT) {
    const outputs = median
      ? Object.entries(median)
          .map(([key, value]) => `${key}=${value}\n`)
          .join('')
      : `failure_stage=${failureStage}\n`
    await appendFile(process.env.GITHUB_OUTPUT, outputs)
  }
}

async function main() {
  /** @type {Result} */
  let result
  try {
    const summary = await withCanvasFixture(
      { realtime: false },
      async ({ appUrl, canvasId, owner }) => {
        const measurements = await measureCanvas({
          appUrl,
          canvasId,
          seedText,
          email: owner.email,
          password: owner.password
        })
        return summarize(measurements)
      }
    )
    result = { status: 'passed', ...summary }
  } catch (error) {
    const failureStage =
      error instanceof Error && failureStages.has(error.message)
        ? error.message
        : 'browser'
    result = {
      status: 'failed',
      failure_stage: failureStage,
      samples: [],
      median: null
    }
  }
  await report(result)
  if (result.status === 'failed') process.exitCode = 1
}

try {
  await main()
} catch {
  console.error('Canvas performance could not finish reporting.')
  process.exitCode = 1
}
