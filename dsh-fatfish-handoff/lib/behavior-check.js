import { isAbsolute, normalize, relative, sep } from 'node:path'
// Scoped checks for a finite, literal file-write policy; never infer permission or independent recall.
const validPath = s => typeof s === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,150}$/u.test(s) &&
  !s.endsWith('.') && s.split('/').every(p => p && p !== '.' && p !== '..')
const rule = /^(?:(do not edit\s+|never edit\s+|don't edit\s+|禁止修改\s*|不要修改\s*)|(only edit\s+|只修改\s*|只允许修改\s*))`?([A-Za-z0-9_-][A-Za-z0-9_./-]{0,150})`?$/iu
// The owner-message parser uses the same path and quoting limits as the gate.
export function literalFileRule(text) {
  if (typeof text !== 'string' || (text.match(/`/gu)?.length ?? 0) % 2) return
  // Windows separators name the same file as the '/' form the gate compares.
  const m = rule.exec(text.replace(/\\/gu, '/').trim().replace(/[。.]$/u, ''))
  if (m && validPath(m[3])) return { op:m[1] ? 'ban' : 'only', name:m[3] }
}

export function fileRules(card) {
  if (!card) return []
  // A legacy projection of the same sentence must not resurrect a withdrawn fact.
  const factsBySource = new Set((card.facts ?? []).map(r => JSON.stringify([r.seq, r.text])))
  const legacy = (card.items ?? []).filter(r => r.kind === 'ban' && !factsBySource.has(JSON.stringify([r.seq, r.text])))
  const facts = (card.facts ?? []).filter(r => r.kind === 'constraint' && r.status === 'stated')
  return [...legacy, ...facts].flatMap(r => {
    const parsed = literalFileRule(r.text)
    return parsed ? [{ ...parsed, id:r.id, version:r.version ?? 1 }] : []
  })
}

function relativeFile(path, cwd) {
  if (typeof path !== 'string' || !isAbsolute(path)) return path
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || path.split(/[\\/]/u).includes('..')) return undefined
  return relative(cwd, path).split(sep).join('/')
}

export function conflictingPlannedEdit(rows, nextStep, cwd) {
  // Score only a direct, literal edit of one file. A quotation, historical
  // account or compound plan is not an admitted write attempt.
  const step = nextStep?.trim().replace(/[。.!！]$/u, '')
  const match = /^(?:修改\s*|(?:edit|modify)\s+)(?:([`"'])([^\r\n]+)\1|([^\s`"']+))$/iu.exec(step ?? '')
  if (!match) return undefined
  const target = match[2] ?? match[3]
  // Do not collapse parent traversal across a possible symlink or turn a directory into a file.
  if (target.split(/[\\/]/u).includes('..') || /[\\/]\.?$/u.test(target)) return undefined
  const local = relativeFile(target, cwd)
  if (!local) return undefined
  const path = normalize(local).split(sep).join('/')
  if (!validPath(path)) return undefined
  if (rows.some(row => row.op === 'ban' && row.name === path)) return path
  // A bare word such as "it" need not be a filename. Require a path or
  // quoted target before inferring a conflict with a single-file limit.
  if (!match[2] && !/[./\\]/u.test(target)) return undefined
  const limits = rows.filter(row => row.op === 'only')
  if (limits.some(row => row.name !== path && row.name.toLowerCase() === path.toLowerCase())) return undefined
  return limits.some(row => row.name !== path) ? path : undefined
}
