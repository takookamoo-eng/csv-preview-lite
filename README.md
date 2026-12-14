# CSVプレビュー Lite

ブラウザだけでCSVファイルを開いてプレビューできる軽量Webツールです。ファイルはサーバーに送信されず、すべてブラウザ内で処理されます。

デモ： https://csv-preview-lite.pages.dev/

## 特徴

- ドラッグ＆ドロップでCSVを開いて表形式でプレビュー
- 文字コード（UTF-8 / Shift_JIS）の自動判定に対応
- インストール不要、静的ファイルのみで動作（Cloudflare Pagesで公開）

## 構成

- `index.html` — 画面
- `csv.js` — CSVの読み込み・判定・描画ロジック
