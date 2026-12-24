#!/usr/bin/env node
/**
 * Persistent background translation daemon for `zh-en-bridge`.
 *
 * Keeps a single warmed-up `agy --input-format stream-json --output-format stream-json`
 * child process alive across Claude CLI and Claude Desktop turns, avoiding the ~15-30s
 * cold startup overhead of one-shot `agy -p` calls.
 */

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const STATE_PATH = path.join(os.homedir(), '.claude', 'zh-en-bridge-daemon.json')
const MAX_TURNS_PER_WORKER = 30
const IDLE_SHUTDOWN_MS = 30 * 60 * 1000
const DEFAULT_TURN_TIMEOUT_MS = 25_000

const args = process.argv.slice(2)
let currentModel = args[0] || 'gemini-4-hydrogen-low'
let agyBin = args[1] || 'agy'

const authToken = crypto.randomBytes(16).toString('hex')

let worker = null
let workerReady = false
let workerTurns = 0
let workerModel = currentModel
let stdoutBuf = ''
let activeRequest = null
let initWaiters = []
const queue = []
let idleTimer = null
let shuttingDown = false

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    shutdown(0)
  }, IDLE_SHUTDOWN_MS)
  if (typeof idleTimer.unref === 'function') idleTimer.unref()
}

function resolveAgyBin() {
  if (agyBin && agyBin !== 'agy' && fs.existsSync(agyBin)) return agyBin
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA
    if (localAppData) {
      const candidate = path.join(localAppData, 'agy', 'bin', 'agy.EXE')
      if (fs.existsSync(candidate)) return candidate
    }
  }
  return agyBin || 'agy'
}

function failInitWaiters(errMsg) {
  const waiters = initWaiters
  initWaiters = []
  for (const w of waiters) w.reject(new Error(errMsg))
}

function resolveInitWaiters() {
  const waiters = initWaiters
  initWaiters = []
  for (const w of waiters) w.resolve()
}

function killWorker() {
  const old = worker
  worker = null
  workerReady = false
  stdoutBuf = ''
  if (old) {
    try {
      old.stdin?.end()
    } catch {}
    try {
      old.kill()
    } catch {}
  }
}

function failQueuedRequests(errMsg) {
  while (queue.length > 0) {
    const req = queue.shift()
    if (req) req.resolve({ ok: false, error: errMsg, elapsedMs: Date.now() - req.startedAt })
  }
}

function handleWorkerLine(line) {
  const trimmed = line.trim()
  if (!trimmed || !trimmed.startsWith('{')) return
  let ev
  try {
    ev = JSON.parse(trimmed)
  } catch {
    return
  }

  if (ev.event === 'init') {
    workerReady = true
    resolveInitWaiters()
    pumpQueue()
    return
  }

  if (ev.event === 'result' && activeRequest) {
    const req = activeRequest
    activeRequest = null
    clearTimeout(req.timer)
    workerTurns += 1

    const res = ev.result || {}
    if (res.status === 'SUCCESS' && typeof res.response === 'string') {
      req.resolve({
        ok: true,
        text: res.response,
        elapsedMs: Date.now() - req.startedAt,
      })
    } else {
      req.resolve({
        ok: false,
        error: res.error || `agy status=${res.status || 'UNKNOWN'}`,
        elapsedMs: Date.now() - req.startedAt,
      })
    }

    // Recycle worker periodically so the translator's history stays short and fast.
    if (workerTurns >= MAX_TURNS_PER_WORKER) {
      killWorker()
      if (!shuttingDown && queue.length > 0) {
        ensureWorker(queue[0].model)
      }
    } else {
      pumpQueue()
    }
  }
}

function ensureWorker(model) {
  if (worker && workerModel === model && !worker.killed) {
    return
  }
  killWorker()
  workerModel = model
  currentModel = model
  workerTurns = 0
  workerReady = false
  stdoutBuf = ''

  const bin = resolveAgyBin()
  const child = spawn(
    bin,
    [
      '--model',
      model,
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      cwd: os.tmpdir(),
    },
  )

  worker = child

  child.stdout.on('data', chunk => {
    if (worker !== child) return
    stdoutBuf += chunk.toString('utf8')
    const lines = stdoutBuf.split('\n')
    stdoutBuf = lines.pop() ?? ''
    for (const line of lines) {
      handleWorkerLine(line)
    }
  })

  let lastStderr = ''
  child.stderr.on('data', chunk => {
    lastStderr = (lastStderr + chunk.toString('utf8')).slice(-500)
  })

  child.on('error', err => {
    if (worker !== child) return
    const msg = `failed to spawn agy (${bin}): ${err.message}`
    worker = null
    workerReady = false
    failInitWaiters(msg)
    if (activeRequest) {
      const req = activeRequest
      activeRequest = null
      clearTimeout(req.timer)
      req.resolve({ ok: false, error: msg, elapsedMs: Date.now() - req.startedAt })
    }
    failQueuedRequests(msg)
  })

  child.on('exit', code => {
    if (worker !== child) return
    const wasReady = workerReady
    const msg = lastStderr.trim() || `agy exited with code ${code}`
    worker = null
    workerReady = false
    failInitWaiters(msg)
    if (activeRequest) {
      const req = activeRequest
      activeRequest = null
      clearTimeout(req.timer)
      req.resolve({ ok: false, error: msg, elapsedMs: Date.now() - req.startedAt })
    }
    if (!wasReady) {
      failQueuedRequests(msg)
    } else if (!shuttingDown && queue.length > 0) {
      ensureWorker(queue[0].model)
    }
  })
}

function pumpQueue() {
  if (activeRequest || queue.length === 0) return

  const next = queue[0]
  if (!worker || workerModel !== next.model) {
    ensureWorker(next.model)
    return
  }
  if (!workerReady) return

  queue.shift()
  activeRequest = next
  next.startedAt = Date.now()

  next.timer = setTimeout(() => {
    if (activeRequest !== next) return
    activeRequest = null
    killWorker()
    next.resolve({
      ok: false,
      error: `agy turn timed out after ${next.timeoutMs}ms`,
      elapsedMs: Date.now() - next.startedAt,
    })
    if (!shuttingDown && queue.length > 0) {
      ensureWorker(queue[0].model)
    }
  }, next.timeoutMs)

  try {
    const payload = JSON.stringify({ event: 'user', message: { content: next.prompt } }) + '\n'
    worker.stdin.write(payload, 'utf8')
  } catch (err) {
    clearTimeout(next.timer)
    activeRequest = null
    killWorker()
    next.resolve({
      ok: false,
      error: `failed to write to agy stdin: ${err.message}`,
      elapsedMs: Date.now() - next.startedAt,
    })
  }
}

function enqueueTranslation(prompt, model, timeoutMs) {
  resetIdleTimer()
  return new Promise(resolve => {
    const req = {
      prompt,
      model: model || currentModel,
      timeoutMs: timeoutMs || DEFAULT_TURN_TIMEOUT_MS,
      startedAt: Date.now(),
      timer: null,
      resolve,
    }
    queue.push(req)
    ensureWorker(req.model)
    pumpQueue()
  })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', chunk => {
      body += chunk.toString('utf8')
      if (body.length > 4 * 1024 * 1024) {
        reject(new Error('payload too large'))
      }
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

const server = http.createServer(async (req, res) => {
  if (req.headers['x-bridge-token'] !== authToken) {
    sendJson(res, 403, { ok: false, error: 'forbidden' })
    return
  }

  if (req.method === 'GET' && req.url === '/health') {
    resetIdleTimer()
    sendJson(res, 200, {
      ok: true,
      pid: process.pid,
      model: workerModel,
      ready: workerReady,
      turns: workerTurns,
      queued: queue.length + (activeRequest ? 1 : 0),
    })
    return
  }

  if (req.method === 'POST' && req.url === '/shutdown') {
    sendJson(res, 200, { ok: true })
    setImmediate(() => shutdown(0))
    return
  }

  if (req.method === 'POST' && req.url === '/warmup') {
    try {
      const raw = await readBody(req)
      const data = raw ? JSON.parse(raw) : {}
      const model = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : currentModel
      if (typeof data.agyBin === 'string' && data.agyBin.trim()) agyBin = data.agyBin.trim()
      ensureWorker(model)
      resetIdleTimer()
      sendJson(res, 200, { ok: true, ready: workerReady, model: workerModel })
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message })
    }
    return
  }

  if (req.method === 'POST' && req.url === '/translate') {
    try {
      const raw = await readBody(req)
      const data = JSON.parse(raw)
      if (typeof data.prompt !== 'string' || !data.prompt) {
        sendJson(res, 400, { ok: false, error: 'missing prompt' })
        return
      }
      if (typeof data.agyBin === 'string' && data.agyBin.trim()) agyBin = data.agyBin.trim()
      const model = typeof data.model === 'string' && data.model.trim() ? data.model.trim() : currentModel
      const timeoutMs =
        typeof data.timeoutMs === 'number' && data.timeoutMs >= 3000 ? data.timeoutMs : DEFAULT_TURN_TIMEOUT_MS
      const outcome = await enqueueTranslation(data.prompt, model, timeoutMs)
      sendJson(res, 200, outcome)
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message })
    }
    return
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
})

function cleanupStateFile() {
  try {
    if (fs.existsSync(STATE_PATH)) {
      const cur = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'))
      if (cur.pid === process.pid) fs.unlinkSync(STATE_PATH)
    }
  } catch {}
}

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  killWorker()
  cleanupStateFile()
  try {
    server.close(() => process.exit(code))
    setTimeout(() => process.exit(code), 500).unref()
  } catch {
    process.exit(code)
  }
}

process.on('SIGTERM', () => shutdown(0))
process.on('SIGINT', () => shutdown(0))

server.listen(0, '127.0.0.1', () => {
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true })
  fs.writeFileSync(
    STATE_PATH,
    JSON.stringify(
      {
        pid: process.pid,
        port,
        token: authToken,
        model: currentModel,
        startedAt: Date.now(),
      },
      null,
      2,
    ),
    'utf8',
  )
  resetIdleTimer()
  // Start warming up `agy` immediately in the background.
  ensureWorker(currentModel)
})
