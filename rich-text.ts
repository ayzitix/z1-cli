const symbols: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', theta: 'θ', lambda: 'λ', mu: 'μ',
  pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω',
  times: '×', cdot: '·', div: '÷', pm: '±', neq: '≠', le: '≤', leq: '≤',
  ge: '≥', geq: '≥', approx: '≈', infty: '∞', sum: '∑', prod: '∏', int: '∫',
  to: '→', rightarrow: '→', partial: '∂', log: 'log', ln: 'ln', sin: 'sin', cos: 'cos',
  quad: ' ', qquad: '  ',
}

export function mathScript(operator: '^' | '_', text: string): string {
  const digits = operator === '^' ? '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻' : '₀₁₂₃₄₅₆₇₈₉₊₋'
  if (!/^[0-9+-]+$/.test(text)) return operator + '(' + text + ')'
  return Array.from(text, ch => digits['0123456789+-'.indexOf(ch)]).join('')
}

/** Translate a small LaTeX expression, preserving unfamiliar notation verbatim. */
export function terminalMath(source: string): string {
  let value = source.replace(/\\([,;:! ])/g, (_, spacing: string) => spacing === '!' ? '' : ' ')
    .replace(/\\([a-zA-Z]+)/g, (raw, name: string) =>
    Object.hasOwn(symbols, name) ? symbols[name]! : raw,
  )
  for (let depth = 0; depth < 16; depth++) {
    const next = value.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
      .replace(/([\^_])(?:\{([^{}]+)\}|([A-Za-z0-9]))/g,
        (_, op: '^' | '_', group: string, single: string) => mathScript(op, group ?? single))
    if (next === value) break
    value = next
  }
  return /[\\{}]/.test(value) ? source : value
}

const namedColors: Record<string, string> = {
  red: 'ef6464', orange: 'ed994e', yellow: 'eac65c', green: '65c77d',
  cyan: '53c6cb', blue: '74a9ed', purple: 'b293ea', pink: 'e691c8', gray: 'a4a9b3',
}

export function textColor(name: string): string | undefined {
  const key = name.toLowerCase()
  const hex = /^#[0-9a-f]{6}$/.test(key) ? key.slice(1) : Object.hasOwn(namedColors, key) ? namedColors[key] : undefined
  if (!hex) return undefined
  return '38;2;' + [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).join(';')
}
