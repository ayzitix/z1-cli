/**
 * `language.ts` — the prompt line that names the language of this turn.
 *
 * The cases pin the two decisions the line makes and the ones it refuses:
 * a script that is unmistakable is named, Ukrainian and Russian are separated
 * only by their own letters, Latin is never guessed, and code is not prose.
 */

import assert from 'node:assert/strict'

import { detectLanguage, languageHintText } from '../language.ts'

const named = languageHintText

// `детект`: Ukrainian, named by its own letters.
assert.equal(detectLanguage('створи тул пошуку для z2q через exa, якщо є час — і перевір його'), 'ukrainian')
assert.match(named('створи тул пошуку для z2q через exa, якщо є час — і перевір його'), /final answer in Ukrainian/)
const weatherRequest = 'створи сайт погоди для міста київ з відкритих джерел бери дані він має бути в стилі матеріал ю'
assert.equal(detectLanguage(weatherRequest), 'ukrainian')
assert.match(named(weatherRequest), /first visible sentence, all progress updates, and the final answer in Ukrainian/)

// `детект`: Russian, named by its own letters.
assert.equal(detectLanguage('создай инструмент поиска через провайдера, чтобы был готов'), 'russian')
assert.match(named('создай инструмент поиска через провайдера, чтобы был готов'), /final answer in Russian/)

// Cyrillic without either set: the pair is said out loud, never guessed. This
// is the case that produced the English answer — a short technical request.
const ambiguous = 'створи тул пошуку для z2q через exa'
assert.equal(detectLanguage(ambiguous), 'cyrillic')
assert.match(named(ambiguous), /final answer in the language of the user’s latest request/)

// Latin is never named: English, Spanish, Polish and French share the script and
// a wrong guess in the prompt is worse than the rule that is already there.
assert.equal(detectLanguage('build me a search tool for z2q through exa'), undefined)
assert.match(named('build me a search tool for z2q through exa'), /final answer in the language of the user’s latest request/)
assert.equal(detectLanguage('erkläre mir kurz, wie ein Monorepo funktioniert'), undefined)
assert.match(named('erkläre mir kurz, wie ein Monorepo funktioniert'), /Before using the first tool, write one short, natural sentence/)

// Other unmistakable scripts are named.
assert.equal(detectLanguage('検索ツールを作ってください'), 'japanese')
assert.equal(detectLanguage('做一个搜索工具'), 'chinese')
assert.equal(detectLanguage('검색 도구를 만들어 주세요'), 'korean')
assert.equal(detectLanguage('أنشئ أداة بحث'), 'arabic')
assert.equal(detectLanguage('φτιάξε μου ένα εργαλείο αναζήτησης'), 'greek')
assert.match(named('検索ツールを作ってください'), /final answer in Japanese/)

// Code is not prose: a fence, inline code, a URL and a path carry no language.
assert.equal(detectLanguage('```\nсоздай инструмент поиска через провайдера\n```'), undefined)
assert.equal(detectLanguage('`создай инструмент поиска через провайдера`'), undefined)
assert.equal(
  detectLanguage('read https://example.com/создай-инструмент-поиска and C:\\Users\\создай\\инструмент.ts'),
  undefined,
)
// …while a Cyrillic sentence that merely mentions them stays Cyrillic.
assert.equal(
  detectLanguage('запусти `git status` у C:\\Users\\oleksii\\repo.ts і покажи результат'),
  'ukrainian',
)

// A single quoted word inside an English sentence is not the message's language.
assert.equal(detectLanguage('what does "привет" mean in this file?'), undefined)

// Nothing to say.
assert.equal(detectLanguage(''), undefined)
assert.equal(detectLanguage('   \n\t'), undefined)
assert.equal(detectLanguage('ok'), undefined)
assert.match(languageHintText(''), /the language of the user’s latest request/)

// The line repeats the rule rather than replacing it: it names the language and
// says why the surrounding English is not a reason to switch.
const line = named('поясни, як працює цей модуль, будь ласка')
assert.ok(line.includes('If the user requests a different reply language, use that language.'))
assert.ok(!line.includes('\n'))

console.log('language: all checks passed')
