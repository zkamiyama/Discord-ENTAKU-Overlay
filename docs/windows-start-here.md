# ENTAKU Overlay — Windows x64

v0.1.1の正式版です。更新版は[最新の正式版](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/releases/latest)から取得できます。

## 起動する

ZIPをすべて展開し、書き込み可能なフォルダーへ置いてください。Bun、Node.js、Pythonのインストールは不要です。

- Discordに接続せず試す: `Start-Demo.cmd` を起動します。
- 実通話と連携する: 同じPCでDiscordを起動してサーバーVCに参加し、デモを終了してから `Start-Live.cmd` を起動します。StreamKit互換認証の説明を読み、同意する場合だけYを選びます。独立して承認されたENTAKUアプリの認証ではありません。参加者、発話状態、利用可能なVCチャットを読み取ります。音声の受信・録音・メッセージ送信は行いません。

OBSのブラウザソースに `http://127.0.0.1:31337/overlay`、カスタムブラウザドックに `http://127.0.0.1:31337/dock` を設定してください。映像の基準サイズは1920×1080です。ポートを変更した場合は起動時に表示されるURLを使用します。

終了は起動したコンソールでCtrl+Cです。設定や素材は初回の通常起動時から `data/` に保存されます。更新前にはアプリを終了して `data/` をバックアップしてください。保存データにはDiscord IDなどが含まれます。

## 配布物と確認事項

このZIPには実行ファイル、起動用CMD、利用案内、ライセンスと整合性検査用ファイルを収録しています。Web素材とランタイムは実行ファイルに内蔵しています。ソースコード、開発資料、サンプル素材はGitHub側にあります。ノート紹介はDockの「紹介の設定」から編集し、「保存して反映」で保存できます。

[GitHub Releases](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/releases) の該当リリースにある Source code から、この配布物のソースを取得できます。コミットは `BUILD-INFO.json` に記録されています。ビルド手順と詳しい使い方はソースの `README.md` と `docs/getting-started.md` を参照してください。

実行ファイルは未署名です。DiscordとOBSの実機受け入れ試験、長時間配信、互換認証の配布条件は未確認です。配信前にデモやプレビューで動作を確認してください。OSの保護機能を無効にしないでください。

ライセンスは `LICENSE`、依存ライブラリの通知は `THIRD_PARTY_NOTICES.md` と `licenses/` にあります。
