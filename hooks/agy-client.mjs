#!/usr/bin/env node
/**
 * Fast CLI client for `zh-en-bridge`:
 * - `warmup <model> [agyBin]`       : ensures persistent agy daemon is running (returns immediately)
 * - `translate <model> <b64> [bin]` : translates via persistent agy daemon (~2-5s warm)
 * - `codex <model> <b64> [bin]`     : runs `codex exec` with stdin closed (`stdio: 'ignore'`)
 * - `status`                        : reports daemon health
 * - `stop`                          : shuts down daemon
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DAEMON_SCRIPT = path.join(__dirname, 'agy-daemon.mjs')
const STATE_PATH = path.join(os.homedir(), '.claude', 'zh-en-bridge-daemon.json')

function readState() {
  try {
    if (!fs.existsSync(STATE_PATH)) return null
    const raw = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
    if (raw && typeof raw.port === 'number' && typeof raw.token === 'string') return raw
  } catch {}
  return null
}

function httpRequest(state, method, urlPath, bodyObj, timeoutMs) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : null
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: state.port,
        path: urlPath,
        method,
        timeout: timeoutMs,
        headers: {
          'x-bridge-token': state.token,
          ...(payload !== null
            ? {
                'content-type': 'application/json; charset=utf-8',
                'content-length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      res => {
        let data = ''
        res.on('data', chunk => (data += chunk.toString('utf8')))
        res.on('end', () => {
          try {
            resolve(JSON.parse(data))
          } catch {
            reject(new Error(`invalid daemon json (${res.statusCode}): ${data.slice(0, 120)}`))
          }
        })
      },
    )
    req.on('timeout', () => {
      req.destroy(new Error(`daemon request timed out after ${timeoutMs}ms`))
    })
    req.on('error', reject)
    if (payload !== null) req.write(payload)
    req.end()
  })
}

async function checkAlive(state) {
  if (!state) return null
  try {
    const res = await httpRequest(state, 'GET', '/health', undefined, 1500)
    return res && res.ok ? res : null
  } catch {
    return null
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}

async function ensureDaemon(model, agyBin) {
  let state = readState()
  if (await checkAlive(state)) return state

  // Spawn detached daemon process cleanly (no flashing console window on Windows).
  const child = spawn(process.execPath, [DAEMON_SCRIPT, model || 'gemini-4-hydrogen-low', agyBin || 'agy'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()

  // Wait up to 4 seconds for HTTP listener to come up (agy init happens asynchronously inside daemon).
  const deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    await sleep(100)
    state = readState()
    if (state && (await checkAlive(state))) return state
  }
  throw new Error('failed to start zh-en-bridge daemon')
}

function resolveCodexBin(preferred) {
  if (preferred && preferred !== 'codex' && fs.existsSync(preferred)) return preferred
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA
    if (localAppData) {
      const candidate = path.join(localAppData, 'Programs', 'OpenAI-Codex-CLI', 'bin', 'codex.exe')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return preferred || 'codex'
}

function runCodex(model, prompt, codexBin) {
  return new Promise(resolve => {
    const startedAt = Date.now()
    const bin = resolveCodexBin(codexBin)
    const child = spawn(
      bin,
      [
        'exec',
        '-m',
        model,
        '-c',
        'model_reasoning_effort="low"',
        '--ignore-user-config',
        '--ignore-rules',
        '--ephemeral',
        '--skip-git-repo-check',
        '-s',
        'read-only',
        '--color',
        'never',
        '--json',
        prompt,
      ],
      {
        // Crucial: ignore stdin so `codex exec` never blocks waiting for stdin EOF.
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        cwd: os.tmpdir(),
      },
    )

    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {}
      resolve({ ok: false, error: 'codex timed out after 25s', elapsedMs: Date.now() - startedAt })
    }, 25_000)

    child.stdout.on('data', d => (stdout += d.toString('utf8')))
    child.stderr.on('data', d => (stderr += d.toString('utf8')))
    child.on('error', err => {
      clearTimeout(timer)
      resolve({ ok: false, error: `codex spawn error: ${err.message}`, elapsedMs: Date.now() - startedAt })
    })
    child.on('exit', code => {
      clearTimeout(timer)
      const elapsedMs = Date.now() - startedAt
      if (code === 0) {
        resolve({ ok: true, stdout, elapsedMs })
      } else {
        // Extract structured error if present in JSONL stdout.
        let errMsg = ''
        for (const line of stdout.split(/\r?\n/)) {
          if (!line.trim().startsWith('{')) continue
          try {
            const ev = JSON.parse(line)
            if (ev.type === 'error' && typeof ev.message === 'string') errMsg = ev.message
            if (ev.type === 'turn.failed' && ev.error?.message) errMsg = ev.error.message
          } catch {}
        }
        resolve({
          ok: false,
          error: (errMsg || stderr || stdout || `codex exit ${code}`).trim().slice(0, 220),
          elapsedMs,
        })
      }
    })
  })
}

async function main() {
  const [cmd, arg1, arg2, arg3] = process.argv.slice(2)

  if (cmd === 'status') {
    const state = readState()
    const health = await checkAlive(state)
    console.log(JSON.stringify(health ? { running: true, ...health } : { running: false }))
    return
  }

  if (cmd === 'stop') {
    const state = readState()
    if (state && (await checkAlive(state))) {
      await httpRequest(state, 'POST', '/shutdown', {}, 2000).catch(() => {})
    }
    console.log(JSON.stringify({ ok: true }))
    return
  }

  if (cmd === 'warmup') {
    const model = arg1 || 'gemini-4-hydrogen-low'
    const agyBin = arg2 || 'agy'
    const state = await ensureDaemon(model, agyBin)
    const res = await httpRequest(state, 'POST', '/warmup', { model, agyBin }, 3000)
    console.log(JSON.stringify(res))
    return
  }

  if (cmd === 'translate') {
    const model = arg1 || 'gemini-4-hydrogen-low'
    const prompt = Buffer.from(arg2 || '', 'base64').toString('utf8')
    const agyBin = arg3 || 'agy'
    const state = await ensureDaemon(model, agyBin)
    // Allow up to 27s total in case the daemon is still finishing its first-ever cold boot.
    const res = await httpRequest(
      state,
      'POST',
      '/translate',
      { prompt, model, agyBin, timeoutMs: 25_000 },
      27_000,
    )
    console.log(JSON.stringify(res))
    return
  }

  if (cmd === 'codex') {
    const model = arg1 || 'gpt-6-luna'
    const prompt = Buffer.from(arg2 || '', 'base64').toString('utf8')
    const codexBin = arg3 || 'codex'
    const res = await runCodex(model, prompt, codexBin)
    console.log(JSON.stringify(res))
    return
  }

  console.log(JSON.stringify({ ok: false, error: `unknown command: ${cmd}` }))
  process.exitCode = 1
}

main().catch(err => {
  console.log(JSON.stringify({ ok: false, error: err?.message || String(err) }))
  process.exitCode = 1
})
