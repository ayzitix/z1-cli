import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BrowserSession, browserToolSchemas, parseBrowserCommand } from '../browser.ts'
import { ObscuraSession, navigatorSchema } from '../browser-navigator.ts'
import { subagentInventory } from '../subagent-host.ts'
import { ToolState } from '../tool-state.ts'

const url = 'http://127.0.0.1:8756/preview?city=Kyiv&mode=full#report'
assert.equal(parseBrowserCommand({ action: 'open', url }).args['url'], url)
assert.equal(parseBrowserCommand({ action: 'open', url: 'https://example.com/a b' }).args['url'], 'https://example.com/a%20b')
for (const value of ['file:///tmp/page', 'javascript:alert(1)', 'https://u:p@example.com/', 'https://exa\nmple.com/', '//example.com/']) {
  assert.throws(() => parseBrowserCommand({ action: 'open', url: value }), /HTTP or HTTPS URL/)
}
assert.deepEqual(parseBrowserCommand({ action: 'resize', width: 390, height: 844 }), {
  tool: 'browser_resize', args: { width: 390, height: 844 },
})
assert.throws(() => parseBrowserCommand({ action: 'resize', width: 3.5, height: 844 }), /width must be an integer/)
assert.deepEqual(parseBrowserCommand({ action: 'tabs', tabAction: 'select', index: 0 }).args, { action: 'select', index: 0 })
assert.throws(() => parseBrowserCommand({ action: 'browser_run_code_unsafe' }), /action must be/)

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
await assert.rejects(live.call('browser.use', { action: 'snapshot' }), /open.*first/i)
await assert.rejects(live.call('browser.use', { action: 'open', url, devtools: true, headless: true }), /requires headless: false/)
writeFileSync(preference, JSON.stringify({ schemaVersion: 1, tools: { 'browser.open': { state: 'disabled' } } }))
await tools.reload()
assert.ok((await guarded.list()).every(tool => tool.name !== 'browser.use'))
await browser.close()

const navigator = new ObscuraSession()
const navigatorTools = navigator.withTools(inner, new AbortController().signal)
assert.equal(navigatorSchema.name, 'browser.navigator')
assert.match(navigatorSchema.description, /Obscura/)
assert.equal(await navigatorTools.call('browser.obscura', {}), 'delegated')
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'connect' }), /requires one of/)
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'open', url: 'file:///private' }), /HTTP/)
await assert.rejects(navigatorTools.call(navigatorSchema.name, { action: 'snapshot' }), /open first/)
assert.deepEqual(await navigatorTools.call(navigatorSchema.name, { action: 'close' }), { closed: true })

const parentInventory = new ToolState(() => inner.list(), [navigatorSchema])
await parentInventory.reload()
assert.equal(subagentInventory(parentInventory.current).enabled.some(schema => schema.name === navigatorSchema.name), true)
