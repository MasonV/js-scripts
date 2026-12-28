import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const ROOT = process.cwd()
const SKIP_DIRS = new Set([
  '.git',
  '.claude',
  '.autodev',
  'archive',
  'node_modules',
  'diagnostics',
])

export const COMPARED_KEYS = [
  'name',
  'namespace',
  'version',
  'description',
  'match',
  'include',
  'homepageURL',
  'supportURL',
  'updateURL',
  'downloadURL',
  'grant',
  'connect',
  'run-at',
  'noframes',
]

function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const abs = path.join(dir, entry.name)
    const rel = path.relative(ROOT, abs)

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      if (entry.name.endsWith('.dev.resources') || entry.name.endsWith('.dev.res')) continue
      files.push(...walk(abs))
      continue
    }

    if (entry.isFile() && (entry.name.endsWith('.user.js') || entry.name.endsWith('.meta.js'))) {
      files.push(rel)
    }
  }

  return files
}

export function parseUserscriptHeaderText(text) {
  const block = text.match(/\/\/ ==UserScript==([\s\S]*?)\/\/ ==\/UserScript==/)
  if (!block) {
    return { meta: {}, text, error: 'missing userscript metadata block' }
  }

  const meta = {}
  for (const line of block[1].split(/\r?\n/)) {
    const match = line.match(/^\s*\/\/\s+@(\S+)(?:\s+(.*))?$/)
    if (!match) continue
    const [, key, value = ''] = match
    if (!meta[key]) meta[key] = []
    meta[key].push(value.trim())
  }

  return { meta, text, error: null }
}

function parseUserscriptHeader(file) {
  return parseUserscriptHeaderText(fs.readFileSync(path.join(ROOT, file), 'utf8'))
}

function groupedScripts(files) {
  const groups = new Map()

  for (const file of files) {
    const kind = file.endsWith('.user.js') ? 'user' : 'meta'
    const base = path.basename(file).replace(/\.(user|meta)\.js$/, '')
    const key = path.join(path.dirname(file), base)

    if (!groups.has(key)) groups.set(key, {})
    groups.get(key)[kind] = file
  }

  return [...groups.entries()]
}

function values(meta, key) {
  return meta[key] || []
}

export function sameValues(left, right, key) {
  return JSON.stringify(values(left, key)) === JSON.stringify(values(right, key))
}

function literalScriptVersion(text) {
  return /\bSCRIPT_VERSION\s*=\s*['"][^'"]+['"]/.test(text)
}

function usesGmInfoVersion(text) {
  return /\bGM_info\.script\.version\b/.test(text)
}

// The update check is mandatory (see CLAUDE.md). Declaring it isn't enough —
// yourtube shipped for several versions with the constants but no call.
function definesUpdateCheck(text) {
  return /\bfunction checkForUpdate\s*\(/.test(text)
}

function callsUpdateCheck(text) {
  return /^[^\S\n]*checkForUpdate\(\)/m.test(text)
}

function hasUpdateCheckMarkers(text) {
  return text.includes('// <update-check>') && text.includes('// </update-check>')
}

// Everything after the metadata block — where a granted API has to be used.
function scriptBody(text) {
  const end = text.indexOf('// ==/UserScript==')
  return end === -1 ? text : text.slice(end)
}

// Any GM_* identifier in the body needs a matching @grant, except GM_info
// (built in, no grant required). unsafeWindow shares the same grant gate.
const GRANT_EXEMPT_APIS = new Set(['GM_info'])
const GRANT_API_IDENTIFIER = /(?<![\w$])(?:GM_[A-Za-z]+|unsafeWindow)(?![\w$])/g

const REGEX_PREFIX_KEYWORDS = new Set([
  'await',
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])

// Grant names in comments must not count as usage. This scanner keeps quoted
// strings and regex literals intact, including URLs and escaped regex slashes,
// while replacing comments with whitespace so adjacent tokens stay separate.
// With `maskLiterals`, string/regex contents are also blanked so names that
// only appear inside strings don't look like API calls. Template `${}`
// expressions stay code in both modes.
function scanSource(source, maskLiterals) {
  let result = ''
  let i = 0
  let canStartRegex = true
  let inTemplate = false
  const templateExprDepths = []

  const keep = text => (maskLiterals ? text.replace(/[^\n]/g, ' ') : text)

  while (i < source.length) {
    const ch = source[i]

    if (inTemplate) {
      if (ch === '\\') {
        const end = Math.min(source.length, i + 2)
        result += keep(source.slice(i, end))
        i = end
        continue
      }
      if (ch === '`') {
        result += '`'
        i++
        inTemplate = false
        canStartRegex = false
        continue
      }
      if (ch === '$' && source[i + 1] === '{') {
        result += '${'
        i += 2
        inTemplate = false
        templateExprDepths.push(0)
        canStartRegex = true
        continue
      }
      result += keep(ch)
      i++
      continue
    }

    const next = source[i + 1]

    if (ch === '/' && next === '/') {
      i += 2
      while (i < source.length && source[i] !== '\n') i++
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      let preservedNewline = false
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') {
          result += '\n'
          preservedNewline = true
        }
        i++
      }
      i = Math.min(source.length, i + 2)
      if (!preservedNewline) result += ' '
      continue
    }

    if (ch === "'" || ch === '"') {
      const quote = ch
      const start = i++
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === quote) {
          i++
          break
        }
        i++
      }
      result += keep(source.slice(start, i))
      canStartRegex = false
      continue
    }

    if (ch === '`') {
      result += '`'
      i++
      inTemplate = true
      canStartRegex = false
      continue
    }

    if (ch === '/' && canStartRegex) {
      const start = i++
      let inCharacterClass = false
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2
          continue
        }
        if (source[i] === '[') {
          inCharacterClass = true
        } else if (source[i] === ']') {
          inCharacterClass = false
        } else if (source[i] === '/' && !inCharacterClass) {
          i++
          while (i < source.length && /[a-z]/i.test(source[i])) i++
          break
        }
        i++
      }
      result += keep(source.slice(start, i))
      canStartRegex = false
      continue
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const start = i++
      while (i < source.length && /[\w$]/.test(source[i])) i++
      const word = source.slice(start, i)
      result += word
      canStartRegex = REGEX_PREFIX_KEYWORDS.has(word)
      continue
    }

    if (/[0-9]/.test(ch)) {
      const start = i++
      while (i < source.length && /[\w.]/.test(source[i])) i++
      result += source.slice(start, i)
      canStartRegex = false
      continue
    }

    if ((ch === '+' || ch === '-') && next === ch) {
      result += ch + next
      i += 2
      canStartRegex = false
      continue
    }

    if (ch === '{' && templateExprDepths.length) {
      templateExprDepths[templateExprDepths.length - 1]++
    }

    if (ch === '}') {
      if (templateExprDepths.length) {
        const top = templateExprDepths.length - 1
        if (templateExprDepths[top] === 0) {
          templateExprDepths.pop()
          inTemplate = true
          result += '}'
          i++
          canStartRegex = false
          continue
        }
        templateExprDepths[top]--
      }
      canStartRegex = false
    } else if (ch === ')' || ch === ']') {
      canStartRegex = false
    } else if (!/\s/.test(ch)) {
      canStartRegex = true
    }

    result += ch
    i++
  }

  return result
}

export function stripComments(source) {
  return scanSource(source, false)
}

// Comment-free and literal-free projection: only real code remains.
function codeOnly(source) {
  return scanSource(source, true)
}

export function checkGrants(grants, body) {
  const errors = []
  const code = codeOnly(body)

  for (const grant of grants) {
    if (grant === 'none') continue
    if (!new RegExp(`\\b${grant}\\b`).test(code)) {
      errors.push(`@grant ${grant} is never used`)
    }
  }

  const reported = new Set()
  for (const [api] of code.matchAll(GRANT_API_IDENTIFIER)) {
    if (GRANT_EXEMPT_APIS.has(api) || reported.has(api)) continue
    reported.add(api)
    if (!grants.includes(api)) {
      errors.push(`${api} is used in script body but missing // @grant ${api}`)
    }
  }

  return errors
}

export function main() {
  let errors = 0
  let warnings = 0

  for (const [group, files] of groupedScripts(walk(ROOT))) {
    const groupErrors = []
    const groupWarnings = []

    if (!files.user) groupErrors.push('missing .user.js')
    if (!files.meta) groupErrors.push('missing .meta.js')

    if (files.user && files.meta) {
      const user = parseUserscriptHeader(files.user)
      const meta = parseUserscriptHeader(files.meta)

      if (user.error) groupErrors.push(`${files.user}: ${user.error}`)
      if (meta.error) groupErrors.push(`${files.meta}: ${meta.error}`)

      if (!user.error && !meta.error) {
        for (const key of COMPARED_KEYS) {
          if (!sameValues(user.meta, meta.meta, key)) {
            groupErrors.push(`@${key} differs between .user.js and .meta.js`)
          }
        }

        if (literalScriptVersion(user.text)) {
          groupErrors.push('SCRIPT_VERSION should read GM_info.script.version instead of a literal version')
        }
        if (!usesGmInfoVersion(user.text)) {
          groupErrors.push('SCRIPT_VERSION should use GM_info.script.version')
        }

        const updateUrl = values(user.meta, 'updateURL')[0] || ''
        const downloadUrl = values(user.meta, 'downloadURL')[0] || ''
        const scriptDir = path.basename(path.dirname(files.user))
        const rawBase = `https://raw.githubusercontent.com/MasonV/js-scripts/main/${scriptDir}/${scriptDir}`
        const namespace = values(user.meta, 'namespace')[0] || ''
        if (namespace !== scriptDir) groupErrors.push(`@namespace should equal directory name (${scriptDir})`)
        if (updateUrl !== `${rawBase}.meta.js`) groupErrors.push(`@updateURL should be ${rawBase}.meta.js`)
        if (downloadUrl !== `${rawBase}.user.js`) groupErrors.push(`@downloadURL should be ${rawBase}.user.js`)

        if (!hasUpdateCheckMarkers(user.text)) {
          groupErrors.push('missing // <update-check> … // </update-check> region (run: node tools/sync-blocks.mjs)')
        }
        if (!definesUpdateCheck(user.text)) groupErrors.push('no checkForUpdate() defined')
        if (!callsUpdateCheck(user.text)) groupErrors.push('checkForUpdate() is defined but never called')

        const grants = values(user.meta, 'grant')
        const body = scriptBody(user.text)

        if (grants.includes('GM_xmlhttpRequest') && !values(user.meta, 'connect').includes('raw.githubusercontent.com')) {
          groupErrors.push('@grant GM_xmlhttpRequest requires @connect raw.githubusercontent.com')
        }

        groupErrors.push(...checkGrants(grants, body))
      }
    }

    if (groupErrors.length || groupWarnings.length) {
      console.log(`\n${group}`)
      for (const message of groupErrors) console.log(`  error: ${message}`)
      for (const message of groupWarnings) console.log(`  warn:  ${message}`)
    }

    errors += groupErrors.length
    warnings += groupWarnings.length
  }

  // Generated regions (update-check and the opt-in shared blocks) are owned by
  // sync-blocks.mjs, so ask it whether any file has drifted from its template.
  const sync = spawnSync(process.execPath, [path.join('tools', 'sync-blocks.mjs'), '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
  })

  if (sync.status !== 0) {
    console.log(`\ngenerated blocks out of sync (run: node tools/sync-blocks.mjs):`)
    console.log(sync.stdout.trimEnd())
    errors++
  }

  if (errors || warnings) {
    console.log(`\nMetadata check: ${errors} error(s), ${warnings} warning(s)`)
  } else {
    console.log('Metadata check: ok')
  }

  if (errors) process.exit(1)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
