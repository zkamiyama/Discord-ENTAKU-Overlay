# 2026-11-29 安定性監査

対象は`feat/vc-note-introduction`。コミット`63ecf042e6fa0f8451b1ea81ff7c8a7130a1d734`を起点に、ノート紹介、VCチャット、Misskeyの通信処理を調べた。再現した6件の不具合を修正し、それぞれを検査する試験を追加した。この文書と同じコミットの実装を説明する。mainと配布済み実行ファイルへの反映は[PR #9](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/pull/9)とリリースの状態で確認する。

## 修正した不具合

### 紹介元URLを戻したときの遅延応答

同じDiscord投稿からノートAを表示し、URLをBへ編集した後、Bの取得完了前にAへ戻すと再現した。表示中のURLと同じとして処理を終えるため、Bの取得が残り、遅い応答でAを上書きしていた。

表示中のURLへ戻した場合は、同じ紹介元から始まった途中の取得と待機を取り消す。別の投稿から始まった新しい紹介は維持する。[feedの試験](../tests/unit/note-introduction-feed.test.ts)では通常の編集と履歴から外れた投稿の編集通知について、HTTP開始前・開始後の取り消し、遅延応答、表示中のカードの保持を検査する。

### 削除済みVCチャットの履歴復活

削除またはブロックされた投稿の後に、多数の別投稿の編集通知を受けると、更新履歴の上限から古い投稿IDが外れる。その状態で古いチャット履歴を受け取ると、削除済みの本文が戻っていた。

履歴を取り込むときに、更新履歴だけでなく削除済みIDの記録も確認する。[VCチャットの試験](../tests/unit/vc-chat-feed.test.ts)では別投稿の編集通知で更新履歴を上限から外した後、削除済み・ブロック済みの投稿が古い履歴から戻らないことを検査する。削除済みIDの記録は従来どおり有限であり、上限を超えて保持し続ける変更はしていない。

### Misskeyの長い再試行待ち

HTTP 429の`Retry-After: 7200`は2時間の待機を指定するが、従来は1時間へ切り詰め、サーバーの指定より早く補完APIを再試行していた。

期限の切り詰めを撤廃し、内部のタイマーを1時間以内に分割して待つ。再接続しても期限を保ち、停止時はタイマーを取り消す。[streamの試験](../tests/unit/misskey-stream.test.ts)では2時間の期限直前に要求を増やさないこと、期限で再試行すること、長い待機の途中で停止するとタイマーを残さないことを検査する。

### Misskeyの型不正な公開範囲

ノートの`visibility`が`{"toString":null}`のようなオブジェクトだった場合、公開範囲を調べる文字列変換で例外が発生し、受信コールバックの外へ漏れていた。Bun 1.4.4の再現用プロセスでも未処理例外となり、終了コード1で終了した。

文字列型か確認してから公開範囲を比較する。[streamの試験](../tests/unit/misskey-stream.test.ts)ではオブジェクト、配列、null、booleanの公開範囲を受けても例外を出さず、補完用のcursorを進めないことを検査する。

### 計測途中の紹介カードの表示

短い本文のカードから長い本文へ連続して差し替えると、前の文字サイズ計測を待っていた処理が遅れて再開し、新しい本文の計測が終わる前にカードを表示していた。新しいカードが`preparing`・非表示であるべき時点で、`entering`・表示中になることを再現した。

計測を始めたときの世代番号を完了時にも確認し、現在の計測が終わるまで表示しない。[Overlayのブラウザ試験](../e2e/note-introduction.spec.ts)では、新しい計測を保留した状態で古い処理を完了させ、カードが非表示を保つことと、その後の紹介を継続できることを検査する。

### 複数Dock間の紹介設定

Dockを2つ開き、片方で紹介設定を保存しても、もう片方の許可先と公開範囲の表示が古いまま残っていた。

設定変更に伴う状態通知を受けたDockは設定を再取得する。再取得中に次の変更が来た場合は、完了後にもう一度取得する。[Dockのブラウザ試験](../e2e/note-introduction-settings.spec.ts)では別のDockからの更新と、古い応答を遅らせている間に続けて保存した最新設定の反映を検査する。

## 修正前のCI

`63ecf04`に対する[CI 46110114682](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46110114682)は終了し、全体の結果は失敗だった。

| ジョブ | 結果 |
|---|---|
| Linux | 553テスト、型検査、実行ファイルのビルド、smokeに成功 |
| Windows | 553テスト、型検査、実行ファイルのビルド、smoke、配布ZIPの作成と検証に成功 |
| browser (1) | 成功 |
| browser (2) | 43件成功・1件失敗。ノート紹介の統合試験が90秒でタイムアウト |

失敗した試験はカメラ移動・SPLIT、外部メディアを取得しないこと、Dockからの取り下げをまとめて確認する`e2e/note-introduction.spec.ts`の試験である。修正後の全体判定は[新しいコミットのChecks](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/pull/9/checks)で確認する。修正前の成功したジョブを、新しいコミットの成功として流用しない。

## ブラウザ試験の分割

旧CIと同じ統合試験はローカル単独では成功したが、約1.3分かかった。traceでは画像の保存、SPLITの切り替え、後半のカード演出の待機が同じ試験に重なっていた。描画の試験と、通信・再接続・取り下げの試験を分け、描画側には実Overlayのカメラ・SPLIT検査と画像の保存を残した。通信側も実際の`StudioClient`とDOMカードを使う。90秒のタイムアウトは延長していない。

分割後のローカル実行では、準備・終了処理を含め、描画側が52.838秒、通信側が10.285秒だった。ソフトウェア描画を使ったこの実行の所要時間であり、旧CIが90秒を超えた直接の原因まで確定したものではない。

## CIハーネスの接続

6件の製品修正を反映した`749e202`の[CI 46190726638](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46190726638)では、browser (2)が45件成功・1件失敗となった。追加した通信試験が`StudioClient.connected`を待つ`openProbe`内で90秒のタイムアウトになり、traceのコンソールには`ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`によるWebSocket接続の拒否が記録されていた。このCIも全体成功とは扱わない。

通信試験は`route.fulfill`でトップレベルHTMLを合成していた。ローカルで`LocalNetworkAccessChecks`と`LocalNetworkAccessChecksWebSockets`を有効にすると同じ拒否を再現したため、試験用HTMLと外部moduleを既存の`WebAssets`から実HTTPで配信する構成へ変更した。起動時のブラウザエラーも即座に試験失敗として報告する。これはCIハーネスの修正であり、製品の`StudioClient`、CSP、ブラウザ権限、試験のタイムアウトと再試行回数は変更していない。

修正後は同じローカルネットワーク検査を有効にした実行で、関連5ケースが19.8秒ですべて成功し、コンソールエラーは0件だった。対象は実通信・再接続、長文の寸法、差し替え・取消、計測世代、複数Dock間の設定更新である。試験ページのHTTP 200と製品と同じCSPもtraceで確認した。修正後のCI全体の結果は[新しいコミットのChecks](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/pull/9/checks)で確認する。

## 修正後の検証

以下は`749e202`にまとめた6件の製品修正時のローカル結果である。CIハーネスの追加修正後に行った検査は前節に記録した。

ローカルの`bun run check`は型検査を通過し、557テスト中545件成功・12件失敗だった。失敗した12件は既存のIPC模擬試験で、AF_UNIXのlisten時点で停止した。環境制約を避けるためのskipや期待値の緩和は追加していない。この結果を全体成功とは扱わない。

| 検査 | 結果と範囲 |
|---|---|
| ノート紹介・VCチャットの単体試験 | feed、取得、VCチャットの3ファイルで42件成功 |
| Misskey streamの単体試験 | 19件成功。長い待機・取り消し・型不正な公開範囲を含む |
| 最終コードの型検査 | `bun run typecheck`成功 |
| ブラウザ | 紹介カードとDock設定の2ファイルで7件成功。合成チャット・API応答を使用 |
| 実行ファイル | `bun run build:exe`成功 |
| 単体起動 | Linuxで`bun run smoke:exe`成功。実行ファイルだけをコピーし、空のPATHでHTTP、組込アセット、SQLiteの設定・座席の再起動を確認 |

実GPU、実Discordデスクトップアプリ、対象インスタンスへの今回の実接続、WindowsのOBS/CEF、長時間の実配信は未検証。合成チャット・合成API応答・ソフトウェア描画による検査を、これらの実機検証へ読み替えない。

## 再実行

```sh
bun install --frozen-lockfile
bun run check
bun run build:exe
bun run smoke:exe
bun run build:web
bunx playwright test e2e/note-introduction.spec.ts e2e/note-introduction-settings.spec.ts
```

Windowsでは`bun run package:windows`と`bun run verify:package`も実行する。機能ごとの設定・制限は[ノート紹介](note-introduction.md)と[ハッシュタグカード](misskey-hashtag-cards.md)、全体構成は[アーキテクチャの現状](architecture-status.md)を参照する。
