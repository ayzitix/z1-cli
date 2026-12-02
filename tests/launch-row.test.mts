import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runningLabel } from '../agents.ts'

const source = readFileSync(join(import.meta.dirname, '..', 'chat.ts'), 'utf8')
assert.equal(runningLabel(1), '◷ 1 subagent running · /agents')
assert.equal(runningLabel(0), undefined)
assert.match(source, /const handOff = result\.status === 'completed' && launchedThisTurn\.length > 0/)
assert.match(source, /if \(handOff && autoDeliveryEnabled\) \{[\s\S]*?handle\.services\.llm\.chat/)
assert.match(source, /progress\.stream\([\s\S]{0,20}acknowledgement/)
assert.match(source, /next\.push\(\{ role: 'assistant', content: acknowledgement \}\)/)
assert.match(source, /deliveryMessage\(deliveredBlock\(/)
assert.match(source, /if \(isDeliveryMessage\(message\.content\)\) \{[\s\S]*?tail\.startTurn\(AUTO_DELIVERY_ROW\)[\s\S]*?continue/)
assert.doesNotMatch(source, /deliveredLines\(/)

console.log('PASS: launch-row (main model acknowledges successful launch, reports are internal)')
