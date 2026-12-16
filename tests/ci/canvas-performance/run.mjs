import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { measureCanvas } from './browser.mjs'
import { seedCanvas, seedText } from './seed.mjs'

/** @typedef {{ fcpMs: number, lcpMs: number, canvasReadyMs: number }} Measurement */
/** @typedef {{ fcp_ms: number, lcp_ms: number, canvas_ready_ms: number }} Metrics */
/** @typedef {{ status: 'passed', samples: Metrics[], median: Metrics } | { status: 'failed', failure_stage: string, samples: [], median: null }} Result */

const root = fileURLToPath(new URL('../../../', import.meta.url))
const exec = promisify(execFile)
const loopback = '127.0.0.1'
const apiPort = 55321
const appPort = 55175
const appUrl = `http://${loopback}:${appPort}`
const quietEnv = { ...process.env, DEBUG: '', NODE_DEBUG: '', PWDEBUG: '' }
const browserFailures = new Set([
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

/**
 * @param {string} command
 * @param {string[]} args
 * @param {Omit<import('node:child_process').ExecFileOptionsWithStringEncoding, 'encoding'>} options
 */
async function run(command, args, options) {
  // Supabase status and process errors may include connection credentials.
  // Capture both streams and let the caller report only its fixed phase.
  return exec(command, args, {
    env: quietEnv,
    timeout: 300_000,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
    encoding: 'utf8'
  })
}

/** @param {string} directory */
async function startSupabase(directory) {
  const project = join(directory, 'supabase')
  const migrations = join(project, 'migrations')
  await mkdir(migrations, { recursive: true })
  const config = `
project_id = "canvas-perf-${randomUUID().slice(0, 8)}"

[api]
port = ${apiPort}

[db]
port = 55322
shadow_port = 55320
major_version = 17

[db.seed]
enabled = false

[auth]
site_url = "${appUrl}"
`
  await writeFile(join(project, 'config.toml'), config)
  await copyFile(
    new URL('./schema.sql', import.meta.url),
    join(migrations, '20261216000000_canvas_perf_fixture.sql')
  )
  const excluded = [
    'imgproxy',
    'mailpit',
    'postgres-meta',
    'studio',
    'edge-runtime',
    'logflare',
    'vector',
    'supavisor'
  ].join(',')
  await run('supabase', ['start', '--exclude', excluded], { cwd: directory })
  const { stdout } = await run('supabase', ['status', '-o', 'json'], {
    cwd: directory,
    timeout: 15_000
  })
  const status = JSON.parse(stdout)
  const api = new URL(status.API_URL)
  const publishableKey = status.PUBLISHABLE_KEY || status.ANON_KEY
  const serviceKey = status.SECRET_KEY || status.SERVICE_ROLE_KEY
  if (
    !['localhost', loopback].includes(api.hostname) ||
    api.protocol !== 'http:' ||
    api.port !== String(apiPort) ||
    typeof publishableKey !== 'string' ||
    !publishableKey ||
    typeof serviceKey !== 'string' ||
    !serviceKey
  ) {
    throw new Error('invalid_local_supabase_config')
  }
  return {
    supabaseUrl: `http://${loopback}:${apiPort}`,
    publishableKey,
    serviceKey
  }
}

/** @param {import('node:child_process').ChildProcess} preview */
async function waitForPreview(preview) {
  const deadline = Date.now() + 30_000
  do {
    if (
      !preview.pid ||
      preview.exitCode !== null ||
      preview.signalCode !== null
    )
      break
    try {
      const response = await fetch(`${appUrl}/home`, {
        signal: AbortSignal.timeout(2_000)
      })
      await response.body?.cancel()
      if (response.ok) return
    } catch {
      // The loopback server may still be starting.
    }
    await delay(250)
  } while (Date.now() < deadline)
  throw new Error('preview_unavailable')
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
  let directory
  let preview
  let phase = 'supabase_setup'
  /** @type {Result} */
  let result = {
    status: 'failed',
    failure_stage: phase,
    samples: [],
    median: null
  }
  try {
    directory = await mkdtemp(join(tmpdir(), 'canvas-perf-'))
    const { supabaseUrl, publishableKey, serviceKey } =
      await startSupabase(directory)
    phase = 'seed'
    const email = `canvas-${randomUUID()}@example.test`
    const password = randomBytes(32).toString('base64url')
    const { canvasId } = await seedCanvas({
      supabaseUrl,
      serviceKey,
      email,
      password
    })

    const buildEnv = {
      ...quietEnv,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SECRET_KEY: '',
      VITE_SUPABASE_URL: supabaseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
      WORKFLOW_ENABLED: 'false',
      ENABLE_GITHUB_AUTH: 'false',
      ENABLE_GOOGLE_AUTH: 'false',
      ENABLE_APPLE_AUTH: 'false',
      LIVEKIT_URL: '',
      LIVEKIT_API_KEY: '',
      LIVEKIT_API_SECRET: '',
      SENTRY_AUTH_TOKEN: '',
      SENTRY_DSN: '',
      VERCEL_ANALYTICS_ID: ''
    }
    phase = 'build'
    await run('vp', ['build'], { cwd: root, env: buildEnv })
    phase = 'preview'
    preview = spawn(
      'vp',
      [
        'preview',
        '--host',
        loopback,
        '--port',
        String(appPort),
        '--strictPort'
      ],
      {
        cwd: root,
        env: { ...buildEnv, SUPABASE_SECRET_KEY: serviceKey },
        stdio: 'ignore',
        detached: true
      }
    )
    preview.on('error', () => {
      // waitForPreview reports startup failures without printing the environment.
    })
    await waitForPreview(preview)

    phase = 'browser'
    const measurements = await measureCanvas({
      appUrl,
      canvasId,
      seedText,
      email,
      password
    })
    result = { status: 'passed', ...summarize(measurements) }
  } catch (error) {
    const failureStage =
      phase === 'browser' &&
      error instanceof Error &&
      browserFailures.has(error.message)
        ? error.message
        : phase
    result = {
      status: 'failed',
      failure_stage: failureStage,
      samples: [],
      median: null
    }
  } finally {
    if (preview?.pid) {
      try {
        process.kill(-preview.pid, 'SIGTERM')
      } catch {
        // The preview may already have exited.
      }
    }
    if (directory) {
      try {
        await run('supabase', ['stop', '--no-backup'], {
          cwd: directory,
          timeout: 45_000
        })
      } catch {
        if (result.status === 'passed') {
          result = {
            status: 'failed',
            failure_stage: 'cleanup',
            samples: [],
            median: null
          }
        }
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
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
