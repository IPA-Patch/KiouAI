// Download links shown by docs/index.html and the Attic version used everywhere.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, test } from 'node:test'
import vm from 'node:vm'

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const { KNOWN } = createRequire(import.meta.url)('../docs/extractor.js')

const RELEASE = 'https://github.com/rshogi/attic/releases/download/v10.0.4/'
const MODELS = [
  ['current', 'aonly1024', 'aonly_1024_i8_progress8'],
  ['legacy', 'halfkp128', 'halfkp128x2_32_32']
]

/** Runs the page's inline script against an inert DOM and returns its globals. */
function loadPage() {
  const element = () => ({ addEventListener() {}, querySelector: element })
  const context = vm.createContext({
    KiouExtractor: { KNOWN },
    document: { getElementById: element, querySelectorAll: () => [] }
  })
  const [, script] = read('docs/index.html').match(/<script>\n([\s\S]*?)<\/script>/)
  new vm.Script(script).runInContext(context)
  return context
}

const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])

describe('download links', () => {
  for (const [generation, alias, xcframework] of MODELS) {
    test(`web result for ${alias} links the ${xcframework} XCFramework`, () => {
      assert.equal(KNOWN[generation].xcframework, xcframework)
      const html = loadPage().downloadLinks(alias)
      const links = hrefs(html)
      assert.ok(links.includes(`${RELEASE}${xcframework}.xcframework.zip`))
      assert.equal(links.filter((url) => url.endsWith('.xcframework.zip')).length, 1)
      assert.ok(links.includes(`${RELEASE}attic-10.0.4-macos-arm64-${alias}.tar.gz`))
      assert.ok(links.includes(`${RELEASE}rshogi-attic-wasm-${alias}-10.0.4.tgz`))
      assert.ok(links.every((url) => url.startsWith(RELEASE)))
      assert.ok(html.includes('exact: "10.0.4"'))
    })

    test(`README links the ${xcframework} XCFramework`, () => {
      assert.ok(read('README.md').includes(`(${RELEASE}${xcframework}.xcframework.zip)`))
    })
  }

  test('no earlier Attic version or -apple tag remains', () => {
    for (const path of ['README.md', 'docs/index.html', 'docs/extractor.js', 'scripts/extract-nn.mjs']) {
      assert.doesNotMatch(read(path), /10\.0\.[0-3](?!\d)|\d-apple/, path)
    }
  })
})
