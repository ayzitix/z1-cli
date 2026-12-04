import assert from 'node:assert/strict'
import { withPhronaSearch } from '../phrona-search.ts'

const calls: string[] = []
const service = withPhronaSearch({
  async list() {
    return [
      { name: 'web.search', description: 'SearXNG search', parameters: {} },
      { name: 'web.status', description: 'SearXNG status', parameters: {} },
      { name: 'web.fetch', description: 'Download a page', parameters: {} },
    ]
  },
  async call(name) { calls.push(name); return 'delegated' },
  async mutations(name) { return [name] },
})

const schemas = await service.list()
assert.deepEqual(schemas.map(schema => schema.name), ['web.search', 'web.status', 'web.fetch'])
assert.match(schemas[0]!.description!, /Phrona/)
assert.match(String(await service.call('web.status', {})), /Phrona/)
await assert.rejects(service.call('web.search', { query: 'test', count: 0 }), /count/)
await assert.rejects(service.call('web.search', { query: 'test', site: 'https://example.com/' }), /hostname/)
assert.deepEqual(await service.mutations?.('web.search', {}), [])
assert.equal(await service.call('web.fetch', {}), 'delegated')
assert.deepEqual(calls, ['web.fetch'])
