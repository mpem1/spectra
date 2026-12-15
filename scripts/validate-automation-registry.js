/* eslint-disable */
// One-off registry validator: every AUTOMATABLE_PARAMS entry must point at
// a real numeric field of a real StudioConfig slice. Run: bun scripts/validate-automation-registry.js
const fs = require('fs')
const path = require('path')
const libDir = path.join(__dirname, '..', 'src', 'lib', 'visualizer') + '/'
const types = fs.readFileSync(libDir + 'types.ts', 'utf8')
const auto = fs.readFileSync(libDir + 'look-automation.ts', 'utf8')

// 1. Parse interfaces from types.ts: name -> { field -> declaredType }
const interfaces = {}
const ifaceRe = /export interface (\w+) \{([\s\S]*?)\n\}/g
let m
while ((m = ifaceRe.exec(types)) !== null) {
  const name = m[1]
  const fields = {}
  const body = m[2]
  const fieldRe = /^  (\w+)(\?)?:\s*([^;\n]+)/gm
  let f
  while ((f = fieldRe.exec(body)) !== null) {
    fields[f[1]] = f[3].trim()
  }
  interfaces[name] = fields
}

// 2. StudioConfig top-level slice -> interface type
const sc = interfaces['StudioConfig'] || {}
const sliceType = {}
for (const [k, v] of Object.entries(sc)) sliceType[k] = v.replace(/<.*$/, '').trim()

// 3. Parse the registry: track current d(...) slice, collect p(...) entries
const entries = []
let currentSlice = null
let currentGroup = null
let currentSection = null
for (const line of auto.split('\n')) {
  const dm = line.match(/\.\.\.d\('(\w+)',\s*'([^']+)',\s*'(\w+)'/)
  if (dm) {
    currentSection = dm[1]
    currentGroup = dm[2]
    currentSlice = dm[3]
    continue
  }
  const pm = line.match(/^\s+p\('(\w+)'/)
  if (pm && currentSlice) {
    entries.push({ section: currentSection, group: currentGroup, slice: currentSlice, key: pm[1], line: line.trim().slice(0, 80) })
  }
}

console.log(`registry entries parsed: ${entries.length}`)

// 4. Validate
let errors = 0
const seen = new Map()
const nonNumericHints = /boolean|'|\bstring\b|\bstyle\b|GradientConfig|ColorStop/
for (const e of entries) {
  const id = e.slice + '.' + e.key
  if (seen.has(id)) {
    console.log(`DUP  ${id} (first at entry ${seen.get(id)}, now ${e.line})`)
    errors++
  } else seen.set(id, e.line)

  const ifaceName = sliceType[e.slice]
  if (!ifaceName) {
    console.log(`SLICE MISSING  ${e.slice} is not a StudioConfig field (${e.section}/${e.group} ${e.key})`)
    errors++
    continue
  }
  const iface = interfaces[ifaceName.replace(/\[\]$/, '')]
  if (!iface) {
    console.log(`IFACE MISSING  ${ifaceName} not found in types.ts`)
    errors++
    continue
  }
  const t = iface[e.key]
  if (t === undefined) {
    console.log(`KEY MISSING    ${id} not in ${ifaceName} (${e.section}/${e.group}: ${e.line})`)
    errors++
    continue
  }
  if (nonNumericHints.test(t)) {
    console.log(`NON-NUMERIC    ${id}: ${ifaceName}.${e.key}: ${t}`)
    errors++
  }
}

// 5. d(...) block sanity: current slice reset check — entries outside any d()
console.log(errors === 0 ? 'OK — all registry entries point at real numeric fields' : `FAILED with ${errors} problem(s)`)
