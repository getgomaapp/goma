# goma

React・TypeScript・Vite で作った、スマートフォン向けの PWA です。サーバー側のコードや Firebase は不要です。Google Identity Services のブラウザ用トークン方式で、本人の Google Drive のアプリ専用領域を読み書きします。

## 1. まずローカルで確認

Node.js 24 を推奨します。プロジェクトのルートで以下を実行します。

```sh
npm ci
npm run dev
```

[ローカルの goma](http://localhost:5173/) を開きます。クライアント ID 未設定かつ localhost での開発時のみ、「ローカルで動作確認」から Google 接続の代わりにブラウザ内のデータを使えます。続く接続画面も模擬動作です。デモの記録は本番の Drive には移行しません。公開ビルドにこの入口はありません。

## 2. GitHub Pages の準備

公開先は [getgomaapp/goma](https://github.com/getgomaapp/goma) です。GitHub Free を使う場合は公開リポジトリを用意します。自分の Google クラウド用の秘密情報やユーザーの記録をリポジトリに入れないでください。

1. 新しいリポジトリを作り、main ブランチにこのプロジェクトの中身を置きます。package.json と .github/workflows/pages.yml がルートから見えることを確認します。ZIP を使う場合は展開し、隠しフォルダの .github も含めます。
2. リポジトリの Settings → Pages → Build and deployment → Source で **GitHub Actions** を選びます。
3. 公開URLは通常 `https://getgomaapp.github.io/goma/` です。最初に公開ページを用意する場合は Actions → Deploy goma to Pages → Run workflow を実行します。ID を設定するまではログインできません。
4. プライバシーポリシーの URL は `https://getgomaapp.github.io/goma/privacy.html` です。公開前に public/privacy.html が運用実態と一致するか確認してください。

[GitHub Pages の公式手順](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)

## 3. Google Cloud の設定

1. [Google Cloud コンソール](https://console.cloud.google.com/) で goma 用のプロジェクトを作成し、選択します。運用後に別のプロジェクトへ切り替えると以前のアプリ専用データを参照できないおそれがあります。
2. [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) を有効化します。
3. [Google Auth Platform](https://console.cloud.google.com/auth/overview) で初期設定を開始。アプリ名 goma、ユーザーサポート用メール、開発者の連絡先を入力します。一般の Gmail 利用者向けなら Audience は External（外部）を選びます。
4. Audience を Testing にして、実機で使う Google アカウントを Test users に追加します。自分だけの検証ならまずここまでで十分です。
5. Data Access で次のスコープを追加します。email は画面では userinfo.email と表示される場合があります。Google Drive 全体の権限は追加しません。

```text
openid
https://www.googleapis.com/auth/userinfo.email
https://www.googleapis.com/auth/drive.appdata
```

6. Clients → Create Client → **Web application** を選択。Authorized JavaScript origins（承認済みの JavaScript 生成元）には下記を個別に登録します。末尾のスラッシュ、パス、クエリは含めません。独自ドメインなら実際のオリジンを指定します。

```text
https://getgomaapp.github.io
http://localhost
http://localhost:5173
http://localhost:4173
```

7. 今回の実装はポップアップ方式です。リダイレクト URI、API キー、サービスアカウント、クライアントシークレットの入力は不要です。作成した **クライアント ID**（末尾が .apps.googleusercontent.com）のみ控えます。シークレットやダウンロードした OAuth JSON を共有・コミットしないでください。
8. 限定テストの間は Testing を維持します。将来、テストユーザー制限を外して一般公開する場合のみ、Branding でホームページ、プライバシーポリシー、承認済みドメイン等を設定し、Audience で公開ステータスを本番に変更します。Google が要求するドメイン所有権確認や審査に対応してください。github.io の共有ドメインで要件を満たせないときは、自分で所有権を確認できる独自ドメインを Pages に設定し、生成元と各リンクも変更します。ほかのプロジェクトと同じ getgomaapp.github.io を使う場合、別パスでもブラウザの保存領域と認可オリジンを共有します。信頼できないページと同居させないでください。

[同意画面の設定](https://developers.google.com/workspace/guides/configure-oauth-consent) ・ [ウェブクライアントの作成](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) ・ [アプリ専用領域](https://developers.google.com/workspace/drive/api/guides/appdata) ・ [本番公開時の確認事項](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)

## 4. クライアント ID を反映

- ローカルでは .env.example を .env.local にコピーし、下記の右辺を実際の ID に置き換え、開発サーバーを再起動します。

```dotenv
VITE_GOOGLE_CLIENT_ID=1234567890-xxxxxxxx.apps.googleusercontent.com
```

- GitHub では Settings → Secrets and variables → Actions → **Variables** → New repository variable を選びます。Name に `VITE_GOOGLE_CLIENT_ID`、Value に ID 単体を登録します。これはブラウザに配布される公開識別子です。機密情報は VITE_ 変数に入れないでください。
- Actions → Deploy goma to Pages → Run workflow で main を指定し、新しいビルドを開始します。以降は main への push でも再公開します。変数を変更しただけでは既存のビルドは変わりません。
- ワークフローは npm ci → npm test → npm run build の後、dist/ のみを配信します。すでに開いている PWA が古い場合はすべてのタブと PWA を閉じて再度起動してください。

## 5. 実機での確認

1. テストユーザーで「Google でログイン」→「Google Drive に接続する」。同一アカウントを選択します。既に許可済みなら同意画面が省略される場合があります。
2. 「どっちで予想する？」の「カスタマイズ予想グループを編集」でグループ名と答え合わせ日時を登録します。カスタマイズ予想でグループを選び、予想を1件作成します。「アカウントと同期」で未送信0件、競合0件、同期時刻を確認します。
3. 別のブラウザで同じ Google アカウントを選び、予想が復元されることを確認します。確認できるまで元の端末のデータを消さないでください。
4. 年末予想をスキップ・中断して再開。過去の日時で作ったカスタマイズ予想に判定とメモを保存し、履歴から検索します。
5. 画面を開いたままネットを切り、編集して未送信表示を確認します。再接続後に同期します。別端末で同じ記録を変更した場合は、比較画面で残す版を選びます。
6. HTTPS の公開URLをスマホで開いてホーム画面に追加します。iPhone は Safari の共有メニューから、Android は Chrome のメニューから追加できます。

よくある問題

- origin_mismatch はブラウザで表示中のオリジン（スキーム・ホスト・ポート）を確認します。localhost と 127.0.0.1 は別です。
- access_denied はテストユーザー、同意内容、組織の管理ポリシーを確認します。
- 403 は Drive API の有効化と権限を確認します。ブラウザでポップアップも許可してください。
- 初回起動で Drive に既存の記録がない場合は確認画面が表示されます。復元したい場合はアカウント、公開時の Google Cloud プロジェクトを確認します。

## 実装上の注意

- トークンはメモリだけに保持します。開き直したときは再ログインが必要です。期限が切れた場合は再接続ボタンを押します。[Google のトークン方式](https://developers.google.com/identity/oauth2/web/guides/use-token-model)
- Service Worker はアプリ本体だけをキャッシュします。Google の認可・API 通信はキャッシュしません。認証済みで開いている間の切断には対応しますが、オフラインでの新規ログインはできません。未送信の変更は IndexedDB に残り、再ログイン後も同一の Google アカウントで同期できます。
- 通知は利用中・起動時の期限チェックです。閉じている間の時刻指定には .ics を端末のカレンダーへ取り込み、通知設定を確認してください。アプリで日時を変更・削除しても取り込み済みの予定には反映されません。
- Drive の書き込みは変更ごとに独立した JSON ファイルを追加します。「アカウントと同期」→「ゴミ箱と保存容量」で予想の復元、完全削除、Drive の使用量確認ができます。同期時に古い本文を自動整理します。独立したバックアップはありません。大量の履歴では復元時の API 呼び出しと保存容量が増えます。同期は永久保存の保証ではありません。
- ログイン用の秘密鍵や運営者のデータベースはありません。ブラウザでは平文を扱います。エンドツーエンド暗号化ではありません。
- 旧 demo.html は独立したサンプルです。公開ビルドに含まれません。

## 暗号化と端末の移行

公開版は予想・判定・メモ・変更履歴と未送信の変更を Web Crypto の AES-256-GCM で暗号化します。Google ログイン後、本人の Drive のアプリ専用領域から鍵を取得します。追加の設定やパスワードは不要です。ローカルの開発デモには暗号化を適用しません。

- 初回はオンラインで接続し、変換と読み戻しが終わるまで画面を開いてください。以前のバージョンのタブは未送信がないことを確認して閉じ、新しいバージョンを開いてください。
- 端末変更前は元の端末の「アカウントと同期」で未送信・競合がともに 0 件であることを確認します。新端末で同じアカウントに接続し、記録を確認してから元の端末を消去してください。
- エラー時はサイトデータを消さず、同じアカウントで再接続してください。鍵と予備は同じ Drive に保存されます。アプリデータ全体を削除すると、未送信の暗号化データも復元できなくなります。
- 鍵と記録の両方にアクセスできる場合は復号できます。ファイル単体や端末キャッシュの保護を目的としています。設計と移行手順は [データ構造](data-model.md) を参照してください。

## ブラウザの保護

公開ビルドでは vite.config.js が HTML の先頭に CSP を追加します。開発サーバーは HMR のため対象外です。アプリのリソースは同一オリジンを基本とし、外部のスクリプト・通信先は [Google Identity Services](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)、アカウント確認、Drive の利用箇所に限定します。プライバシーポリシーはスクリプトを許可しません。

埋め込み時はログインやアプリを起動せず、直接開くよう案内します。HTML の meta では [frame-ancestors](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/frame-ancestors) を指定できません。埋め込み自体の禁止には配信元の HTTP ヘッダーが必要です。

npm run test:drive で本番相当の CSP、埋め込み時の動作、オフラインでの再表示、模擬認証・同期時の CSP 違反を検査します。外部サービスを追加するときは通信先とテストを併せて確認してください。

## 開発者向け検証

```sh
npm test
npm run build
npm run preview
```

Chrome がある環境では Google ID 未設定の開発サーバーを 5173 で起動し、別ターミナルで npm run test:ui を実行できます。npm run test:drive は別の一時ビルドを使い、Google と Drive の応答を模擬してサブパス、保存、別端末の復元、競合解決、ログアウトを確認します。実アカウントの権限・通信は上記の実機テストで確認してください。

## 大量の記録を扱うとき

- 未判定の一覧は20件ずつ表示し、検索は全件を対象とします。
- Drive は変更一覧と暗号化スナップショットを使用します。個別の原本を保持するため、保存容量が増えます。旧形式の初回接続では全件の確認とスナップショット作成が必要です。接続中は画面を開いたままにしてください。
- 端末保存形式も更新されます。各端末で未送信を確認し、最新版を開いてください。更新前のアプリで未対応形式と表示された場合はサイトデータを消さずに再起動してください。
- ローカル負荷テストの実行方法と結果は [LOAD-TEST.md](LOAD-TEST.md) に記載しています。
