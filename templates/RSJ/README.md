# RSJ（日本ロボット学会誌）論文テンプレート

[日本ロボット学会の公式スタイルファイル配布ページ](https://www.rsj.or.jp/pub/jrsj/info/stylefile.html)から取得した LaTeX2e 用テンプレート一式（UTF-8 版）です。

## ファイル一覧

| ファイル | 説明 |
| --- | --- |
| `jrsj.cls` | 論文誌用のクラスファイル（本体） |
| `template.tex` | 執筆用テンプレート。論文（A）と一般記事（B）の2種類が1ファイルに入っている |
| `howtouse.tex` / `howtouse.pdf` | 公式の使い方解説。`howtouse.pdf` はエディタ右側のプレビューでそのまま閲覧可能 |
| `rsjarrow.eps` / `rsjarrow.pdf` | クラスが使用する装飾画像 |

## 使い方

1. このディレクトリの `template.tex` をエディタで開く。
2. `Compile` ボタンを押すとコンパイルできる（空欄のままでもPDFは生成されるが、題目・要旨・キーワードを埋めると警告が消える）。
3. 自分の論文として書く場合は、`template.tex` をコピーして編集するとよい。

## コンパイルについて（技術メモ）

`jrsj.cls` は `\NeedsTeXFormat{pLaTeX2e}` を要求する **(u)pLaTeX 専用**のクラスです。
このエディタは `\documentclass{jrsj}` を自動検出すると、通常の lualatex ではなく
**uplatex + dvipdfmx**（設定: `.latexmkrc.platex`）に自動で切り替えてコンパイルします。
そのため利用者がエンジンを意識する必要はありません。

公式テンプレートからの変更点（箱出しでコンパイルが通るようにするための最小限の調整）:

- `\usepackage[dvipdfmx]{graphicx}` と `\usepackage{amssymb}` を有効化（`\evaluated` が `\blacksquare` を使うため amssymb が必須）。
- 空の2件目の `\authorentry{}{}{}` / `\affiliate[]{}{}` をコメントアウト（空ラベルでエラーになるため）。
