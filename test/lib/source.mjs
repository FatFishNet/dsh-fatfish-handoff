// 源码文本断言的小工具。对源码做文本断言前先剥注释，避免「注释里的旧代码」造成
// 假阳性/假阴性（相邻项目踩坑清单的教训）。

/**
 * 去掉 JS 源码里的行注释与块注释，保留字符串/模板/正则字面量的大致内容。
 * 不是完整解析器，但对本仓库的源码风格（注释简单）足够；用于文本断言前清理。
 */
export function stripComments(source) {
  let out = ''
  let i = 0
  const n = source.length
  let quote = null
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\') {
        if (i + 1 < n) {
          out += source[i + 1]
          i += 2
          continue
        }
      } else if (ch === quote) {
        quote = null
      }
      i++
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      out += ch
      i++
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i++
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    out += ch
    i++
  }
  return out
}

export function countOccurrences(text, needle) {
  if (!needle) return 0
  let count = 0
  let index = 0
  for (;;) {
    const found = text.indexOf(needle, index)
    if (found === -1) return count
    count++
    index = found + needle.length
  }
}
