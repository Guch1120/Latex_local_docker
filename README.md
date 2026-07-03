# Web LaTeX Editor

Dockerを使用して動作する、Cloud LaTeX風のWebベースLaTeXエディタ
ファイルの編集、アップロード、画像の挿入、PDFのコンパイルとプレビューが可能

## 必要条件

*   Docker
*   Docker Compose

## セットアップと起動方法

1.  gitクローンではなくzipファイルとしてダウンロード． \
    緑色のcodeボタンを押すと画像のような一覧が出てくるから下のzip downloadを選択．
![how_to_zip_download](readme_images/how_to_zip_download.png)

2. ファイルマネージャからzipファイルを解凍．
3. ターミナルを開いて解凍したディレクトリに移動．
4. そこでgitの設定を始める
    ```bash
    git init
    ```
5. gitの設定をしておく．参考は[Qiita](https://qiita.com/folivora/items/763d06b26bafd573a456). \
   この記事の5-5のコミットまででいい．
6. 自分のgithubのページを開いてRepositoriesに移動する． \
   右上の緑色のNewボタンを押す
   ![git_create](readme_images/git_create.png)
   リポジトリの名前は好きな名前にする． \
   Descriptionは説明なので適当に．無くてもいい． \
   # Chose visibilityをPrivateにする！！！！ ここ大事!!!!  
   そうしないとうっかり全世界に公開することになる．\
   そこから下はいじらないでOK. \
   readme・gitignore・LICENSEの追加の欄なのでガン無視．
   <details>
   <summary>これらが気になるのなら</summary>

   - readmeは説明
   - gitignoreはgitに上げないファイルの一覧設定
   - LICENSEは著作権に関するファイル．オープンソースにしない限り基本無関係．
   
   </details>

    ![create_repo](readme_images/create_repo.png)

7. ここまでできたらgitの準備は完了．あとはdocker環境を立ち上げるだけ．
8. 以下のコマンドを実行してコンテナをビルド・起動
    ```bash
    docker compose up -d --build
    ```
9.ブラウザで [http://localhost:8001](http://localhost:8001) にアクセス

### 違う画面が表示される場合

以前に別のLaTeXエディタ用コンテナを起動していると、`localhost:8000` が別ディレクトリの環境を指している場合があります。
その場合は起動中のコンテナを確認してください。

```bash
docker ps
```

このディレクトリの環境を起動し直す場合は、以下を実行します。

```bash
docker compose up -d --build
```

## Windows（Docker Desktop）での簡単起動・停止

ターミナルやDockerの知識がなくても、ファイルをダブルクリックするだけで使えます。
あらかじめ [Docker Desktop](https://www.docker.com/products/docker-desktop/) をインストールしておいてください。

*   **起動**: `start.bat` をダブルクリック
    1. Docker Desktop が起動しているか確認（起動していなければ自動で立ち上げて待機）
    2. 配布元リポジトリ（`Latex_local_docker`）から**ツール本体ファイルのみ**を最新版に同期（gitが無い場合は案内を表示してスキップ。あなたが作成した `.tex` 等の文書ファイルは上書きされません）
    3. コンテナをビルド・起動
    4. ブラウザで `http://localhost:8001` を自動で開く
*   **停止**: `stop.bat` をダブルクリック
    *   コンテナを停止します（`docker compose down` 相当）

> **更新の仕組み**: 起動時に配布元 `https://github.com/Guch1120/Latex_local_docker.git` から `server.py` や `static/` などツール本体だけを取得して上書きします（あなたの origin が別リポジトリ＝zemi等でも影響しません）。`main.tex` / `test.tex` などの同梱サンプルは上書き対象なので、論文は別名ファイルを作成して執筆してください。起動スクリプト自身（`start.bat`）に更新がある場合は `start.bat.new` として取得し、次回起動時に自動適用されます。

> いずれもウィンドウに進捗が日本語で表示されます。エラー時はメッセージを確認してください。

## 使い方

### 論文テンプレート（RSJ）

日本ロボット学会誌（JRSJ）の公式LaTeXテンプレートを `templates/RSJ/` に同梱しています。
`templates/RSJ/template.tex` を開いて `Compile` を押すだけで使えます（自分の論文として書くときはコピーして編集してください）。
使い方の詳細は `templates/RSJ/README.md` と公式解説 `templates/RSJ/howtouse.pdf` を参照してください。

> RSJの `jrsj.cls` は (u)pLaTeX 専用クラスのため、`\documentclass{jrsj}` を検出すると
> このエディタが自動で **uplatex + dvipdfmx** に切り替えてコンパイルします（エンジンを意識する必要はありません）。

### 画面構成
*   **左側**: ファイルエクスプローラー。作業ディレクトリ内のファイル一覧が表示
    *   システムファイル（`Dockerfile`など）は非表示
    *   `+` ボタンで任意のファイルをアップロード
*   **中央**: エディタ。LaTeXファイルの編集を行います。
    *   `Save (Ctrl+S)`: ファイルを保存
    *   `Insert Image`: 画像をアップロードし、カーソル位置に `\includegraphics` コマンドを挿入
        *   新規画像は編集中の `.tex` と同じ階層の `images/` に保存
        *   既存画像は一覧から選択するか、ファイルツリーからエディタへドラッグ＆ドロップして挿入
    *   `Compile`: `latexmk` を実行してPDFを生成
    *   コンパイル失敗時: コンパイル対象と同名の `.log` ファイルを自動表示
    *   `Git`: `documents/` 専用のSource Controlを開く
        *   初回はGitリポジトリの初期化、ユーザー名・メールアドレス・GitHub remote URLを設定
        *   2回目以降は変更ファイルを選択してステージ、コミット、push
        *   変更ファイル名をクリックすると中央エディタにファイル内容のGit差分を読み取り専用表示（Gitのヘッダー情報は非表示。削除は赤、変更は青、追加は緑の背景と右端バーで強調）
        *   未pushの直前コミットは変更内容を残したまま取り消し可能
        *   Gitエラーはコピー可能なログ欄へ表示
        *   SSH鍵をコンテナの永続ボリュームへ生成し、公開鍵のコピー、GitHub接続確認、pull/pushが可能
    *   `Update`: 公開配布元を読み取り専用upstreamとして確認し、論文を除くツール本体だけを更新
    *   `+Ref`: BibTeX使用の有無を選択し、`.bib`への追加または`.tex`の`thebibliography`への直接追加を切り替え
*   **右側**: PDFプレビュー。コンパイル成功時に自動更新され、エディタのカーソル行に対応するページを開く

### 注意事項
*   編集内容はコンテナ内のボリュームに保存される \
    編集するファイルは.texファイルで、コンパイル結果はpdfファイルになる
    ここのファイル群は全部まるっとホストとつなげてる
*   ホスト側はポート8001番を使用します（コンテナ内8000番を `8001:8000` で公開）。変更したい場合は `docker-compose.yml` を編集
*   Docker Composeのプロジェクト名は `latex_local_editor` に固定されているため、クローン後にフォルダ名を変更しても同じ名前で起動・停止できる
*   論文ファイルは `documents/` に作成すると、ツール本体のGit履歴と分離して管理できます。GitHub側のリポジトリは必ずPrivateで作成してください
*   privateリポジトリへのpull/pushにはSSH方式を使用します。Git画面に表示される公開鍵をGitHubへ登録してください
*   SSH秘密鍵はDockerの名前付きボリューム `latex_git_ssh` に保存され、通常の停止・再起動では削除されません
*   Update機能は公開配布元の読み取りだけを行うため、利用者に配布元リポジトリの書き込み権限は不要です

## 停止方法

```bash
docker compose down
```



## 今後実装したい機能・欲しい機能

- [x] RSJ論文テンプレート対応（SI論文は今後） <br>
- [x] 文字検索し置換 <br>
- [x] 表示しているoutlineをクリックしてセクションに飛ぶ <br>
- [x] 表示logのコピペ <br>
- [x] エディタ背景がもやっとしているのが不快 <br>
- [x] 画面分割してもエディタレイアウトが崩れないこと <br>
<!-- - [ ] テンプレートプロファイルの選択 <br> -->
- [x] ファイルタブを閉じるようにする<br>
- [x] セーブとコンパイルのボタン配色 <br>
- [x] コンパイル中とコンパイルボタンの色
- [x] Windows向けの簡単起動スクリプト対応（Docker Desktop確認、起動、ブラウザ表示） <br>
- [x] Windows向けの停止スクリプト対応 <br>
<!-- - [ ] SI（計測自動制御学会）論文テンプレート対応 <br> -->
- [x] 画像挿入時は画像用フォルダに保存されるようにする<br>
- [x] 既存画像挿入をドラッグ&ドロップでもできるようにする<br>
- [x] 画像挿入時に新規追加かディレクトリ内にある既存ファイル挿入かを選択できるようにする<br>
- [x] ファイルタブの閉じるボタンの位置を各タブの端にする<br>
- [x] 右クリックメニューからフォルダを作成できるようにする<br>
<!-- - [ ] start_batファイル実行時にgit参照エラーが発生する．ファイルを保存しているディレクトリで<br> -->
- [x] github設定の確認と設定の簡単化<br>
- [x] dockerイメージの軽量化<br>
- [x] dockerコンテナにgitを導入してホストPCにgit環境が無い場合でもgit利用可能にする<br>
- [x] latexファイルは本gitとは別にプライベートでgit管理したい．tex用フォルダを作成・git管理されていなければgit init処理・gitユーザ名やメールアドレス設定などの関連設定をGUIから行えるようにしたい．<br>
- [x] logを表示するところで.logファイルを参照して表示するようにしてほしい<br>
- [x] 最後にカーソルが合った編集位置のPDFページを開くようにしておいてほしい。毎回1ページ目からスクロールするのが面倒。<br>
- [x] git設定をサイトGUIからできるようにしたい。<br>
- [x] gitクローンしてからフォルダ名を変更してもDocker Composeのプロジェクト名が変わらないようにする<br>
