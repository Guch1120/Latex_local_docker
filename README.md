# Web LaTeX Editor

Docker を使用して動作する、Cloud LaTeX 風の Web ベース LaTeX エディタです。  
ブラウザ上で `.tex` ファイルの編集、画像アップロード・挿入、PDF のコンパイルとプレビュー、Git 管理、Codex による編集支援が行えます。

> **ドキュメントの役割分担**
> * **このファイル（`README.md`）**: 環境のセットアップ、起動・停止、アップデート、スマホ接続（Tailscale + PWA）、エディタの画面操作
> * **[HowToUse.md](HowToUse.md)**: LaTeX の基本文法、図・表・数式・参考文献の書き方、RSJ 論文テンプレートの使い方、よくあるコンパイルエラーの対処法

## 必要条件

* Docker
* Docker Compose（`docker compose` コマンド）

---

## 1. ダウンロード（初回のみ）

Git クローン、または GitHub ページの緑色の `Code` ボタン → `Download ZIP` からダウンロードして解凍します。

![how_to_zip_download](readme_images/how_to_zip_download.png)

> 論文用の Git 管理（Private リポジトリ連携）は、エディタ起動後に画面上の `Git` ボタンから GUI で設定できます（手動で `git init` する必要はありません）。

---

## 2. 起動・停止方法

### Windows（Docker Desktop）
あらかじめ [Docker Desktop](https://www.docker.com/products/docker-desktop/) をインストールしておいてください。

* **起動**: `start.bat` をダブルクリック
  1. Docker Desktop の起動を確認（未起動なら自動起動して待機）
  2. 配布元リポジトリからツール本体を最新化（git が無い場合はスキップ、`documents/` 等は保持）
  3. コンテナをビルド・起動し、ブラウザ（Edge / Chrome のアプリモード）で `http://localhost:8001` を開く
* **停止**: `stop.bat` をダブルクリック（`docker compose down` 相当）
* **デスクトップショートカット作成（任意）**: `create_shortcut.bat` をダブルクリック
  * デスクトップに「Web LaTeX Editor」と「Web LaTeX Editor (停止)」を作成します。

### Ubuntu / Linux
* **起動**:
  ```bash
  ./start.sh
  ```
  * 初回（イメージ未作成時）や `Dockerfile` / `.dockerignore` に変更があった場合のみ自動でビルドします。変更がない通常時は `docker compose up -d` で高速に起動してブラウザを開きます（強制再ビルドは `./start.sh --build`）。
  * ツールの更新確認・適用はブラウザ上の Web GUI（起動時の自動チェックまたは `Update` ボタン）で行います。Docker 関連ファイルが更新された場合も、`./start.sh` を再実行するだけで自動的に再ビルド・反映されます。
* **停止**:
  ```bash
  ./stop.sh
  ```
  * デフォルトは `docker compose stop`（コンテナを保持したまま停止）です。コンテナやネットワークごと削除したい場合は `./stop.sh --clean` を実行します。

### 手動コマンドで起動・停止する場合
```bash
# 起動（初回・Dockerfile変更時は --build を付与）
docker compose up -d --build

# 停止（コンテナ保持）
docker compose stop

# 停止してコンテナ・ネットワークを削除
docker compose down
```

起動後、ブラウザで [http://localhost:8001](http://localhost:8001) にアクセスしてください。

---

## 3. スマホからのアクセス・編集（Tailscale + PWA）

自宅や研究室の PC で Docker コンテナを起動したままにしておけば、移動中でもスマホのブラウザから PC と同じ GUI で TeX 編集・コンパイル・PDF 確認・Codex チャットができます。
専用の TeX アプリをインストールする必要はありません。

### 1. ホスト PC 側の準備（初回のみ）

1. **Tailscale をインストール**します（[公式サイト](https://tailscale.com/download)のコマンド）：
   ```bash
   # Linux (Ubuntu 等)
   curl -fsSL https://tailscale.com/install.sh | sh

   # Windows (PowerShell / コマンドプロンプト)
   winget install --id Tailscale.Tailscale -e

   # macOS (Homebrew)
   brew install --cask tailscale
   ```
2. **Tailscale にログイン**します（未ログインのままだと `Logged out.` となり公開できません）：
   ```bash
   # Linux の場合（表示された認証 URL をブラウザで開いてログイン）
   sudo tailscale up
   ```
   > Windows / macOS の場合はインストールした Tailscale アプリを起動してログインしてください。
3. コンテナを起動します（Ubuntu/Linux は `./start.sh`、Windows は `start.bat`）。
4. **HTTPS 公開（PWA 対応・初回のみ）**: PC のターミナルで以下を 1 回だけ実行すると、Tailscale の自分専用 HTTPS URL が発行されます。
   ```bash
   # Linux の場合
   sudo tailscale serve --bg 8001

   # Windows / macOS の場合
   tailscale serve --bg 8001
   ```
   > Linux で今後 `sudo` なしで `tailscale` コマンドを使いたい場合は、一度だけ `sudo tailscale set --operator=$USER` を実行してください。
   実行後に表示される `https://<マシン名>.<tailnet名>.ts.net` がスマホ用 URL です。  
   設定後に `./start.sh`（Windows は `start.bat`）を再実行すると、エディタ画面上部のスマホ接続ステータスが自動で「接続可」になります。
5. 外出中にアクセスするため、ホスト PC の電源を入れたままにし、スリープしない設定にしておきます。

### 2. スマホ側の準備（初回のみ）

1. App Store（iPhone）または Google Play（Android）から **「Tailscale」公式アプリ** をインストールします。
2. Tailscale アプリを開き、**PC と同じアカウント**でログインして接続スイッチを **ON** にします。
3. スマホのブラウザ（iPhone は Safari、Android は Chrome）で PC 側で確認した URL を開きます。

### 3. アプリのように使う（ホーム画面に追加 / PWA）

*   **iPhone（Safari）**: URL を開いた状態で下部の「共有ボタン（□↑）」→「ホーム画面に追加」をタップ。
*   **Android（Chrome）**: URL を開いた状態で右上の「⋮」→「ホーム画面に追加（またはアプリをインストール）」をタップ。

次回からはホーム画面のアイコンをタップするだけで、アドレスバーのない全画面アプリとして起動できます（利用時は Tailscale の接続が ON になっていることを確認してください）。

### スマホ向け UI の機能

*   **下部タブバー**: `ファイル` / `編集` / `PDF` / `Codex` をワンタップで切り替え
*   **横スクロール不要のヘッダー＆ツールパネル**: 上部は保存・コンパイル・検索・使い方・ツールに集約し、ツールボタンから全挿入・管理機能をグリッドで操作可能
*   **画面幅フィット LaTeX 補助入力バー**: よく使う記号を横スクロールなしで1行に収め、展開ボタンで追加記号・スニペットを表示
*   **モバイル PDF ビューア（PDF.js）**: iPhone / Android でも全ページを縦スクロール・ズーム表示可能
*   **ファイル操作メニュー**: 各ファイル・フォルダ右端の `⋮` ボタンから新規作成・リネーム・削除・アップロードを実行可能

## 4. エディタの使い方と機能

> LaTeX の文法、数式・図表の書き方、RSJ テンプレートの詳細な編集手順、よくあるコンパイルエラーの直し方は **[HowToUse.md](HowToUse.md)** にまとめています。

### 論文テンプレート（RSJ）

日本ロボット学会誌（JRSJ）の公式LaTeXテンプレートを `templates/RSJ/` に同梱しています。
`templates/RSJ/template.tex` を開いて `Compile` を押すだけで使えます（自分の論文として書くときはコピーして編集してください）。
使い方の詳細は [HowToUse.md](HowToUse.md)、`templates/RSJ/README.md`、公式解説 `templates/RSJ/howtouse.pdf` を参照してください。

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
        *   ブラウザアクセス時にも自動で更新チェックを行い、差分があればモーダルで通知
        *   Docker関連ファイル（`Dockerfile` 等）の変更が無い場合は適用後に自動で画面リロードして即反映
        *   Docker関連ファイルの変更がある場合は、再起動手順（Ubuntu: `./start.sh`、Windows: `start.bat`）を案内
    *   `Codex`: 右側ペインをCodexチャットに切り替え、現在開いているファイルとカーソル位置を含めて編集指示を送信
        *   未ログイン時はGUIの `Login` から認証URLを新しいタブで開き、ChatGPTにログイン
        *   応答中はCodex CLIと同様に処理ログをチャット欄へ逐次表示
    *   `+Ref`: BibTeX使用の有無を選択し、`.bib`への追加または`.tex`の`thebibliography`への直接追加を切り替え
*   **右側**: PDFプレビュー。コンパイル成功時に自動更新され、エディタのカーソル行に対応するページを開く
    *   上部の `Codex` タブでチャット表示へ切り替え可能

### 注意事項・トラブルシューティング
*   作業ディレクトリ全体がホストとコンテナで共有（バインドマウント）されています。編集した `.tex` や生成された `.pdf` はホスト側にもそのまま保存されます
*   Ubuntu / Linux 環境では、コンテナ内で生成・更新された PDF、ログ、アップロード画像、アップデート済みファイル等の所有者が自動でホスト側ユーザーへ揃うため、ファイルマネージャからのコピーや印刷もそのまま行えます
*   ホスト側はポート **8001番** を使用します（コンテナ内 8000番を `8001:8000` で公開）。変更したい場合は `docker-compose.yml` を編集してください
*   Codex の通常ログイン用にホスト側ポート **1455番** も使用します（`1455:1456`）
*   Docker Compose のプロジェクト名は `latex_local_editor` に固定されており、ネットワークサブネットも一般的な Wi-Fi 帯域と衝突しにくい `172.31.200.0/24` に設定しています
*   論文ファイルは `documents/` に作成すると、ツール本体の Git 履歴と分離して管理できます。GitHub 側のリポジトリは必ず **Private** で作成してください
*   Private リポジトリへの pull/push には SSH 方式を使用します。Git 画面に表示される公開鍵を GitHub へ登録してください
*   SSH 秘密鍵（`latex_git_ssh`）、Codex CLI のログイン情報（`latex_codex_home`）、アップデート履歴（`latex_tool_update`）は Docker の名前付きボリュームに保存され、通常の停止・再起動では削除されません
*   Update 機能は公開配布元の読み取りだけを行うため、利用者に配布元リポジトリの書き込み権限は不要です
*   **古い画面が表示される / `localhost:8000` が開く場合**: 現在のアクセス先は `http://localhost:8001` です。過去の環境やブラウザキャッシュ（PWA / Service Worker）が残っている場合は `http://localhost:8001` を開き、必要に応じてスーパーリロード（`Ctrl+Shift+R`）を行ってください。Docker ネットワークの作り直しが必要な場合は `./stop.sh --clean && ./start.sh`（または `docker compose down && docker compose up -d`）を実行してください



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
- [x] ![forder.png](readme_images/forder.png)にあるようにFILEFSの横にファイル追加・ファイルアップロード・ファイル削除をGUIからできるようにしているが、フォルダ作成もできるようにしてほしい。
- [x] ファイル削除に加えてフォルダ削除もGUIからできるようにして
- [x]  ![forder.png](readme_images/forder.png)のようにGUIからファイル削除できるようにしているがフォルダ削除もできるようにしてほしい。フォルダ削除時は警告を出すようにもしたい。
- [x] アップデートボタンでアップデートできるようにしているが、ファイル差分だけを見ているので、もし参照先が後方にずれているときダウングレードしてしまう。対策を考えておきたい。
- [x] アップデートボタン時にアップデート内容を示すコミット文を表示するようにしたい
- [x] コンテナ起動時にアップデートがあるかチェックしてアップデートがあればlocalhostアクセス時にアップデートするかアップデート内容と共に表示してほしい。
- [x] エディタで長文選択するときにカーソルを上端下端にしたときにスクロールするようにしてほしい。
- [x] ファイル及びフォルダ作成のときにパスを入力するのは面倒。VScodeのようにファイルあるいはフォルダを選択した箇所にファイル名を入力して作成するようにしたい
- [x] GUIにcodexをチャットでできるようにしたい。チャット形式で指示してファイル編集したい。UIレイアウトは悩んでいるので任せる
- [x] codexボタンを押したときに初回ログインが必要なときはGUIからログインしたい
- [x] codexログインはURLから行いたい。localhostアクセスはブラウザから開いているのでそのまま新しいタブを開くようにしたい。
- [x] codex cliと同様に応答中の様子が見れるようにしたい
