/** Detect a language from clear script evidence for the current turn. */

/** Below this many letters in one script, a short message is not evidence. */
const MIN_LETTERS = 4

/** The clear Cyrillic separators, one set per language. */
const UKRAINIAN_ONLY = /[іїєґ]/giu
const RUSSIAN_ONLY = /[ыэёъ]/giu

/** What the detection can name. `cyrillic` is the honest "one of the two". */
export type DetectedLanguage =
  | 'russian'
  | 'ukrainian'
  | 'cyrillic'
  | 'japanese'
  | 'chinese'
  | 'korean'
  | 'arabic'
  | 'hebrew'
  | 'greek'
  | 'thai'
  | 'hindi'

/** English name of each, as it reads inside the prompt line. */
const NAMES: Readonly<Record<DetectedLanguage, string>> = {
  russian: 'Russian',
  ukrainian: 'Ukrainian',
  cyrillic: 'Russian or Ukrainian',
  japanese: 'Japanese',
  chinese: 'Chinese',
  korean: 'Korean',
  arabic: 'Arabic',
  hebrew: 'Hebrew',
  greek: 'Greek',
  thai: 'Thai',
  hindi: 'Hindi',
}

/**
 * One entry per script that is not Latin. Kana comes before Han so a Japanese
 * sentence, which mixes both, is not counted as Chinese; the winner is the
 * largest count, so the order only breaks ties.
 */
const SCRIPTS: ReadonlyArray<readonly [DetectedLanguage, RegExp]> = [
  ['ukrainian', /[\u0400-\u04FF]/gu],
  ['japanese', /[\u3040-\u30FF]/gu],
  ['chinese', /[\u3400-\u4DBF\u4E00-\u9FFF]/gu],
  ['korean', /[\u1100-\u11FF\uAC00-\uD7AF]/gu],
  ['arabic', /[\u0600-\u06FF\u0750-\u077F]/gu],
  ['hebrew', /[\u0590-\u05FF]/gu],
  ['greek', /[\u0370-\u03FF]/gu],
  ['thai', /[\u0E00-\u0E7F]/gu],
  ['hindi', /[\u0900-\u097F]/gu],
]

/**
 * Prose only. Fences go first so a code sample cannot be read as a sentence,
 * then inline code, then URLs and paths (a path segment can be a word).
 */
function prose(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/`[^`\n]*`/gu, ' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/giu, ' ')
    .replace(/\b[A-Za-z]:\\\S*/gu, ' ')
    .replace(/\S+\.[A-Za-z]{1,6}\b/gu, ' ')
}

function count(text: string, pattern: RegExp): number {
  const matches = text.match(pattern)
  return matches === null ? 0 : matches.length
}

/**
 * The language of one message, or `undefined` when the script does not decide
 * it (Latin, a mixed message, a one-word question, an empty prompt).
 */
export function detectLanguage(message: string): DetectedLanguage | undefined {
  const text = prose(message)
  const letters = count(text, /\p{L}/gu)
  if (letters < MIN_LETTERS) return undefined

  let best: DetectedLanguage | undefined
  let hits = 0
  for (const [script, pattern] of SCRIPTS) {
    const found = count(text, pattern)
    if (found > hits) {
      best = script
      hits = found
    }
  }
  // The winning script must be a real share of the message, not a quoted word
  // inside an English sentence.
  if (best === undefined || hits < MIN_LETTERS || hits * 2 < letters) return undefined
  if (best !== 'ukrainian') return best

  // Cyrillic: Ukrainian and Russian share most of the alphabet, so the name is
  // only written when the separators are there.
  const ukrainian = count(text, UKRAINIAN_ONLY)
  const russian = count(text, RUSSIAN_ONLY)
  if (ukrainian > russian) return 'ukrainian'
  if (russian > ukrainian) return 'russian'
  return 'cyrillic'
}

/**
 * The guidance for this turn. Only name a language when the script supports
 * it. Otherwise the model can infer the language from the user's prose.
 */
export function turnLanguageInstruction(message: string): string {
  const language = detectLanguage(message)
  const replyLanguage = language === undefined || language === 'cyrillic'
    ? 'the language of the user’s latest request, using earlier user messages for short or ambiguous replies'
    : NAMES[language]
  return `Write your first visible sentence, all progress updates, and the final answer in ${replyLanguage}. If the user requests a different reply language, use that language. Keep this same language after every tool result and through debugging, even if tool output or earlier assistant text is in English. Give the user brief findings rather than narrating tentative debugging thoughts.`
}

export function languageHintText(message: string): string {
  return `${turnLanguageInstruction(message)} Before using the first tool, write one short, natural sentence about the concrete next step for this request. For a direct reply, simply answer the user.`
}
