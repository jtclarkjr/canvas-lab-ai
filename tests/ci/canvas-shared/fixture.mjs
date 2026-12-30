import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { seedCanvas } from './seed.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const exec = promisify(execFile)
const loopback = '127.0.0.1'
const apiPort = 55321
const appPort = 55175
const appUrl = `http://${loopback}:${appPort}`
const quietEnv = { ...process.env, DEBUG: '', NODE_DEBUG: '', PWDEBUG: '' }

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

/**
 * @param {string} directory
 * @param {boolean} realtime
 */
async function startSupabase(directory, realtime) {
  const project = join(directory, 'supabase')
  const migrations = join(project, 'migrations')
  await mkdir(migrations, { recursive: true })
  const config = `
project_id = "canvas-ci-${randomUUID().slice(0, 8)}"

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
    new URL('../canvas-performance/schema.sql', import.meta.url),
    join(migrations, '20261216000000_canvas_perf_fixture.sql')
  )
  if (realtime) {
    await copyFile(
      new URL('../canvas-realtime/schema.sql', import.meta.url),
      join(migrations, '20261216000001_canvas_realtime_fixture.sql')
    )
  }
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

/**
 * @template T
 * @param {{ realtime: boolean }} options
 * @param {(fixture: { appUrl: string } & Awaited<ReturnType<typeof seedCanvas>>) => Promise<T>} callback
 */
export async function withCanvasFixture({ realtime }, callback) {
  let directory
  let preview
  let result
  let cleanupFailed = false
  let phase = 'supabase_setup'
  try {
    directory = await mkdtemp(join(tmpdir(), 'canvas-ci-'))
    const { supabaseUrl, publishableKey, serviceKey } = await startSupabase(
      directory,
      realtime
    )
    phase = 'seed'
    const fixture = await seedCanvas({ supabaseUrl, serviceKey, realtime })

    const buildEnv = {
      ...quietEnv,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_SECRET_KEY: '',
      VITE_SUPABASE_URL: supabaseUrl,
      VITE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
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

    phase = 'callback'
    result = await callback({ appUrl, ...fixture })
  } catch (error) {
    if (phase === 'callback') throw error
    throw new Error(phase)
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
        cleanupFailed = true
      }
      try {
        await rm(directory, { recursive: true, force: true })
      } catch {
        cleanupFailed = true
      }
    }
  }
  if (cleanupFailed) throw new Error('cleanup')
  return result
}
