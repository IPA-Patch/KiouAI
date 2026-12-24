#!/usr/bin/env node
// Extract the evaluation function (nn.bin) from a KIOU asset bundle.
//
//   node scripts/extract-nn.mjs <bundle> [-o nn.bin]
//
// Exit codes: 0 = extracted, 1 = usage / IO / malformed or corrupt input,
// 2 = unsupported network. Nothing is written unless the exit code is 0.
//
// All parsing lives in docs/extractor.js, which the browser version shares.

import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { parseArgs } from "node:util";

const { convert } = createRequire(import.meta.url)("../docs/extractor.js");

const USAGE = `使い方: node ${basename(process.argv[1])} <bundle> [-o nn.bin]`;

function parseCommandLine() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        output: { type: "string", short: "o", default: "nn.bin" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
    if (values.help) return { help: true };
    if (positionals.length !== 1 || !values.output) return null;
    return { input: positionals[0], output: values.output };
  } catch {
    return null; // unknown option or missing value
  }
}

async function main() {
  const options = parseCommandLine();
  if (!options) {
    console.error(USAGE);
    return 1;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }

  const result = await convert(new Uint8Array(await readFile(options.input)));
  await writeFile(options.output, result.payload);

  const { bundle } = result;
  console.log(`unity    : ${bundle.unityRevision} (format ${bundle.format}, ${bundle.blockCount} blocks)`);
  console.log(`format   : ${result.format}`);
  console.log(`arch     : ${result.arch}`);
  console.log(`engine   : rshogi/attic v10.0.4 ${result.engineAlias}`);
  console.log(`size     : ${result.payload.length.toLocaleString("en-US")} バイト`);
  console.log(`sha256   : ${result.sha256}`);
  console.log(`output   : ${options.output}`);
  console.log(`\n✓ ${result.label}`);
  if (result.detail) console.log(`  ${result.detail}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`エラー: ${err.message}`);
  process.exitCode = err.code === "unsupported" ? 2 : 1;
}
