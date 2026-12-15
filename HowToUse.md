# LaTeX の書き方・テンプレートガイド

このドキュメントでは，Web LaTeX Editor で論文を書くための **LaTeX の基本文法・RSJ 論文テンプレートの使い方・よくあるコンパイルエラーの対処法** をまとめています．  
環境のセットアップ・起動・停止・スマホ接続（Tailscale + PWA）・エディタの各機能（Git / Update / Codex など）については **[README.md](README.md)** を参照してください．

LaTeX が初めての場合は，まず `documents/` 内に練習用の `.tex` ファイルを作って試し，RSJ の論文を書く場合は `templates/RSJ/template.tex`（または分割版の `templates/RSJ/split_template/`）をコピーして使ってください．

## 1. 起動とアクセス（概要）

* **Windows**: `start.bat` をダブルクリック（停止は `stop.bat`）
* **Ubuntu / Linux**: `./start.sh` を実行（停止は `./stop.sh`）
* **アクセス先**: `http://localhost:8001`

詳しい手順やトラブルシューティングは [README.md](README.md) を参照してください．

## 2. 画面の基本操作

- 左側のファイル一覧から `.tex` ファイルを選びます．
- 中央のエディタで文章を書きます．
- `Save`（`Ctrl+S`）で保存します．
- `Compile` で PDF を作ります．
- 右側に PDF が表示されます（カーソル行に対応するページが開きます）．
- エラーが出た場合は自動で表示される `.log` を確認し，最初の `! LaTeX Error` 付近を見ます．

## 3. LaTeX ファイルの最小形

LaTeX は，普通の文章に「命令」を混ぜて書く文書作成言語です．
最小形は次のようになります．

```tex
\documentclass[a4paper]{jlreq}
\begin{document}

\section{はじめに}
ここに本文を書きます．

\end{document}
```

重要なのは次の3つです．

- `\documentclass{...}` は文書の種類を指定します．
- `\begin{document}` から本文が始まります．
- `\end{document}` で本文が終わります．

`\end{document}` より後ろに書いた内容は，基本的に PDF には出ません．

## 4. `\なんとか` とは何か

`\section` や `\title` のように，バックスラッシュ `\` から始まるものは LaTeX の命令です．
「コマンド」または「マクロ」と呼ばれます．

```tex
\section{はじめに}
```

これは「`はじめに` という見出しを作る」という命令です．

よくある形は次の3つです．

```tex
\command
\command{必須の内容}
\command[省略可能な設定]{必須の内容}
```

例:

```tex
\title{論文タイトル}
\includegraphics[width=80mm]{figure.pdf}
```

- `{...}` は必須の内容です．
- `[...]` は省略できる設定です．
- `\` を普通の文字として出したい場合は，初心者のうちは本文で直接使わない方が安全です．

## 5. コメント

`%` から行末まではコメントです．PDF には出ません．

```tex
% この行は説明用なので PDF には出ません
\section{実験}
```

テンプレート内の次のような行は，先頭の `%` を外すと有効になります．

```tex
% \authorentry{姓 名}{First Second}{label}
```

ただし，意味がわからない行を一度にたくさん有効化するとエラーの原因になります．
1行ずつ外してコンパイルするのが安全です．

## 6. 環境: `\begin{...}` と `\end{...}`

LaTeX では，まとまった領域を「環境」として書きます．

```tex
\begin{abstract}
This is an abstract.
\end{abstract}
```

始まりと終わりの名前は必ず一致させます．

```tex
\begin{itemize}
\item 1つ目
\item 2つ目
\end{itemize}
```

`itemize` は箇条書きです．
各項目は `\item` で始めます．

## 7. 見出し

見出しは次の順で使います．

```tex
\section{章の見出し}
\subsection{節の見出し}
\subsubsection{小さい見出し}
```

RSJ テンプレートでは，学会の体裁に合わせて見た目が自動調整されます．
自分で文字サイズや余白を無理に変えない方が安全です．

## 8. 改行と段落

本文中で普通に Enter を押しても，PDF では必ずしも改行されません．
空行を1行入れると新しい段落になります．

```tex
これは1つ目の段落です．

これは2つ目の段落です．
```

`\\` は強制改行です．
表や数式などでは使いますが，本文で多用するとエラーや警告が増えます．

今回のような `There's no line here to end.` は，LaTeX が「ここでは改行できない」と判断したときに出る代表的なエラーです．
空の題名や，空行の直前の `\\` などが原因になりやすいです．

## 9. 数式

短い数式は `$...$` で囲みます．

```tex
速度は $v = \frac{x}{t}$ で表されます．
```

別行の数式は次のように書きます．

```tex
\begin{equation}
E = mc^2
\end{equation}
```

よく使う数式コマンド:

- `^` は上付きです．例: `$x^2$`
- `_` は下付きです．例: `$a_i$`
- `\frac{上}{下}` は分数です．例: `$\frac{1}{2}$`
- `\sum` は総和記号です．
- `\alpha`，`\beta` はギリシャ文字です．

## 10. 図の入れ方

図を使うには，先頭付近に次が必要です．

```tex
\usepackage[dvipdfmx]{graphicx}
```

RSJ テンプレートでは既に入っています．

本文中では次のように書きます．

```tex
\begin{figure}[tb]
\begin{center}
\includegraphics[width=70mm]{figure.pdf}
\end{center}
\caption{図の説明}
\label{fig:sample}
\end{figure}
```

注意点:

- RSJ では図は PDF 形式が無難です．
- `[tb]` は「ページ上部または下部に置く」という指定です．
- `\label` は `\caption` の直後に置きます．
- 参照するときは `図\ref{fig:sample}` と書きます．

## 11. 表の書き方

```tex
\begin{table}[tb]
\caption{表の説明}
\label{tab:sample}
\begin{center}
\begin{tabular}{|c|c|}
\hline
項目 & 値 \\
\hline
A & 10 \\
B & 20 \\
\hline
\end{tabular}
\end{center}
\end{table}
```

表では次の記号をよく使います．

- `&` は列の区切りです．
- `\\` は行の終わりです．
- `\hline` は横線です．
- `{|c|c|}` は中央揃えの列を2つ作る指定です．

## 12. 参考文献

手書きで参考文献を書く場合は，次の形を使います．

```tex
\begin{thebibliography}{99}
\bibitem{sample}
著者名：文献タイトル，掲載誌名，巻，号，ページ，発行年．
\end{thebibliography}
```

本文中で引用するときは次のように書きます．

```tex
先行研究\cite{sample}では，この問題が扱われている．
```

`sample` はラベル名です．
本文中の `\cite{sample}` と，文献側の `\bibitem{sample}` を一致させます．

## 13. RSJ テンプレートの使い方

RSJ 用のファイルは `templates/RSJ/` にあります．

- `template.tex`: 執筆用テンプレート
- `howtouse.tex`: 公式解説の LaTeX ソース
- `howtouse.pdf`: 公式解説 PDF
- `jrsj.cls`: RSJ の体裁を決めるクラスファイル

通常は `howtouse.tex` を編集しません．
まず `template.tex` をコピーして，自分の原稿名に変えてから編集します．

例:

```text
templates/RSJ/template.tex
```

をコピーして，

```text
my_paper.tex
```

のような名前にします．

## 14. RSJ テンプレートで最初に書き換える場所

論文として書く場合は，`template.tex` の上半分，つまり次の行から始まる部分を使います．

```tex
\documentclass[paper]{jrsj}
```

一般記事として書く場合は，下半分の次の行から始まる部分を使います．

```tex
\documentclass[article]{jrsj}
```

1つの `.tex` ファイルに `\documentclass` が2つあると混乱しやすいので，初心者は使わない方を削除しておくと安全です．

### 論文形式でよく編集する項目

```tex
\typeofpaper{学術・技術論文}
\title{邦文題名}
\subtitle{邦文副題名}
\etitle{English Title}
\esubtitle{English Subtitle}
\authorlist{%
 \authorentry{姓 名}{First Second}{label}
}
\affiliate[label]{和文所属}{英文所属}
\received{}
\evaluated{}
```

### 一般記事形式でよく編集する項目

```tex
\typeofarticle{解説}
\title{邦文題名}
\etitle{English Title}
\authorlist{%
 \authorentry{姓 名}{First Second}{label}
}
\affiliate[label]{和文所属}{英文所属}{和文住所}{英文住所}
\received{}
\keyword{Keyword1, Keyword2}
```

論文形式と一般記事形式では `\affiliate` の引数の数が違います．
ここを混ぜるとエラーになります．

## 15. 著者と所属の対応

RSJ テンプレートでは，著者の所属をラベルで対応させます．

```tex
\authorlist{%
 \authorentry{山田 太郎}{Taro Yamada}{Tokyo}
 \authorentry{鈴木 花子}{Hanako Suzuki}{Osaka}
}

\affiliate[Tokyo]{東京大学}{The University of Tokyo}
\affiliate[Osaka]{大阪大学}{Osaka University}
```

`authorentry` の3つ目の `{Tokyo}` と，`affiliate[Tokyo]` が対応します．
ラベルの前後に余分なスペースを入れないでください．

## 16. `howtouse.tex` と `template.tex` の違い

`howtouse.tex` は，RSJ クラスファイルの公式説明そのものです．
たくさんの例が入っているため，初学者がこれを直接編集して論文を書くには向いていません．

`template.tex` は，自分の論文を書くためのひな形です．
普段は `template.tex` をコピーして使います．

迷った場合:

- 読むだけ: `howtouse.pdf`
- 書き始める: `template.tex` のコピー
- 練習する: `test.tex`

## 17. 分割テンプレートの使い方

長い論文を1つの `.tex` ファイルに全部書くと，見通しが悪くなります．
その場合は，`templates/RSJ/split_template/` を使います．

中心になるファイルは次です．

```text
templates/RSJ/split_template/main.tex
```

`main.tex` は，全体の設定とファイルを読み込む順番だけを管理します．
実際の本文は `sections/` 以下のファイルに書きます．

```text
templates/RSJ/split_template/
├── main.tex
└── sections/
    ├── 1_abstract.tex
    ├── 2_overview.tex
    ├── 3_introduction.tex
    ├── 4_method.tex
    ├── 5_experiment.tex
    ├── 6_conclusion.tex
    ├── 7_acknowledgements.tex
    ├── 8_references.tex
    ├── 9_appendix.tex
    └── 10_biography.tex
```

`main.tex` には次のような行があります．

```tex
\input{sections/2_overview}
\input{sections/3_introduction}
\input{sections/4_method}
```

`\input{...}` は「別ファイルの中身を，この場所に読み込む」という命令です．
例えば `\input{sections/3_introduction}` は，`sections/3_introduction.tex` をその場所に差し込みます．
拡張子 `.tex` は省略できます．

各ファイルの役割は次の通りです．

- `1_abstract.tex`: 英文要旨と英文キーワード
- `2_overview.tex`: 概要
- `3_introduction.tex`: はじめに
- `4_method.tex`: 提案手法
- `5_experiment.tex`: 実験
- `6_conclusion.tex`: おわりに
- `7_acknowledgements.tex`: 謝辞
- `8_references.tex`: 参考文献
- `9_appendix.tex`: 付録
- `10_biography.tex`: 著者紹介

不要な章がある場合は，`main.tex` 側で該当する `\input{...}` の先頭に `%` を付けます．

```tex
% \input{sections/9_appendix}
```

新しい章を追加したい場合は，次のようにします．

1. `sections/3_related_work.tex` のような新しいファイルを作る．
2. その中に `\section{関連研究}` から書き始める．
3. `main.tex` の読み込みたい場所に次を追加する．

```tex
\input{sections/3_related_work}
```

コンパイルするときは，`main.tex` を開いた状態で `Compile` を押します．
分割先の `sections/3_introduction.tex` などを開いた状態でコンパイルすると，文書全体の設定がないため失敗します．

## 18. よくあるエラー

### `There's no line here to end.`

意味: ここでは `\\` による改行ができません．

よくある原因:

- 空のタイトルや副題名がある
- 空行の直前に `\\` を書いた
- 見出しやタイトルの中で不要な `\\` を使った

対処:

- `\title{}` を空にせず，仮のタイトルを入れる
- 不要な `\\` を消す
- 段落を分けたいだけなら空行を入れる

### `Undefined control sequence`

意味: LaTeX が知らない命令を使っています．

よくある原因:

- コマンド名の打ち間違い
- 必要な `\usepackage{...}` がない

対処:

- スペルを確認する
- 使いたい機能に必要なパッケージを確認する

### `File ... not found`

意味: 画像や入力ファイルが見つかりません．

対処:

- ファイル名が正しいか確認する
- 大文字小文字が一致しているか確認する
- `.tex` ファイルから見た相対パスが正しいか確認する

### `Missing } inserted`

意味: `{` と `}` の対応が崩れています．

対処:

- 直前に書いたコマンドの `{...}` を確認する
- 長い範囲を一度コメントアウトして，原因箇所を狭める

## 19. コンパイルエラーを直す順番

エラーがたくさん出ても，最初の1つだけを先に直します．
後続のエラーは，最初のエラーの影響で出ていることが多いです．

おすすめの手順:

1. `log` を開く．
2. 最初の `! LaTeX Error` を探す．
3. `l.58` のような行番号を見る．
4. その行と，直前の数行を確認する．
5. 直したら保存して再コンパイルする．

## 20. 初心者向けの安全な書き方

- 一度に大きく書き換えない．
- 1段落書いたらコンパイルする．
- `{` と `}` は必ずセットで書く．
- `\begin{...}` と `\end{...}` は必ずセットにする．
- 使わないテンプレート部分は削除するか，コメントアウトする．
- エラーが出たら，最後に編集した場所から確認する．

## 21. RSJ テンプレートで注意すること

- `jrsj.cls` は pLaTeX 系のクラスです．このエディタでは自動で `uplatex + dvipdfmx` に切り替わります．
- `\usepackage[dvipdfmx]{graphicx}` を使うのが安全です．
- レイアウト調整用の余白や文字サイズは，基本的に変更しないでください．
- 空の `\title{}` や `\etitle{}` は避け，仮でもよいので文字を入れてからコンパイルしてください．
- 学会提出時には，最終的に公式の投稿要領も確認してください．
