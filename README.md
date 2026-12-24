<h1 align="center">KiouAI</h1>

<p align="center">
  <em>棋桜 (KIOU) の配信アセットから評価関数を抽出するツールと、対応エンジンの入手方法を提供するリポジトリ。</em>
</p>

<p align="center">
  <img alt="eval" src="https://img.shields.io/badge/eval-aonly1024%20%2F%20halfkp128-2f80ed?style=flat-square" />
  <img alt="engine" src="https://img.shields.io/badge/engine-Attic%20v10.0.4-ff66a3?style=flat-square" />
  <img alt="protocol" src="https://img.shields.io/badge/protocol-USI-555?style=flat-square" />
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%20%2F%20macOS%20%2F%20Linux%20%2F%20WASM-blue?style=flat-square" />
  <img alt="license" src="https://img.shields.io/badge/license-MIT-1f9d55?style=flat-square" />
</p>

---

このリポジトリは、

- **棋桜 (KIOU) のアプリ内で使われている評価関数を取り出すブラウザツール**と、
- **その評価関数を読み込める将棋エンジン [rshogi/attic](https://github.com/rshogi/attic) v10.0.4 への案内**

を提供します。将棋所 / ShogiGUI / ShogiHome などの USI 対応 GUI から、棋桜と同じ評価関数で検討できるようになります。

**棋桜 (KIOU)** は株式会社ネコノメによるオンライン将棋対戦アプリです
([App Store](https://apps.apple.com/jp/app/%E6%A3%8B%E6%A1%9C/id6755948307))。
アプリには **rshogi-nnue** (Rust 実装の NNUE エンジン) が内蔵されています。

配信されている評価関数には次の 2 世代があり、このリポジトリは両方に対応します。

| | 現行モデル | 旧モデル |
|---|---|---|
| 配信カタログ | `asset-10.0` / `asset-11.0` | `asset-3.0`〜`asset-9.0` |
| 形式 | `RSNNPKG` v1 | NNUE (`0x7AF32F16`) |
| 構成 | `aonly1024_i8_progress8_v1` | `halfkp_128x2-32-32` |
| 対応する Attic のビルド | **`aonly1024`** | **`halfkp128`** |

> [!IMPORTANT]
> **評価関数 (`nn.bin`) そのものはこのリポジトリでは配布しません。**
> 学習済み重みの権利は株式会社ネコノメに帰属します。利用者は公式の配信 CDN から `.bundle` を直接ダウンロードし、
> 手元のブラウザ内で変換してください。変換ツールは完全にクライアントサイドで動作し、ファイルはどこにも送信されません。
> 取り出した評価関数の再配布はしないでください。

> [!NOTE]
> **この評価関数が使われるのは、対局後に解析ボタンを押したときの検討処理です。**
> 対局中に表示される形勢グラフはサーバー側で計算されており、そちらが同じ評価関数を使っているとは限りません。
> 端末内の評価関数で再現できるのは解析結果の側であって、グラフの数値や対局相手の思考ではありません。
> 詳しくは[エンジンについて](#エンジンについて)を参照してください。

## 手順

### 1. 配信アセットをダウンロードする

評価関数は棋桜の公式アセット配信 CDN から誰でも取得できます。通常は現行モデルを直接ダウンロードしてください (約 3.0 MiB)。

```sh
curl -O https://t4-asset.neconome-storage.uk/production/asset-11.0/iOS/8a681cb47ff5f4560176cd0c935f4e1d.bundle
```

旧モデルが必要な場合はこちらです (約 19.4 MiB)。

```sh
curl -O https://t4-asset.neconome-storage.uk/production/asset-3.0/iOS/1cef6109d3ae10e89f6a7c210e2413d5.bundle
```

どちらも YooAsset の `remote_assets__project__game_aiparam_rshogi_nn.bundle` に対応するファイルです。
URL が 404 になった場合は[アセット URL の調べ方](#アセット-url-の調べ方)を参照してください。

### 2. ブラウザで `nn.bin` に変換する

**<https://ipa-patch.github.io/KiouAI/>** を開き、ダウンロードした `.bundle` をドラッグ&ドロップします。
現行モデルか旧モデルかは自動で判別されます。インストールするものはありません。

処理はすべてブラウザ内で完結します (サーバーへのアップロードはありません)。
`docs/index.html` を `file://` で開いても動作します (同じディレクトリの `extractor.js` を読み込みます)。

> [!NOTE]
> 配信 CDN は CORS ヘッダ (`Access-Control-Allow-Origin`) を返さないため、
> ツール側から URL を直接 fetch することはできません。ダウンロードは手動でお願いします。

コマンドラインで済ませたい場合は、同じ抽出処理を使う Node スクリプトも用意しています (依存パッケージなし / Node 20 以降)。

```sh
node scripts/extract-nn.mjs 8a681cb47ff5f4560176cd0c935f4e1d.bundle -o nn.bin
```

### 3. エンジン (Attic v10.0.4) を入手する

[rshogi/attic v10.0.4](https://github.com/rshogi/attic/releases/tag/v10.0.4) から、取り出した評価関数に合うビルドをダウンロードします。
このリポジトリではエンジンをビルドも配布もしていません。

| モデル | 種類 (Cargo feature) | ネイティブ版 | WASM 版 (ブラウザ / Node.js) |
|---|---|---|---|
| 現行 | `aonly1024` (`aonly_1024_i8_progress8`) | `attic-10.0.4-<platform>-aonly1024.tar.gz` | `rshogi-attic-wasm-aonly1024-10.0.4.tgz` |
| 旧 | `halfkp128` (`nnue_halfkp_128x2_32_32`) | `attic-10.0.4-<platform>-halfkp128.tar.gz` | `rshogi-attic-wasm-halfkp128-10.0.4.tgz` |

`<platform>` は次のいずれかです。

| `<platform>` | 対象 |
|---|---|
| `windows-amd64` / `windows-arm64` | Windows |
| `macos-arm64` / `macos-amd64` | macOS (Apple silicon / Intel) |
| `linux-amd64` / `linux-arm64` | Linux (glibc 2.35 以降) |

- `amd64` 版には AVX2 に対応した CPU が必要です。
- `arm64` の `halfkp128` はスカラー演算で動くため低速です。
- **`aonly1024` と `halfkp128` のビルドに互換性はありません。** 水匠 / elmo など他の評価関数も読み込めません。
- WASM 版をブラウザで使う場合は `SharedArrayBuffer` が必要なため、COOP `same-origin` と COEP `require-corp` を付けて配信してください。

旧モデルに限っては、[shielune/YaneuraOu v9.60.0](https://github.com/shielune/YaneuraOu/releases/tag/v9.60.0) の
`halfkp128` 系アセットも引き続き利用できます。

#### Apple (iOS / iOS Simulator) アプリ向け

iOS 18 以降の arm64 実機 / arm64 シミュレータ向けに、同じ v10.0.4 リリースで XCFramework を配布しています。
新旧どちらのモデルにも対応します。評価関数は含まれません。

| モデル | XCFramework / SwiftPM プロダクト名 (直接ダウンロード) |
|---|---|
| 現行 | [`aonly_1024_i8_progress8`](https://github.com/rshogi/attic/releases/download/v10.0.4/aonly_1024_i8_progress8.xcframework.zip) |
| 旧 | [`halfkp128x2_32_32`](https://github.com/rshogi/attic/releases/download/v10.0.4/halfkp128x2_32_32.xcframework.zip) |

SwiftPM ではバージョンを完全一致で指定し、上の表のプロダクトを依存に追加します。

```swift
.package(url: "https://github.com/rshogi/attic.git", exact: "10.0.4")
```

### 4. 配置する

Attic は `<EvalDir>/nn.bin` を読みます。`EvalDir` の既定値は `eval` です。
ファイル名を指定するオプションはないので、**`nn.bin` のまま**置いてください。
展開したディレクトリに `eval/` を作り、そこに `nn.bin` を入れます (Windows の実行ファイル名は `attic.exe` です)。

```
attic-10.0.4-macos-arm64-aonly1024/
  ├── attic
  └── eval/
        └── nn.bin
```

別の場所に置く場合は USI オプションでディレクトリを指定します。

```
setoption name EvalDir value /path/to/dir
```

`FV_SCALE` は、`aonly1024` では 16 に固定されており、設定しても評価値は変わりません。
`halfkp128` の既定値も 16 なので、変更は不要です。

### 5. 動作を確認する

`attic` を `eval/` のある階層で起動し、次のコマンドを入力します。

```
usi
isready
position startpos
go depth 12
```

`isready` に対して `readyok` が返れば評価関数の読み込みに成功しています。
ビルドと評価関数の組み合わせが違う場合は読み込みが拒否されます。

### 6. GUI に登録する

将棋所 / ShogiGUI / ShogiHome などにエンジンとして登録します。
`eval/` は作業ディレクトリからの相対パスで解決されるため、
**作業ディレクトリを実行ファイルの場所に設定**するか、`EvalDir` に絶対パスを設定してください。

## 評価関数の仕様

取り出した `nn.bin` が正しいかは、サイズと SHA-256 で確認できます。

```sh
shasum -a 256 nn.bin
```

| モデル | ファイルサイズ | SHA-256 |
|---|---|---|
| 現行 | 3,262,102 バイト (約 3.11 MiB) | `787739972eabb5a1c42c471d178ac0c97b688dce35c72b4291e7e1eeefa9786f` |
| 旧 | 32,109,309 バイト (約 30.6 MiB) | `a81a86090c0604e5f991f0e66df9b7d80469769c7c5214767e0d449daebadfb9` |

### 現行モデル (`aonly1024_i8_progress8_v1`)

入力は玉の位置に依存しない 2,344 次元、1 視点あたり 1,024 次元、第 1 層の重みは `i8` で、
進行度 8 バケットと PSQT を持ちます。

ファイルは `RSNNPKG` v1 パッケージで、次の順に並びます (整数はリトルエンディアン)。

| 部分 | 大きさ | 内容 |
|---|---|---|
| ヘッダ | 28 バイト | マジック `RSNNPKG\0` (8) / バージョン `u16` = 1 / フラグ `u16` = 0 / マニフェスト長 `u64` / ペイロード長 `u64` |
| マニフェスト | 6,082 バイト | JSON。構成 (`recipe_id`)、テンソルの位置、ペイロードの SHA-256 (`payload_digest`) など |
| ペイロード | 3,255,992 バイト | 重み |

### 旧モデル (`halfkp_128x2-32-32`)

| 項目 | 値 |
|---|---|
| フォーマット版 | `0x7AF32F16` (やねうら王 / Stockfish 系 NNUE と共通) |
| 入力特徴量 | `HalfKP(Friend)` - 125,388 次元 |
| 特徴変換後の次元 | **128 × 2** (本家標準は 256 × 2) |
| 隠れ層 | `AffineTransform[32<-256]` → `ClippedReLU[32]` → `AffineTransform[32<-32]` → `ClippedReLU[32]` → `AffineTransform[1<-32]` |

先頭 12 バイトがマジック `16 2F F3 7A` / ハッシュ / アーキテクチャ文字列長で、その直後に以下が続きます。

```
ModelType=Standard;Features=HalfKP(Friend)[125388->128x2],Network=AffineTransform[1<-32](ClippedReLU[32](AffineTransform[32<-32](ClippedReLU[32](AffineTransform[32<-256](InputSlice[256(0:256)])))))
```

## 変換の仕組み

`.bundle` は Unity の **UnityFS** コンテナ (LZ4HC 圧縮) で、中に `nn` という名前の `TextAsset` が 1 つだけ入っています。
暗号化はされていません (YooAsset カタログ上も `Encrypted: False`)。

抽出処理は [docs/extractor.js](docs/extractor.js) にまとまっており、ブラウザ版と CLI が同じコードを使います。
以下の手順で `nn.bin` を取り出します。

1. UnityFS ヘッダを読む - `UnityFS\0`、フォーマット版、Unity バージョン、リビジョン (NUL 終端文字列) に続いて
   `size:i64` / `compressedBlocksInfoSize:u32` / `uncompressedBlocksInfoSize:u32` / `flags:u32` (すべてビッグエンディアン)
2. フォーマット版が 7 以上なら 16 バイト境界にアライン
3. blocksInfo を LZ4 展開する
4. 先頭 16 バイトのハッシュを飛ばし、`blockCount:u32` に続く
   `(uncompressedSize:u32, compressedSize:u32, flags:u16)` をブロック数ぶん読む
5. `flags & 0x200` (`blockInfoNeedPaddingAtStart`) なら **ここでもう一度** 16 バイト境界にアラインする
   - この 2 段階のアラインが要注意で、片方でも飛ばすと LZ4 展開が壊れます
6. 各ブロックを LZ4 展開して連結する (`flags & 0x3f` が 2 = LZ4 / 3 = LZ4HC。どちらも同じデコーダで展開できる)
7. 連結結果から評価関数の先頭を探す。`RSNNPKG\0` を先に探し、なければ NNUE マジック `16 2F F3 7A` を探す
8. その **4 バイト手前のリトルエンディアン int32** を長さとして読み、先頭位置からその長さぶんを切り出す
   (`TextAsset.m_Script` の長さ前置)

実データでの値は次のとおりです。

| モデル | ブロック数 | 展開後 | 先頭のオフセット | 長さ前置 |
|---|---|---|---|---|
| 現行 | 25 | 3,264,992 バイト | 2620 | 3,262,102 |
| 旧 (`asset-3.0`) | 245 | 32,112,192 バイト | 2620 | 32,109,309 |

## アセット URL の調べ方

棋桜のアップデートでアセットが差し替わると、上記の URL は 404 になります。
配信カタログも公開されているので、そこから現在の URL を引けます。

```sh
BASE=https://t4-asset.neconome-storage.uk/production
VER=$(curl -s $BASE/asset-11.0/iOS/Remote.version)        # カタログのパッケージバージョン
curl -s $BASE/$VER/iOS/Remote_$VER.json \
  | jq -r '.BundleList[] | select(.BundleName|test("rshogi_nn")) | "\(.FileHash).bundle  \(.FileSize)"'
```

`Remote.version` が返すのは指定したカタログ自身のバージョンです。
アプリの更新後にさらに新しいカタログ (`asset-12.0` など) が公開された場合は、パスを読み替えてください。

得られた `<FileHash>.bundle` を `$BASE/$VER/iOS/` の下から取得してください。

カタログには他の思考系アセットも含まれています。**このリポジトリで扱う評価関数は `rshogi_nn` です** (名前が紛らわしいので注意)。

以下は `asset-11.0` の内容です。

| バンドル名 | 中身 | サイズ |
|---|---|---|
| `..._aiparam_rshogi_nn` | **rshogi-nnue の評価関数** (本リポジトリの対象) | 3.0 MiB |
| `..._aiparam_policy_policy` | 量子化済み ONNX のポリシーネットワーク | 10.0 MiB |
| `..._aiparam_sunfish4_book` | Sunfish4 の定跡 | 506 KiB |
| `..._aiparam_strategies_*` | 戦型別のパラメータ (数 KB) | - |

旧カタログ (`asset-3.0`) にあった `..._aiparam_sunfish4_eval` は、現行のカタログには含まれていません。

## エンジンについて

### この評価関数が使われる場面

棋桜のアプリ内で `nn.bin` が使われるのは、**対局後に解析ボタンを押したときの検討処理**と、
対局中のヒント表示 (ビギナーサポート) です。

一方、**対局中の形勢グラフ**や、CPU 対局 / ランクマッチにおける相手の思考は
**サーバー側で計算**されています (gRPC 経由)。サーバー側が端末内と同じ評価関数を使っているという保証はなく、
別のネットワークやパラメータである可能性があります。

したがって、このリポジトリの手順で再現できるのは**解析結果の側**であって、
グラフに表示される評価値や対局相手の強さではありません。

### 棋桜の内蔵エンジンとの違い

Attic は YaneuraOu 互換の探索部を持つ独立したエンジンであり、
棋桜アプリ内で動いている rshogi-nnue そのものではありません。

評価関数が同じでも探索部が異なるため、**同一局面で同じ手を返すとは限りません**。
読み筋 (PV) は一致しないと考えてください。

### 自分でビルドする

[rshogi/attic](https://github.com/rshogi/attic) の `v10.0.4` タグを取得し、評価関数に合う feature を指定してビルドします。

```sh
# 現行モデル
cargo build --release -p attic --no-default-features --features aonly_1024_i8_progress8

# 旧モデル
cargo build --release -p attic --no-default-features --features nnue_halfkp_128x2_32_32
```

## 関連リポジトリ

| リポジトリ | 内容 |
|---|---|
| [rshogi/attic](https://github.com/rshogi/attic) | 新旧両モデルに対応する将棋エンジン。エンジンバイナリの配布元 |
| [shielune/YaneuraOu](https://github.com/shielune/YaneuraOu) | `halfkp_128x2-32-32` に対応したやねうら王のフォーク (旧モデル専用) |
| [KiouForge](https://github.com/IPA-Patch/KiouForge) | 棋桜の快適化拡張 (FPS / AFK 抑制 / 棋譜自動保存 / 解析パラメータ調整) |
| [KiouEngineBridge](https://github.com/IPA-Patch/KiouEngineBridge) | 棋桜を CSA サーバー化して LAN 上の思考エンジンと対局させる拡張 |

## ライセンスと免責

- このリポジトリの変換ツール / スクリプト / ドキュメントは **MIT License** です。エンジンのソースコードやバイナリは含まず、評価関数を抽出する独立したツールとして提供しています。ライセンス全文は [LICENSE](LICENSE) を参照してください。
- [rshogi/attic](https://github.com/rshogi/attic) のエンジンバイナリは **GPLv3** に従います。対応するソースは同リポジトリで公開されています。
- 旧モデル向けに案内している [shielune/YaneuraOu](https://github.com/shielune/YaneuraOu) のバイナリは[やねうら王](https://github.com/yaneurao/YaneuraOu)の派生物で、同じく **GPLv3** です。
- **評価関数はいずれのライセンスにも含まれません。** 権利は株式会社ネコノメに帰属します。このリポジトリでは配布しておらず、利用者が公式 CDN から取得したものを私的な範囲で利用することを想定しています。再配布 / 商用利用はしないでください。
- 本リポジトリは株式会社ネコノメとは無関係の非公式プロジェクトです。利用によって生じたいかなる損害についても責任を負いません。
