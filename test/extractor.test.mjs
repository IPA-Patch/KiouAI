// Regression tests for docs/extractor.js and scripts/extract-nn.mjs.
//
//   node --test
//   KIOU_BUNDLE_DIR=<dir with old.bundle / new.bundle> node --test
// Fixtures are synthetic: no real weights belong in this repo.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, webcrypto } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const EXTRACTOR = fileURLToPath(new URL('../docs/extractor.js', import.meta.url))
const CLI = fileURLToPath(new URL('../scripts/extract-nn.mjs', import.meta.url))
const load = () => createRequire(import.meta.url)(EXTRACTOR)
const convert = async (buf) => load().convert(buf)

const RECIPE = 'aonly1024_i8_progress8_v1'
const HALFKP = 'HalfKP(Friend)[125388->128x2]'
const NETWORK = 'AffineTransform[1<-32](ClippedReLU[32](AffineTransform[32<-32](ClippedReLU[32](' +
  'AffineTransform[32<-256](InputSlice[256(0:256)])))))'
const HALFKP_BODY = 32109100 // weight bytes after the arch string in the real file
const PROGRESS = 497048
const TENSORS = [
  ['ft_base_weight', 'i8', [2344, 1024], 2400256], ['ft_bias', 'i16', [1024], 2048],
  ['psqt_weight', 'i32', [2344, 8], 75008], ['fc0_weight', 'i8', [8, 32, 1024], 262144],
  ['fc0_bias', 'i32', [8, 32], 1024], ['fc1_weight', 'i8', [8, 32, 64], 16384], ['fc1_bias', 'i32', [8, 32], 1024],
  ['fc2_weight', 'i8', [8, 1, 128], 1024], ['fc2_bias', 'i32', [8, 1], 32]
]
const NNUE_MAGIC = Buffer.from([0x16, 0x2f, 0xf3, 0x7a])

const sha = (b) => createHash('sha256').update(b).digest('hex')
const ints = (width, write) => (v) => {
  const b = Buffer.alloc(width)
  b[write](v)
  return b
}
const le16 = ints(2, 'writeUInt16LE')
const le32 = ints(4, 'writeInt32LE')
const le64 = ints(8, 'writeBigUInt64LE')
const be16 = ints(2, 'writeUInt16BE')
const be32 = ints(4, 'writeUInt32BE')
const be64 = ints(8, 'writeBigUInt64BE')
const cstr = (s) => Buffer.from(`${s}\0`)
const pad16 = (n) => Buffer.alloc((16 - (n % 16)) % 16)

function halfkp({ arch = HALFKP, network = NETWORK, archBytes, archLen, body = HALFKP_BODY } = {}) {
  const a = archBytes ?? Buffer.from(`ModelType=Standard;Features=${arch},Network=${network}`)
  return Buffer.concat([NNUE_MAGIC, le32(0x3e5aa58e), le32(archLen ?? a.length), a, Buffer.alloc(body, 7)])
}

/** `edit` changes the manifest, `patch` the weights before they are hashed. */
function rsnn({ recipe = RECIPE, version = 1, flags = 0, body, patch, edit, raw, lengths } = {}) {
  let end = 0
  const part = (name, length) => ({ name, offset: (end += length) - length, length })
  const tensors = TENSORS.map(([name, dtype, shape, size]) => ({ ...part(name, size), dtype, shape, padding: 0 }))
  const progress = part('kp-progress.bin', PROGRESS)
  body ??= Buffer.alloc(end, 'synthetic')
  patch?.(body)
  const manifest = {
    schema_version: 1, required_features: [],
    evaluation_descriptor: { recipe_id: recipe, feature_schema: { id: 'aonly_shogi', bucket_rule: 'kp_q16_v2' } },
    tensors, auxiliary_artifacts: [progress], payload_digest: sha(body)
  }
  edit?.(manifest)
  const json = raw ?? Buffer.from(JSON.stringify(manifest))
  const [manifestLen, payloadLen] = lengths?.(json.length, body.length) ?? [json.length, body.length]
  const head = [Buffer.from('RSNNPKG\0'), le16(version), le16(flags), le64(BigInt(manifestLen))]
  return Buffer.concat([...head, le64(BigInt(payloadLen)), json, body])
}

/** TextAsset-shaped SerializedFile: junk, m_Script length prefix, payload, junk. */
const asset = (payload, prefix = payload.length) =>
  Buffer.concat([Buffer.alloc(40, 0xaa), le32(prefix), payload, Buffer.alloc(8)])

/** A literal-only LZ4 block, which is valid LZ4 and needs no compressor. */
function lz4Literals(data) {
  const ext = data.length < 15 ? [] : [lz4Extension(data.length - 15)]
  return Buffer.concat([Buffer.from([Math.min(data.length, 15) << 4]), ...ext, data])
}
const lz4Extension = (n) => Buffer.concat([Buffer.alloc(Math.floor(n / 255), 255), Buffer.from([n % 255])])

/** Minimal UnityFS writer. Blocks are { data, kind }; `comp` and `size` override the stored bytes and declared size. */
function unity(blocks, o = {}) {
  const { format = 8, kind = 0, pad = false, extraFlags = 0, signature = 'UnityFS' } = o
  const stored = blocks.map((b) => {
    const k = b.kind ?? 0
    const comp = b.comp ?? (k === 2 || k === 3 ? lz4Literals(b.data) : b.data)
    return { comp, size: b.size ?? b.data.length, kind: k }
  })
  const info = Buffer.concat([
    Buffer.alloc(16),
    be32(o.blockCount ?? stored.length),
    ...stored.flatMap((b) => [be32(b.size), be32(b.comp.length), be16(b.kind)]),
    // node directory: one entry spanning all blocks
    be32(1), be64(0n), be64(BigInt(stored.reduce((n, b) => n + b.size, 0))), be32(4), cstr('CAB-synthetic')
  ])
  const packed = kind === 2 || kind === 3 ? lz4Literals(info) : info
  const head = Buffer.concat([cstr(signature), be32(format), cstr('5.x.x'), cstr('6000.0.58f2')])
  const flags = 0x40 | kind | extraFlags | (pad ? 0x200 : 0)
  const sizes = [be32(o.compressedInfo ?? packed.length), be32(o.uncompressedInfo ?? info.length), be32(flags)]
  const parts = [head, be64(0n), ...sizes]
  const length = () => parts.reduce((n, p) => n + p.length, 0)
  if (format >= 7) parts.push(pad16(length()))
  parts.push(packed)
  if (pad) parts.push(pad16(length()))
  parts.push(...stored.map((b) => b.comp))
  return new Uint8Array(Buffer.concat(parts))
}

const bundleOf = (payload, opts) => unity([{ data: asset(payload) }], opts)

/** Replace the single data block with a hand-written LZ4 stream. */
const badLz4 = (bytes, size = 64) => unity([{ kind: 2, comp: Buffer.from(bytes), size, data: Buffer.alloc(0) }])

/** A deliberate Error, not a crash inside DataView / TypedArray internals. */
const rejectsCleanly = (buf, code) =>
  assert.rejects(convert(buf), (err) => {
    assert.equal(err.name, 'ExtractError', err.stack)
    assert.ok(err.message.length > 0)
    if (code) assert.equal(err.code, code, err.message)
    return true
  })

function assertResult(result, payload, engineAlias) {
  assert.ok(ArrayBuffer.isView(result.payload) && Buffer.from(result.payload).equals(payload), 'payload mismatch')
  assert.equal(result.sha256, sha(payload))
  assert.equal(result.engineAlias, engineAlias)
  assert.equal(result.exact, false)
  assert.equal(typeof result.arch, 'string')
}

const BOTH = [[rsnn(), 'aonly1024'], [halfkp(), 'halfkp128']]

describe('convert(): synthetic bundles', () => {
  const variants = [
    ['format 8, stored', {}, 0],
    ['format 7, stored, 0x200 padding', { format: 7, pad: true }, 0],
    ['format 6, no header alignment', { format: 6 }, 0],
    ['LZ4 info and data', { kind: 2 }, 2],
    ['LZ4HC info and data, padded', { kind: 3, pad: true }, 3]
  ]
  for (const [name, opts, kind] of variants) {
    for (const [payload, alias] of BOTH) {
      test(`${alias}: ${name}`, async () => {
        const result = await convert(unity([{ data: asset(payload), kind }], opts))
        assertResult(result, payload, alias)
        assert.ok(result.arch.includes(alias === 'halfkp128' ? HALFKP : 'aonly'))
        assert.equal(result.bundle.format, opts.format ?? 8)
        assert.equal(result.bundle.unityRevision, '6000.0.58f2')
        assert.equal(result.bundle.blockCount, 1)
      })
    }
  }

  test('payload split across mixed-compression blocks', async () => {
    const payload = rsnn()
    const data = asset(payload)
    const cuts = [[0, 50, 0], [50, 4000, 2], [4000, data.length, 3]]
    const result = await convert(unity(cuts.map(([from, to, kind]) => ({ data: data.subarray(from, to), kind }))))
    assertResult(result, payload, 'aonly1024')
    assert.equal(result.bundle.blockCount, 3)
  })

  test('overlapping LZ4 match is expanded byte-wise', async () => {
    const payload = halfkp()
    const data = asset(payload)
    const cut = data.length - 8 - HALFKP_BODY + 1 // one body byte (7) stays literal
    const head = lz4Literals(data.subarray(0, cut))
    head[0] |= 0x0f // the rest of the body is one match at offset 1, 4 + 15 + extension bytes long
    const match = [Buffer.from([1, 0]), lz4Extension(HALFKP_BODY - 1 - 19)]
    const comp = Buffer.concat([head, ...match, Buffer.from([0x80]), Buffer.alloc(8)])
    assertResult(await convert(unity([{ kind: 2, comp, data }])), payload, 'halfkp128')
  })

  test('accepts a subarray with a non-zero byteOffset without mutating it', async () => {
    const payload = rsnn()
    const inner = bundleOf(payload)
    const outer = new Uint8Array(inner.length + 13)
    outer.set(inner, 13)
    const before = sha(outer)
    assertResult(await convert(outer.subarray(13)), payload, 'aonly1024')
    assert.equal(sha(outer), before)
  })

  test('RSNNPKG wins over a well-formed HalfKP header inside its weights', async () => {
    const decoy = halfkp({ body: 64 })
    const payload = rsnn({ patch: (body) => Buffer.concat([le32(decoy.length), decoy]).copy(body, 32) })
    assertResult(await convert(bundleOf(payload)), payload, 'aonly1024')
  })

  test('a stray HalfKP magic before the real payload is skipped', async () => {
    const payload = halfkp()
    const stray = Buffer.concat([le32(0x7fffffff), NNUE_MAGIC, Buffer.alloc(20)])
    assertResult(await convert(unity([{ data: Buffer.concat([stray, asset(payload)]) }])), payload, 'halfkp128')
  })
})

/** The last weight byte no longer matches payload_digest. */
const badDigest = () => bundleOf(Buffer.concat([rsnn().subarray(0, -1), Buffer.from([0xff])]))
const oob = (key, patch) => rsnn({ edit: (m) => Object.assign(m[key][0], patch) })
const block = (extra) => unity([{ data: asset(rsnn()), ...extra }])

const edited = (edit) => () => bundleOf(rsnn({ edit }))
const noEntries = (m) => Object.assign(m, { tensors: [], auxiliary_artifacts: [] })
const hollowRsnn = () => bundleOf(rsnn({ body: Buffer.alloc(0), edit: noEntries }))
const hollowHalfkp = () => bundleOf(halfkp({ body: 0 }))

const rejected = {
  // well-formed headers of a supported model whose weights are missing or do not fit it
  'incomplete supported models': {
    'HalfKP without weights': hollowHalfkp,
    'HalfKP one byte short': () => bundleOf(halfkp({ body: HALFKP_BODY - 1 })),
    'HalfKP one byte long': () => bundleOf(halfkp({ body: HALFKP_BODY + 1 })),
    'RSNNPKG without tensors or payload': hollowRsnn, 'empty tensor list': edited((m) => (m.tensors = [])),
    'missing tensor': edited((m) => m.tensors.pop()), 'repeated tensor': edited((m) => (m.tensors[8] = m.tensors[7])),
    'extra tensor': edited((m) => m.tensors.push({ ...m.tensors[8], name: 'extra', offset: 0, length: 0 })),
    'wrong shape': edited((m) => (m.tensors[0].shape = [1024, 2344])),
    'wrong dtype': edited((m) => (m.tensors[1].dtype = 'i8')),
    'short tensor': edited((m) => (m.tensors[0].length -= 1)),
    'negative padding': edited((m) => Object.assign(m.tensors[0], { length: 0, padding: -2400256 })),
    'overlapping tensors': edited((m) => (m.tensors[1].offset = 0)),
    'no kp-progress.bin': edited((m) => m.auxiliary_artifacts.pop()),
    'short kp-progress.bin': edited((m) => (m.auxiliary_artifacts[0].length -= 4))
  },
  'unsupported input': {
    'unknown RSNNPKG recipe': () => bundleOf(rsnn({ recipe: 'aonly2048_i8_v9' })),
    'unknown HalfKP arch': () => bundleOf(halfkp({ arch: 'HalfKP(Friend)[125388->256x2]' })),
    'unknown HalfKP hidden layers': () => bundleOf(halfkp({ network: NETWORK.replaceAll('32', '64') })),
    'bundle without an evaluation': () => unity([{ data: Buffer.alloc(256, 0x5a) }])
  },
  'malformed container': {
    empty: () => new Uint8Array(0), 'bare RSNNPKG': () => new Uint8Array(rsnn()),
    'bare HalfKP nn.bin': () => new Uint8Array(halfkp()),
    'wrong signature': () => bundleOf(rsnn(), { signature: 'UnityWeb' }),
    'unterminated C string': () => new Uint8Array(64).fill(0x41),
    'unterminated version string': () => new Uint8Array(Buffer.concat([cstr('UnityFS'), be32(8), Buffer.from('5.x')])),
    'blocksInfoAtEnd': () => bundleOf(rsnn(), { extraFlags: 0x80 }), 'LZMA info': () => bundleOf(rsnn(), { kind: 1 }),
    'LZMA data block': () => block({ kind: 1 }), 'unknown compression': () => block({ kind: 5 }),
    'huge uncompressed info size': () => bundleOf(rsnn(), { kind: 2, uncompressedInfo: 0xffffffff }),
    'info size beyond the file': () => bundleOf(rsnn(), { compressedInfo: 0x7fffffff }),
    'info shorter than its own header': () => bundleOf(rsnn(), { compressedInfo: 12, uncompressedInfo: 12 }),
    'huge block count': () => bundleOf(rsnn(), { blockCount: 0xffffffff }),
    'block count past the table': () => bundleOf(rsnn(), { blockCount: 40 }),
    'huge total block size': () => block({ kind: 2, size: 0xfffffff0 }),
    'stored block size mismatch': () => block({ size: asset(rsnn()).length + 1 })
  },
  'malformed LZ4': {
    'truncated literal length': () => badLz4([0xf0, 0xff]),
    'truncated match length': () => badLz4([0x1f, 0x41, 1, 0, 0xff]), 'truncated offset': () => badLz4([0x10, 0x41, 1]),
    'zero offset': () => badLz4([0x10, 0x41, 0, 0]), 'offset before start': () => badLz4([0x10, 0x41, 2, 0]),
    'literals past input': () => badLz4([0x80, 0x41]), 'literals past output': () => badLz4([0x40, 1, 2, 3, 4], 2),
    'match past output': () => badLz4([0x1f, 0x41, 1, 0, 200], 16),
    'short output': () => block({ kind: 2, size: asset(rsnn()).length + 8 })
  },
  'malformed RSNNPKG': {
    'bad version': () => bundleOf(rsnn({ version: 2 })), 'bad flags': () => bundleOf(rsnn({ flags: 1 })),
    'manifest length too long': () => bundleOf(rsnn({ lengths: (m, p) => [m + 1, p] })),
    'payload length too short': () => bundleOf(rsnn({ lengths: (m, p) => [m, p - 1] })),
    'u64 manifest length': () => bundleOf(rsnn({ lengths: (_, p) => [2n ** 63n, p] })),
    'truncated header': () => bundleOf(rsnn().subarray(0, 20)),
    'invalid JSON': () => bundleOf(rsnn({ raw: Buffer.from('{"schema_version":1,') })),
    'invalid UTF-8': () => bundleOf(rsnn({ raw: Buffer.from([0x22, 0xc3, 0x28, 0x22]) })),
    'null manifest': () => bundleOf(rsnn({ raw: Buffer.from('null') })), 'digest mismatch': badDigest,
    'bad schema version': edited((m) => (m.schema_version = 2)),
    'no descriptor': edited((m) => delete m.evaluation_descriptor), 'no digest': edited((m) => delete m.payload_digest),
    'tensors not an array': edited((m) => (m.tensors = {})),
    'tensor out of range': () => bundleOf(oob('tensors', { length: 1e9 })),
    'negative tensor offset': () => bundleOf(oob('tensors', { offset: -1 })),
    'artifact out of range': () => bundleOf(oob('auxiliary_artifacts', { offset: 3e6 })),
    'length prefix past the data': () => unity([{ data: asset(rsnn(), 0x7ffffff0) }]),
    'negative length prefix': () => unity([{ data: asset(rsnn(), -1) }])
  },
  'malformed HalfKP': {
    'length prefix past the data': () => unity([{ data: asset(halfkp(), 0x7ffffff0) }]),
    'length prefix below header': () => unity([{ data: asset(halfkp(), 8) }]),
    'zero arch length': () => bundleOf(halfkp({ archLen: 0 })), 'huge arch': () => bundleOf(halfkp({ archLen: 1e5 })),
    'non-UTF-8 arch': () => bundleOf(halfkp({ archBytes: Buffer.concat([Buffer.from([0xff]), Buffer.from(HALFKP)]) }))
  }
}

for (const [group, cases] of Object.entries(rejected)) {
  describe(`convert() rejects ${group}`, () => {
    const code = group === 'incomplete supported models' ? 'corrupt' : undefined
    for (const [name, make] of Object.entries(cases)) test(name, () => rejectsCleanly(make(), code))
  })
}

test('convert() rejects truncations of a valid bundle', async () => {
  for (const [payload] of BOTH) {
    const full = unity([{ data: asset(payload), kind: 2 }])
    // every cut through the headers, then samples of the weights
    for (let n = 0; n < full.length; n += n < 1024 ? 1 : 99991) await rejectsCleanly(full.subarray(0, n))
    await rejectsCleanly(full.subarray(0, -1))
  }
})

/** Runs the CLI in a scratch directory so a default nn.bin never hits the repo. */
function runCli(input, check) {
  const dir = mkdtempSync(join(tmpdir(), 'kiou-test-'))
  try {
    const path = typeof input === 'string' ? input : join(dir, 'in.bundle')
    if (typeof input !== 'string') writeFileSync(path, input)
    const out = join(dir, 'out.bin')
    const run = spawnSync(process.execPath, [CLI, path, '-o', out], { cwd: dir, encoding: 'utf8' })
    check(run, out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('CLI: synthetic bundles', () => {
  for (const [payload, alias] of BOTH) {
    test(`exit 0 writes the exact ${alias} payload`, () => {
      runCli(bundleOf(payload), (run, out) => {
        assert.equal(run.status, 0, run.stderr)
        assert.ok(readFileSync(out).equals(payload))
        assert.ok(run.stdout.includes(sha(payload)))
        assert.ok(run.stdout.includes(alias))
      })
    })
  }

  const failures = [
    ['non-UnityFS input', 1, () => Buffer.from('not a bundle')],
    ['digest mismatch', 1, badDigest],
    ['truncated LZ4', 1, () => badLz4([0xf0, 0xff])],
    ['HalfKP without weights', 1, hollowHalfkp], ['RSNNPKG without weights', 1, hollowRsnn],
    ['unknown recipe', 2, () => bundleOf(rsnn({ recipe: 'other_v1' }))],
    ['unknown arch', 2, () => bundleOf(halfkp({ arch: 'HalfKP(Friend)[125388->256x2]' }))]
  ]
  for (const [name, status, make] of failures) {
    test(`exit ${status} on ${name}`, () => {
      runCli(make(), (run, out) => {
        assert.equal(run.status, status, run.stderr || run.stdout)
        assert.ok(!existsSync(out), 'output written for a bad input')
      })
    })
  }
})

/** Evaluates extractor.js as a classic <script>: no module, require or Buffer. */
function loadInBrowser() {
  const context = vm.createContext({ TextDecoder, TextEncoder, crypto: webcrypto, setTimeout, clearTimeout })
  vm.runInContext('globalThis.window = globalThis.self = globalThis', context)
  new vm.Script(readFileSync(EXTRACTOR, 'utf8'), { filename: EXTRACTOR }).runInContext(context)
  return (bytes) => {
    const input = vm.runInContext(`new Uint8Array(${bytes.length})`, context)
    input.set(bytes)
    return context.KiouExtractor.convert(input)
  }
}

describe('browser global', () => {
  test('converts both formats and rejects malformed input', async () => {
    const convertInPage = loadInBrowser()
    for (const [payload, alias] of BOTH) assertResult(await convertInPage(bundleOf(payload)), payload, alias)
    await assert.rejects(convertInPage(new Uint8Array(32)), { name: 'ExtractError' })
  })
})

const DIR = process.env.KIOU_BUNDLE_DIR
const real = (file, engineAlias, size, blocks, arch, sha256) => ({ file, engineAlias, size, blocks, arch, sha256 })
const REAL = [
  real('new.bundle', 'aonly1024', 3262102, 25, /aonly/i,
    '787739972eabb5a1c42c471d178ac0c97b688dce35c72b4291e7e1eeefa9786f'),
  real('old.bundle', 'halfkp128', 32109309, 245, /HalfKP\(Friend\)\[125388->128x2\]/,
    'a81a86090c0604e5f991f0e66df9b7d80469769c7c5214767e0d449daebadfb9')
]

function assertReal(result, want) {
  const { sha256, engineAlias, exact, payload, bundle } = result
  const { file, arch, ...expected } = want
  const actual = { engineAlias, size: payload.length, blocks: bundle.blockCount, sha256 }
  assert.deepEqual(actual, expected)
  assert.equal(sha(Buffer.from(payload)), want.sha256)
  assert.equal(exact, true)
  assert.match(result.arch, arch)
}

describe('real bundles', { skip: DIR ? false : 'KIOU_BUNDLE_DIR is not set' }, () => {
  for (const want of REAL) {
    const path = join(DIR ?? '', want.file)
    const read = () => new Uint8Array(readFileSync(path))
    test(`convert(): ${want.file}`, async () => assertReal(await convert(read()), want))
    test(`browser global: ${want.file}`, async () => assertReal(await loadInBrowser()(read()), want))
    test(`CLI: ${want.file}`, () => {
      runCli(path, (run, out) => {
        assert.equal(run.status, 0, run.stderr)
        assert.equal(sha(readFileSync(out)), want.sha256)
        assert.ok(run.stdout.includes(want.engineAlias))
      })
    })
  }
})
