// KIOU asset bundle -> nn.bin extractor, shared by index.html and the CLI.
// A dependency-free classic script, because ES modules do not load over file://.
// Defines globalThis.KiouExtractor and, under CommonJS, module.exports.
(() => {
  "use strict";

  // Evaluation functions shipped by KIOU so far. engineAlias is the release
  // alias of the rshogi/attic v10.0.4 build that can load the file.
  const KNOWN = Object.freeze({
    current: Object.freeze({
      assets: "asset-10.0 / asset-11.0",
      arch: "aonly1024_i8_progress8_v1",
      size: 3262102, engineAlias: "aonly1024", xcframework: "aonly_1024_i8_progress8",
      sha256: "787739972eabb5a1c42c471d178ac0c97b688dce35c72b4291e7e1eeefa9786f",
    }),
    legacy: Object.freeze({
      assets: "asset-3.0〜9.0",
      arch: "HalfKP(Friend)[125388->128x2]",
      size: 32109309, engineAlias: "halfkp128", xcframework: "halfkp128x2_32_32",
      sha256: "a81a86090c0604e5f991f0e66df9b7d80469769c7c5214767e0d449daebadfb9",
    }),
  });

  // Caps on sizes declared by the (untrusted) input, checked before allocating.
  const MAX_INFO_BYTES = 16 * 1024 * 1024;
  const MAX_BLOCKS = 65_536;
  const MAX_UNPACKED_BYTES = 256 * 1024 * 1024;
  const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
  const MAX_ARCH_BYTES = 4096;

  const UNITYFS_MAGIC = Uint8Array.of(0x55, 0x6e, 0x69, 0x74, 0x79, 0x46, 0x53, 0x00); // "UnityFS\0"
  const RSNNPKG_MAGIC = Uint8Array.of(0x52, 0x53, 0x4e, 0x4e, 0x50, 0x4b, 0x47, 0x00); // "RSNNPKG\0"
  const RSNNPKG_HEADER_BYTES = 28;
  const HALFKP_MAGIC = Uint8Array.of(0x16, 0x2f, 0xf3, 0x7a); // 0x7AF32F16 LE
  const HALFKP_HEADER_BYTES = 12;

  // Hidden layers and weight size (section hashes, biases, weights) of the
  // halfkp128 build. The architecture fixes the size, so any other is damage.
  const HALFKP_NETWORK = "Network=AffineTransform[1<-32](ClippedReLU[32](AffineTransform[32<-32](" +
    "ClippedReLU[32](AffineTransform[32<-256](InputSlice[256(0:256)])))))";
  const HALFKP_WEIGHT_BYTES = 4 + 2 * (128 + 125388 * 128) +
    4 + (4 * 32 + 256 * 32) + (4 * 32 + 32 * 32) + (4 + 32);

  // Contents of an aonly1024_i8_progress8_v1 package: [name, dtype, shape].
  const AONLY_TENSORS = [
    ["ft_base_weight", "i8", [2344, 1024]], ["ft_bias", "i16", [1024]], ["psqt_weight", "i32", [2344, 8]],
    ["fc0_weight", "i8", [8, 32, 1024]], ["fc0_bias", "i32", [8, 32]],
    ["fc1_weight", "i8", [8, 32, 64]], ["fc1_bias", "i32", [8, 32]],
    ["fc2_weight", "i8", [8, 1, 128]], ["fc2_bias", "i32", [8, 1]],
  ];
  const DTYPE_BYTES = { i8: 1, i16: 2, i32: 4 };
  const AONLY_PROGRESS_BYTES = 32 + 124254 * 4; // kp-progress.bin: header + i32 weights

  /** code: "malformed" | "corrupt" | "unsupported" | "environment" */
  class ExtractError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "ExtractError";
      this.code = code;
    }
  }
  const malformed = (message) => new ExtractError("malformed", message);

  const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
  const isSize = (v) => Number.isSafeInteger(v) && v >= 0;

  const matchesAt = (data, magic, at) => magic.every((byte, i) => data[at + i] === byte);

  // --- LZ4 block decompressor ---
  // UnityFS uses raw LZ4 blocks (not the LZ4 frame format). LZ4HC is only a
  // higher-effort encoder - the decoder below handles both.
  function lz4Decompress(src, destSize) {
    if (!isSize(destSize) || destSize > MAX_UNPACKED_BYTES) {
      throw malformed(`LZ4: 展開後サイズが不正です (${destSize})`);
    }
    const dst = new Uint8Array(destSize);
    const sEnd = src.length;
    let s = 0;
    let d = 0;

    // a nibble of 15 continues in the following bytes until one is not 255
    const readLength = (nibble) => {
      let length = nibble;
      for (let n = nibble === 15 ? 255 : 0; n === 255; length += n) {
        if (s >= sEnd) throw malformed("LZ4: 長さフィールドが途中で切れています");
        n = src[s++];
      }
      return length;
    };

    while (s < sEnd) {
      const token = src[s++];

      const litLen = readLength(token >>> 4);
      if (s + litLen > sEnd || d + litLen > destSize) throw malformed("LZ4: リテラルが範囲外です");
      dst.set(src.subarray(s, s + litLen), d);
      s += litLen;
      d += litLen;

      if (s >= sEnd) break; // the final sequence ends after its literals

      if (s + 2 > sEnd) throw malformed("LZ4: マッチオフセットが途中で切れています");
      const offset = src[s] | (src[s + 1] << 8);
      s += 2;
      if (offset === 0 || offset > d) throw malformed("LZ4: マッチオフセットが範囲外です");
      const matchLen = readLength(token & 0x0f) + 4;
      if (d + matchLen > destSize) throw malformed("LZ4: マッチが範囲外です");

      // must be byte-wise: matches are allowed to overlap the write cursor
      let m = d - offset;
      for (let i = 0; i < matchLen; i++) dst[d++] = dst[m++];
    }

    if (d !== destSize) throw malformed(`LZ4: 展開後サイズが一致しません (期待 ${destSize} / 実際 ${d})`);
    return dst;
  }

  // --- UnityFS container ---
  /** Bounds-checked big-endian reader. */
  function createReader(buf) {
    const view = viewOf(buf);
    let p = 0;
    const take = (n) => {
      if (p + n > buf.length) throw malformed("ファイルが途中で切れているか、破損しています");
      const at = p;
      p += n;
      return at;
    };
    return {
      get remaining() { return buf.length - p; },
      skip(n) { take(n); },
      u16() { return view.getUint16(take(2), false); },
      u32() { return view.getUint32(take(4), false); },
      bytes(n) { const at = take(n); return buf.subarray(at, at + n); },
      cstr() {
        const end = buf.indexOf(0, p);
        if (end === -1) throw malformed("ヘッダの文字列が終端されていません");
        const at = take(end - p + 1);
        return new TextDecoder().decode(buf.subarray(at, end));
      },
      align(n) { take((n - (p % n)) % n); },
    };
  }

  function decompressBlock(chunk, uncompressedSize, flags) {
    const kind = flags & 0x3f;
    if (kind === 0) {
      if (chunk.length !== uncompressedSize) throw malformed("無圧縮ブロックのサイズが一致しません");
      return chunk;
    }
    if (kind === 2 || kind === 3) return lz4Decompress(chunk, uncompressedSize);
    throw malformed(`未対応の圧縮形式です: ${kind === 1 ? "LZMA" : kind}`);
  }

  /** Unwrap a UnityFS bundle into its concatenated SerializedFile payload. */
  function unpackUnityFS(buf) {
    if (buf.length === 0) throw malformed("ファイルが空です");
    if (matchesAt(buf, RSNNPKG_MAGIC, 0) || matchesAt(buf, HALFKP_MAGIC, 0)) {
      throw malformed("取り出し済みの nn.bin のようです。変換前の .bundle ファイルを指定してください");
    }
    if (!matchesAt(buf, UNITYFS_MAGIC, 0)) throw malformed("UnityFS 形式の .bundle ではありません");

    const r = createReader(buf);
    r.skip(UNITYFS_MAGIC.length);
    const format = r.u32();
    const unityVersion = r.cstr();
    const unityRevision = r.cstr();
    r.skip(8); // total bundle size
    const compressedInfoSize = r.u32();
    const uncompressedInfoSize = r.u32();
    const flags = r.u32();

    if (flags & 0x80) throw malformed("blocksInfoAtEnd 付きのバンドルには未対応です");
    if (uncompressedInfoSize > MAX_INFO_BYTES) throw malformed("ブロック情報が大きすぎます");

    // format 7+ pads the header out to a 16-byte boundary
    if (format >= 7) r.align(16);

    const info = decompressBlock(r.bytes(compressedInfoSize), uncompressedInfoSize, flags);

    // ...and 0x200 pads again, this time in front of the data blocks
    if (flags & 0x200) r.align(16);

    const ir = createReader(info);
    ir.skip(16); // uncompressedDataHash
    const blockCount = ir.u32();
    if (blockCount > MAX_BLOCKS) throw malformed(`ブロック数が多すぎます (${blockCount})`);

    const blocks = [];
    let total = 0;
    let compressedTotal = 0;
    for (let i = 0; i < blockCount; i++) {
      const block = { uncompressedSize: ir.u32(), compressedSize: ir.u32(), flags: ir.u16() };
      blocks.push(block);
      total += block.uncompressedSize;
      compressedTotal += block.compressedSize;
    }
    if (total > MAX_UNPACKED_BYTES) throw malformed("展開後のサイズが大きすぎます");
    if (compressedTotal > r.remaining) throw malformed("ファイルが途中で切れているか、破損しています");

    const data = new Uint8Array(total);
    let o = 0;
    for (const b of blocks) {
      data.set(decompressBlock(r.bytes(b.compressedSize), b.uncompressedSize, b.flags), o);
      o += b.uncompressedSize;
    }

    return { data, format, unityVersion, unityRevision, blockCount };
  }

  // --- Evaluation payload detection ---
  /** Yield each TextAsset.m_Script candidate starting with magic (null = bad length prefix). */
  function* scriptsStartingWith(data, magic, minLength) {
    const view = viewOf(data);
    for (let i = data.indexOf(magic[0], 4); i !== -1; i = data.indexOf(magic[0], i + 1)) {
      if (!matchesAt(data, magic, i)) continue;
      const length = view.getInt32(i - 4, true); // m_Script length prefix
      const ok = length >= minLength && i + length <= data.length;
      yield { offset: i, payload: ok ? data.subarray(i, i + length) : null };
    }
  }

  function parseManifest(bytes, payloadLength) {
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw malformed("RSNNPKG: マニフェストを解釈できません");
    }
    if (!isObject(manifest) || manifest.schema_version !== 1) {
      throw malformed("RSNNPKG: 未対応のマニフェストです");
    }
    const recipeId = manifest.evaluation_descriptor?.recipe_id;
    if (typeof recipeId !== "string" || recipeId === "") throw malformed("RSNNPKG: recipe_id がありません");
    if (typeof manifest.payload_digest !== "string" || !/^[0-9a-f]{64}$/.test(manifest.payload_digest)) {
      throw malformed("RSNNPKG: payload_digest が不正です");
    }
    for (const key of ["tensors", "auxiliary_artifacts"]) {
      const inRange = (e) =>
        isObject(e) && isSize(e.offset) && isSize(e.length) && e.offset + e.length <= payloadLength;
      if (!Array.isArray(manifest[key]) || !manifest[key].every(inRange)) {
        throw malformed(`RSNNPKG: ${key} が不正です`);
      }
    }
    return manifest;
  }

  /** Header: magic(8) version(u16) flags(u16) manifestLength(u64) payloadLength(u64), all LE. */
  function parseRsnnpkg(payload, offset) {
    const view = viewOf(payload);
    const containerVersion = view.getUint16(8, true);
    if (containerVersion !== 1) throw malformed(`RSNNPKG: 未対応のバージョンです (${containerVersion})`);
    if (view.getUint16(10, true) !== 0) throw malformed("RSNNPKG: 未対応のフラグです");
    const manifestLength = view.getBigUint64(12, true);
    const payloadLength = view.getBigUint64(20, true);
    if (manifestLength > BigInt(MAX_MANIFEST_BYTES)) throw malformed("RSNNPKG: マニフェストが大きすぎます");
    if (BigInt(RSNNPKG_HEADER_BYTES) + manifestLength + payloadLength !== BigInt(payload.length)) {
      throw malformed("RSNNPKG: 長さがヘッダと一致しません");
    }

    const payloadOffset = RSNNPKG_HEADER_BYTES + Number(manifestLength);
    const manifest = parseManifest(payload.subarray(RSNNPKG_HEADER_BYTES, payloadOffset), Number(payloadLength));
    const recipeId = manifest.evaluation_descriptor.recipe_id;
    const schema = manifest.evaluation_descriptor.feature_schema;
    const details = [schema?.id, schema?.bucket_rule].filter((v) => v && typeof v === "string").join(", ");
    // features this format version does not know about: no engine can load it
    const requiredFeatures = manifest.required_features ?? [];
    if (!Array.isArray(requiredFeatures)) throw malformed("RSNNPKG: required_features が不正です");
    return {
      format: "rsnnpkg", payload, offset,
      arch: details ? `${recipeId} (${details})` : recipeId,
      recipeId, requiredFeatures, tensors: manifest.tensors, artifacts: manifest.auxiliary_artifacts,
      payloadDigest: manifest.payload_digest, payloadOffset,
    };
  }

  /** Header: magic(4) + hash(4) + archStringLength(4) + arch string. Null when it is not one. */
  function parseHalfkp(payload, offset) {
    const archLength = viewOf(payload).getUint32(8, true);
    const weightBytes = payload.length - HALFKP_HEADER_BYTES - archLength;
    if (archLength === 0 || archLength > MAX_ARCH_BYTES || weightBytes < 0) return null;
    let arch;
    try {
      const bytes = payload.subarray(HALFKP_HEADER_BYTES, HALFKP_HEADER_BYTES + archLength);
      arch = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
    if (/\p{Cc}/u.test(arch)) return null;
    return { format: "halfkp", payload, offset, arch, weightBytes };
  }

  /** Locate the evaluation function inside the unpacked bundle data. */
  function findEval(data) {
    // RSNNPKG goes first: its weights may contain the 4-byte legacy magic by
    // chance. For the same reason a broken package never falls through.
    let failure = null;
    for (const { payload, offset } of scriptsStartingWith(data, RSNNPKG_MAGIC, RSNNPKG_HEADER_BYTES)) {
      try {
        if (!payload) throw malformed("RSNNPKG: TextAsset の長さが不正です");
        return parseRsnnpkg(payload, offset);
      } catch (err) {
        if (!(err instanceof ExtractError)) throw err;
        failure ??= err;
      }
    }
    if (failure) throw failure;

    for (const { payload, offset } of scriptsStartingWith(data, HALFKP_MAGIC, HALFKP_HEADER_BYTES)) {
      const found = payload && parseHalfkp(payload, offset);
      if (found) return found;
    }

    throw malformed("評価関数が見つかりません。rshogi_nn 以外のバンドル (policy / sunfish4 など) ではありませんか?");
  }

  function extractBundle(buf) {
    const bundle = unpackUnityFS(buf);
    return { bundle, found: findEval(bundle.data) };
  }

  // --- Classification ---
  /** Whether the package holds every tensor the recipe calls for, and nothing else. */
  function hasAonlyGeometry({ tensors, artifacts }) {
    const isPresent = ([name, dtype, shape]) => {
      const bytes = shape.reduce((a, b) => a * b, DTYPE_BYTES[dtype]);
      return tensors.some((t) => t.name === name && t.dtype === dtype &&
        JSON.stringify(t.shape) === JSON.stringify(shape) &&
        t.length >= bytes && t.length === bytes + (t.padding ?? 0));
    };
    // equal counts and all names present: no duplicates or extras either
    if (tensors.length !== AONLY_TENSORS.length || !AONLY_TENSORS.every(isPresent)) return false;
    if (artifacts.length !== 1 || artifacts[0].name !== "kp-progress.bin" ||
        artifacts[0].length !== AONLY_PROGRESS_BYTES) return false;
    const entries = [...tensors, ...artifacts].sort((a, b) => a.offset - b.offset);
    return entries.every((e, i) => i === 0 || entries[i - 1].offset + entries[i - 1].length <= e.offset);
  }

  /** Decide which engine build, if any, can load the extracted file. */
  function classifyEval(found, sha256, payloadDigestOk) {
    const result = (status, engineAlias, label, detail) => ({
      status, engineAlias, label, detail,
      compatible: engineAlias !== null, exact: status.startsWith("exact_"),
    });
    const corrupt = (reason) =>
      result("corrupt", null, "評価関数が破損しています", `${reason}。ダウンロードし直してください。`);

    const isCurrent = found.format === "rsnnpkg";
    if (isCurrent && payloadDigestOk === false) return corrupt("payload_digest が一致しません");

    const generation = isCurrent ? "current" : "legacy";
    const known = KNOWN[generation];
    if (found.payload.length === known.size && sha256 === known.sha256) {
      return result(`exact_${generation}`, known.engineAlias, `既知の評価関数 (${known.assets}) と一致しました`, "");
    }
    const supported = isCurrent
      ? found.recipeId === known.arch && found.requiredFeatures.length === 0
      : found.arch.includes(known.arch) && found.arch.includes(HALFKP_NETWORK);
    if (!supported) {
      return result("unsupported", null, "未対応のネットワーク構成です", `対応するエンジンがありません: ${found.arch}`);
    }
    const complete = isCurrent ? hasAonlyGeometry(found) : found.weightBytes === HALFKP_WEIGHT_BYTES;
    if (!complete) return corrupt("重みデータの構成がネットワークと一致しません");
    return result(`compatible_${generation}`, known.engineAlias, "取り出しました",
      "既知のハッシュとは一致しません。評価関数が更新された可能性があります。");
  }

  async function sha256Hex(bytes) {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) {
      throw new ExtractError("environment", "この環境では SHA-256 を計算できません。HTTPS で開き直してください");
    }
    const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /** Convert a .bundle into nn.bin. Rejects with an ExtractError unless a known engine can load it. */
  async function convert(buf) {
    // a tag check rather than instanceof, so arrays from other realms work
    if (Object.prototype.toString.call(buf) !== "[object Uint8Array]") {
      throw malformed("入力は Uint8Array である必要があります");
    }
    const { bundle: { data, ...metadata }, found } = extractBundle(buf);

    const sha256 = await sha256Hex(found.payload);
    const payloadDigestOk = found.format !== "rsnnpkg" ||
      (await sha256Hex(found.payload.subarray(found.payloadOffset))) === found.payloadDigest;

    const verdict = classifyEval(found, sha256, payloadDigestOk);
    if (!verdict.compatible) throw new ExtractError(verdict.status, `${verdict.label}。${verdict.detail}`);
    return { payload: found.payload, sha256, format: found.format, arch: found.arch, bundle: metadata, ...verdict };
  }

  const api = Object.freeze({
    KNOWN, ExtractError, lz4Decompress, unpackUnityFS, findEval, extractBundle, classifyEval, convert,
  });
  globalThis.KiouExtractor = api;
  if (typeof module === "object" && module?.exports) module.exports = api;
})();
