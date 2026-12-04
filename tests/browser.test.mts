import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserSession, browserToolSchemas, parseBrowserCommand } from '../browser.ts'
import { subagentInventory } from '../subagent-host.ts'
import { ToolState } from '../tool-state.ts'

const url = 'http://127.0.0.1:8756/preview?city=Kyiv&mode=full#report'
assert.equal(parseBrowserCommand({ action: 'open', url }).url, url)
assert.equal(parseBrowserCommand({ action: 'open', url: 'https://example.com/a b' }).url, 'https://example.com/a%20b')
assert.throws(() => parseBrowserCommand({ action: 'open', headless: false }), /open requires a non-empty HTTP\(S\) URL/)
assert.throws(() => parseBrowserCommand({ action: 'open', url: `https://example.com/${'a'.repeat(8192)}` }), /url exceeds 8192 characters/)
for (const value of ['file:///tmp/page', 'javascript:alert(1)', 'https://u:p@example.com/', 'https://exa\nmple.com/', '//example.com/']) {
  assert.throws(() => parseBrowserCommand({ action: 'open', url: value }), /HTTP\(S\) URL/)
}
assert.deepEqual(parseBrowserCommand({ action: 'resize', width: 390, height: 844 }), {
  action: 'resize', width: 390, height: 844,
})
assert.deepEqual(parseBrowserCommand({ action: 'resize', viewport: { width: 390, height: 844 } }), {
  action: 'resize', width: 390, height: 844,
})
assert.throws(() => parseBrowserCommand({ action: 'resize', viewport: { height: 844 } }), /resize is missing width/)
assert.throws(() => parseBrowserCommand({ action: 'resize', width: 3.5, height: 844 }), /width must be an integer/)
assert.throws(() => parseBrowserCommand({
  action: 'resize', height: 1000, level: 'warning', expression: 'location.reload()',
}), /resize is missing width.*"viewport":\{"width":1280,"height":800\}/)
assert.throws(() => parseBrowserCommand({ action: 'resize', width: 1280 }), /resize is missing height/)
assert.deepEqual(parseBrowserCommand({ action: 'tabs', tabAction: 'select', index: 0 }), { action: 'tabs', tabAction: 'select', index: 0 })
assert.throws(() => parseBrowserCommand({ action: 'browser_run_code_unsafe' }), /requires one of/)

const inner = { async list() { return [] }, async call() { return 'delegated' } }
const artifacts = { async put() { return 'unused' }, async get() { return new Uint8Array() } }
const controller = new AbortController()
controller.abort()
const preference = join(tmpdir(), `z1-browser-test-${randomUUID()}.json`)
process.env['Z1_TOOLS_FILE'] = preference
const tools = new ToolState(() => inner.list(), browserToolSchemas)
const browser = new BrowserSession(process.cwd())
const guarded = tools.guard(browser.withTools(inner, { signal: controller.signal, artifacts, vision: false }))
await tools.reload()
assert.ok((await guarded.list()).some(tool => tool.name === 'browser.use'))
await assert.rejects(guarded.call('browser.use', { action: 'open', url }), { name: 'AbortError' })
const live = browser.withTools(inner, { signal: new AbortController().signal, artifacts, vision: false })
await assert.rejects(live.call('browser.use', { action: 'snapshot' }), /Neo is closed.*"action":"open","url"/)
await assert.rejects(live.call('browser.use', { action: 'open', url, devtools: true, headless: true }), /requires headless: false/)
writeFileSync(preference, JSON.stringify({ schemaVersion: 1, tools: { 'browser.open': { state: 'disabled' } } }))
await tools.reload()
assert.ok((await guarded.list()).every(tool => tool.name !== 'browser.use'))
writeFileSync(preference, JSON.stringify({ schemaVersion: 1, tools: { 'browser.navigator': { state: 'disabled' } } }))
await tools.reload()
assert.ok((await guarded.list()).every(tool => tool.name !== 'browser.use'))
assert.ok((await guarded.list()).every(tool => tool.name !== 'browser.navigator'))
await browser.close()

let timeoutCloses = 0
const timing = new BrowserSession(process.cwd(), async () => ({
  closed: new AbortController().signal,
  async execute(command) {
    if (command.action === 'evaluate') return new Promise<never>(() => {})
    return { action: command.action }
  },
  async focus() { return { url, title: 'Fixture' } },
  async info() { return { url, title: 'Fixture' } },
  async close() { timeoutCloses++ },
}))
await assert.rejects(timing.execute({ action: 'open', url, timeoutMs: 0 }), /timeoutMs must be an integer/)
await timing.execute({ action: 'open', url })
await assert.rejects(timing.execute({ action: 'evaluate', expression: 'new Promise(() => {})', timeoutMs: 20 }),
  /evaluate timed out after 20 ms/)
assert.deepEqual(await timing.execute({ action: 'status' }), { status: 'closed' })
assert.equal(timeoutCloses, 1)
assert.deepEqual(await timing.execute({ action: 'open', url }), { action: 'open' })
await timing.close()

const navigatorSchema = browserToolSchemas[0]
const navigator = new BrowserSession()
const navigatorTools = navigator.withTools(inner, { signal: new AbortController().signal })
assert.equal(navigatorSchema.name, 'browser.use')
assert.match(navigatorSchema.description, /BrowserOS Neo/)
assert.match(navigatorSchema.description, /8,000 characters.*nextOffset/)
assert.match(navigatorSchema.description, /snapshot still lacks information.*call screenshot/)
assert.equal(await navigatorTools.call('browser.navigator', {}), 'delegated')
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'connect' }), /requires one of/)
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'open' }), /open requires a non-empty HTTP\(S\) URL/)
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'open', url: 'file:///private' }), /HTTP/)
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'snapshot', offset: 0 }), /offset must be a positive safe integer/)
for (const field of ['selector', 'value']) {
  await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'open', [field]: url }), /"action":"open","url"/)
}
assert.deepEqual(await navigatorTools.call(navigatorSchema.name, { action: 'status' }), { status: 'closed' })
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'reload' }), /Neo is closed.*"action":"open","url"/)
const unavailable = new BrowserSession(process.cwd(), async () => { throw new Error('Profile is in use.') })
await assert.rejects(unavailable.execute({ action: 'open', url }), /Neo could not start: Profile is in use.*\nTell the user/)
assert.deepEqual(await unavailable.execute({ action: 'status' }), { status: 'closed' })
assert.deepEqual(await navigatorTools.call(navigatorSchema.name, { action: 'close' }), { closed: true })
await assert.rejects(navigatorTools.call(navigatorSchema.name, {
  action: 'handoff', url: 'https://example.com/', reason: 'Sign in',
}), /main interactive Z1 chat/)

let launched = 0
let signedIn = false
let closed = new AbortController()
const visible = new BrowserSession(process.cwd(), async () => {
  launched++
  signedIn = false
  closed = new AbortController()
  return {
    closed: closed.signal,
    async focus(url) {
      assert.equal(url, 'https://example.com/login')
      return { url: 'https://example.com/login', title: 'Sign in' }
    },
    async info() { return { url: 'https://example.com/account', title: 'Account' } },
    async execute(command) { return { action: command.action, signedIn } },
    async close() { closed.abort() },
  }
})
const handoff = { action: 'handoff', url: 'https://example.com/login', reason: 'Sign in to your account' }
const started = Promise.withResolvers<void>()
const answer = Promise.withResolvers<boolean>()
const withHandoff = visible.withTools(inner, { signal: new AbortController().signal }, async (details, signal) => {
  assert.deepEqual(details, { host: 'example.com', reason: handoff.reason })
  assert.equal(signal.aborted, false)
  started.resolve()
  return answer.promise
})
const result = withHandoff.call(navigatorSchema.name, handoff)
await started.promise
await assert.rejects(withHandoff.call(navigatorSchema.name, { action: 'snapshot' }), /under the user’s control/)
signedIn = true
answer.resolve(true)
assert.deepEqual(await result, {
  status: 'resumed', browser: 'browseros-neo', page: { url: 'https://example.com/account', title: 'Account' },
})
assert.deepEqual(await withHandoff.call(navigatorSchema.name, { action: 'snapshot' }), { action: 'snapshot', signedIn: true })
assert.deepEqual(await visible.execute({ action: 'status' }), {
  status: 'ready', visible: true, page: { url: 'https://example.com/account', title: 'Account' },
})
closed.abort()
await assert.rejects(visible.execute({ action: 'reload' }), /Neo is closed.*"action":"open","url"/)
assert.equal(launched, 1)
await visible.close()
assert.equal(closed.signal.aborted, true)

const declined = visible.withTools(inner, { signal: new AbortController().signal }, async () => false)
assert.deepEqual(await declined.call(navigatorSchema.name, handoff), { status: 'cancelled', reason: 'declined' })
assert.equal(closed.signal.aborted, true)
await assert.rejects(declined.call(navigatorSchema.name, handoff), /cancelled during this turn/)
assert.equal(launched, 2)
await assert.rejects(declined.call(navigatorSchema.name, { action: 'snapshot' }), /Neo is closed/)
const waiting = Promise.withResolvers<void>()
const windowClosed = visible.withTools(inner, { signal: new AbortController().signal }, (_, signal) => new Promise(resolve => {
  signal.addEventListener('abort', () => resolve(false), { once: true })
  waiting.resolve()
}))
const interrupted = windowClosed.call(navigatorSchema.name, handoff)
await waiting.promise
closed.abort()
assert.deepEqual(await interrupted, { status: 'cancelled', reason: 'window_closed' })
await visible.close()

const launches: boolean[] = []
const closedModes: boolean[] = []
const currentPage = 'https://example.com/redirected'
const session = new BrowserSession(process.cwd(), async headed => {
  launches.push(headed)
  return {
    closed: new AbortController().signal,
    async execute(command) { return { headed, action: command.action } },
    async focus(url) {
      assert.equal(url, currentPage)
      return { url: currentPage, title: 'Redirected page' }
    },
    async info() { return { url: currentPage, title: 'Redirected page' } },
    async close() { closedModes.push(headed) },
  }
}, false)
assert.deepEqual(await session.execute({ action: 'open', url: 'https://example.com/' }), { headed: false, action: 'open' })
const transfer = { action: 'handoff', reason: 'Finish checking the account' }
assert.deepEqual(await session.execute(transfer, {}, async () => false), { status: 'cancelled', reason: 'declined' })
assert.deepEqual(await session.execute({ action: 'snapshot' }), { headed: false, action: 'snapshot' })
await session.execute(transfer, {}, async () => true)
assert.deepEqual(await session.execute({ action: 'snapshot' }), { headed: true, action: 'snapshot' })
assert.deepEqual(launches, [false, true, true])
assert.deepEqual(closedModes, [true, false])
await session.close()
assert.deepEqual(closedModes, [true, false, true])

process.env['Z1_TOOLS_FILE'] = join(tmpdir(), `z1-browser-parent-test-${randomUUID()}.json`)
const parentInventory = new ToolState(() => inner.list(), [navigatorSchema])
await parentInventory.reload()
assert.equal(subagentInventory(parentInventory.current).enabled.some(schema => schema.name === navigatorSchema.name), true)
