# GaleFang — 3D Action Prototype (Step 1)

Vite + TypeScript + Vanilla Three.js で構築した、PC・スマホ・タブレット（Xiaomi Pad 7）対応の3D草原アクションゲーム最小プロトタイプです。

## ディレクトリ構成

```text
galefang/
├── index.html
├── vite.config.ts           # base: './'（GitHub Pages / Cloudflare Pages / Vercel 対応）
├── public/
│   └── favicon.svg
└── src/
    ├── main.ts              # 全体の起動、WebGLRenderer、HUD、ゲームループ
    ├── style.css            # レスポンシブ・タッチ最適化スタイル（touch-action: none）
    ├── scene/
    │   └── world.ts         # 空のグラデーション、太陽光・追従影、草原グリッドと目印
    ├── core/
    │   ├── input.ts         # キーボード / タッチ / Gamepad API (DualSense) 統合入力
    │   ├── controller.ts    # 移動、加速、ダッシュ、ジャンプ、重力、向き回転、モデル差し替え対応
    │   └── camera.ts        # 滑らかに追従・回転する三人称カメラ
    └── ui/
        └── touchPad.ts      # スマホ・タブレット向け半透明バーチャルジョイスティック & ボタン
```

## 操作方法

| 操作 | キーボード / マウス | タッチ（スマホ・タブレット） | DualSense（Gamepad API） |
| --- | --- | --- | --- |
| 移動 | `WASD` / 矢印キー | 左下ジョイスティック | 左スティック |
| カメラ回転 | マウスドラッグ（左ボタン） | 画面右側ドラッグ | 右スティック |
| ジャンプ | `Space` | 右下 `JUMP` ボタン | `×` ボタン (`button[0]`) |
| ダッシュ | `Shift` | 右下 `DASH` ボタン | `R2` (`button[7]`) / `R1` (`button[5]`) |

## 開発・ビルド

```bash
npm install
npm run dev          # ローカル開発サーバー
npm run dev:host     # 同一LANのスマホ・タブレット（Xiaomi Pad 7）から確認用
npm run build        # 型チェック + 本番ビルド（dist/）
npm run preview      # 本番ビルドのローカル確認
```

## ホスティング（静的サイト）

`vite.config.ts` で `base: './'` を設定しているため、ビルド成果物 `dist/` をそのまま配信できます。

- **GitHub Pages**: `npm run build` の成果物 `dist/` を Actions（`actions/upload-pages-artifact`）または `gh-pages` で公開。
- **Cloudflare Pages**: Build command `npm run build` / Build output directory `dist`。
- **Vercel**: Framework Preset `Vite` / Build command `npm run build` / Output directory `dist`。

## 今後の拡張ポイント

- **狼型モデルへの差し替え**: `src/core/controller.ts` の `PlayerController.setModel(object3D)` を使えば、glTF/GLB（`+Z` 前方）のモデルにそのまま差し替え可能です。
- **草の演出追加**: `src/scene/world.ts` 内に Step 2 用の InstancedMesh / シェーダー草アタッチ位置を用意しています。
