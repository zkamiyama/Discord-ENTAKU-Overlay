# 2026-11-29 生放送向け堅牢性監査

## 対象と結論

対象は `feat/vc-note-introduction` の `21529a71f9efd65ca3971b5a49c164363e258832`。新アーキテクチャ、Misskeyハッシュタグ表示、環境パッケージ、VCチャットからのノート紹介を含む実装を起点とした。修正は `fix/broadcast-robustness-audit` の `81a1ed016b71d1da22eefcba9416c1353a0ada1c` にまとめた。以下はその時点の記録であり、続く修正と検証は[追加エッジケース監査](edge-case-audit-2026-11-29.md)を参照する。

接続断や順序の入れ替わり、保存素材の破損、通信と描画の未完了を注入し、配信中に自動復帰しない状態と意図しない表示を再現して修正した。設定と座席を同時に保存する既存トランザクション、接続世代の検証、資源の所有権は引き続き使用する。

通常の自動試験が成功していても、今回の故障経路は検出されていなかった。監査の起点 `21529a7` の [push CI](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46192369297) と [PR CI](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46192373947) は成功済みだったため、再現試験を追加した。以前の修正は [同日の安定性監査](stability-audit-2026-11-29.md) に残す。

## 再現した問題と修正

| 分野 | 再現条件と配信への影響 | 修正と回帰試験 |
|---|---|---|
| Discord認証 | `AUTHENTICATE` の応答が一時的なIPC障害で失われると、有効なトークンまで破棄され、再接続に手動認証が必要になる | 通信障害ではトークンを保持し、明示的な認証拒否と期限切れでは破棄する。[auth.test.ts](../tests/unit/auth.test.ts) |
| 参加者の再同期 | `GET_CHANNEL` の取得中に退出・参加・名前変更が届くと、古い応答が最新の参加状態を巻き戻す | 取得開始後の変更を上限付きで保持し、スナップショットへ適用する。ライブイベントは直ちに反映する。[voice-session.test.ts](../tests/unit/voice-session.test.ts) |
| 発話の順序 | 再参加者のSTARTがメタデータより先に届くと失われる。保留1024件の上限では、既存STARTを訂正するSTOPも捨てられる | absent/staleにも既存の5秒保留を適用し、上限到達後も既存IDの更新を受け付ける。退出・切断・旧世代・期限切れも検査する。[membership-ordering.test.ts](../tests/unit/membership-ordering.test.ts) |
| カメラの自動復帰 | スタジオやアバターの設定変更が手動ショットの期限を消す。予約した対象の退出・切断でも期限のないMANUALが残る | 確定済みショットの元の期限を保持し、予約の取り消し時はAUTOへ戻す。明示的なMANUALとHOLDは保持する。[engine.test.ts](../tests/unit/engine.test.ts) |
| 緊急取り下げ | 大きな素材の検証中はMisskeyのclear/pauseも同じwriterで待たされる | メモリ上の緊急操作を直ちに実行する。pauseは後から確定する設定変更でも保持し、明示的な再開操作で解除する。[misskey-api.test.ts](../tests/integration/misskey-api.test.ts)、[misskey-feed.test.ts](../tests/unit/misskey-feed.test.ts) |
| Misskeyの表示対象 | センシティブなチャンネルのノートをハッシュタグ表示が受け入れる | `channel.isSensitive` を検査し、該当ノートと形式不正を除外する。[misskey-moderation.test.ts](../tests/unit/misskey-moderation.test.ts) |
| 複数Dockの編集 | 投稿者のブロック時に別Dockの新設定を基準値へ取り込むと、画面に見せていない変更を後の保存で上書きする | 明示的に追加したブロックだけをフォームの基準値へ反映し、他項目の変更は既存の競合検出に渡す。[misskey-panel.test.ts](../tests/unit/misskey-panel.test.ts) |
| スタジオ保存 | メタデータが正常なら、GLBや外部テクスチャの欠損・破損を含む設定を保存できる | 保存前に参照bundleの実ファイルの長さとハッシュを検証する。失敗時はエンジン・カメラ・revision・SQLite・再起動後の値を保持する。[settings-service.test.ts](../tests/integration/settings-service.test.ts) |
| 素材の修復 | 同じIDの画像・StudioBundle・GaussianAssetを再取り込みしても、壊れたファイルやメタデータが残ったまま成功を返す | 検証済みの入力と一致しないファイルだけを一時ファイルとrenameで置換し、メタデータは最後に復元する。新規素材のディレクトリ単位の公開と容量上限も維持する。[avatar-store.test.ts](../tests/integration/avatar-store.test.ts)、[studio-store.test.ts](../tests/integration/studio-store.test.ts)、[gaussian-store.test.ts](../tests/integration/gaussian-store.test.ts) |
| 環境パッケージ | 復元先の同一ID素材が壊れていると、正しい環境パッケージでも復元できない | 共通の素材修復を使用する。修復後の再書き出し、修復できない場合の現設定・座席・SQLiteの保持を確認する。[environment-package.test.ts](../tests/integration/environment-package.test.ts)、[environment-service.test.ts](../tests/integration/environment-service.test.ts) |
| リクエスト本文 | Content-Lengthのない画像・Gaussian書き出し要求は、本文全体をメモリへ読んだ後にサイズを判定する | 実際に受信したバイト数で打ち切り、画像20MiB・書き出しmanifest64KiBの超過時にreaderを取り消して413を返す。[asset-body.test.ts](../tests/unit/asset-body.test.ts) |
| 操作の応答待ち | WebSocketが正常なままHTTP取得や本文読み取りだけが止まると、Dockの変更操作が終わらない | 通常15秒、大きな素材・環境パッケージの転送120秒で待機を打ち切る。本文readerを解放し、変更の結果が不明なら再同期する。変更は自動再送しない。既存の `localFetch()` と人物画像のraw取得はこの期限追加の対象外。[studio-client.test.ts](../tests/unit/studio-client.test.ts) |
| Gaussian描画 | 初期準備の失敗・未完了、同期描画エラー、描画開始後の非同期workerエラーが人物の消失やフレーム全体の停止を引き起こす | 通常のThree.js描画を継続し、人物はアイコンへ戻す。失敗したviewを破棄し、有限回の再試行へ移す。分割の片側だけの成功で再試行予算を戻さない。[gaussian-runtime-recovery.test.ts](../tests/unit/gaussian-runtime-recovery.test.ts)、[gaussian-render.spec.ts](../e2e/gaussian-render.spec.ts) |

修復は同じ内容IDに対応する検証済みバイト列を使用する。正常なファイルを再書き込みしない。対象外の素材を容量計算に含め、切り詰められた画像を元サイズへ戻す場合も保存上限を超えないことを試験した。

## Gaussianのエラー処理

依存は Three.js 0.187.0 と Spark 2.4.0 の固定版を使用する。[WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html)、[Object3D](https://threejs.org/docs/pages/Object3D.html)、[SparkRenderer](https://sparkjs.dev/docs/spark-renderer/) の公開APIとインストール済みの実装を確認した。

Three.jsのrenderとdispose、およびSparkのLoD・ソート・autoUpdateをそのまま使う。公開 `update()` のPromiseだけを捕捉する方法では、描画開始後にSpark内部が起動する非同期処理の失敗を回収できない。Spark 2.4.0に公開のエラー通知APIがないため、内部の `dropErrorIfDisposed` に限った小さなadapterで、現在のviewのエラーをGaussianRuntimeへ通知する。

adapterは必要なメンバーの型と形を検査する。形が変わった場合はview作成を失敗させ、同じ代替表示へ移る。破棄済みviewの遅い失敗は無視する。Sparkを更新する際は、この契約と実際の `onBeforeRender` を使う回帰試験を確認する。

ロード済みsourceを初めて認識した時点から、GPUとworkerの準備に15秒の期限を設ける。失敗後は既存のRetryBudgetで500ms、2,000ms後の最大2回を試す。復旧した描画が5秒間継続したときに再試行予算を戻す。準備が遅いことだけで予算が戻らないよう、経過時間はreadyになった時点から測る。

## 状態と遷移の確認

[明示的な状態管理](https://statecharts.dev/benefit-explicit.html)と[状態遷移を対象にしたレビュー](https://quickchat.ai/post/implicit-state-machines-hide-bugs-that-line-by-line-review-approves)を参考に、フラグの読み書きだけでなく、イベントの順序と各状態からの終了経路を確認した。

GaussianViewPreparationの `ready`、`pending`、`failed` を、判別可能なunionの5状態へ置き換えた。`startedAt` は準備中と更新待ちに、`error` は失敗にだけ属する。状態の置換を `transition()` に集約し、その更新を始めた状態オブジェクトと現在の状態が一致する場合だけ非同期結果を反映する。clearとタイムアウトはこの所有権を失効させる。

| 現在の状態 | イベント・条件 | 遷移先と動作 |
|---|---|---|
| waiting-source | ロード済みsourceがまだない | 待機を継続する。準備期限は始めない |
| waiting-source / preparing | 視点の選択・ソート・予算・表示内容が一致 | readyへ進む |
| waiting-source / preparing | 準備の更新が必要 | pending-updateへ進む。初回の開始時刻を保持する |
| pending-update | 所有権のあるupdateが完了 | preparingへ戻り、実際のLoDと表示を次の描画で再確認する |
| pending-update | 所有権のあるupdateが失敗 | failedへ進み、次の描画で有限再試行へ渡す |
| preparing / pending-update | 初回開始から15秒経過 | failedへ進み、古いupdateの所有権を失効させる |
| 任意の状態 | clear・viewの破棄 | 管理対象から外す。遅い完了・失敗は無視する |

更新の完了だけではreadyにしない。複数回のupdateで15秒の期限を延ばさず、期限切れ後の完了がGPU textureを初期化しないことを[準備状態の試験](../tests/unit/gaussian-view-preparation.test.ts)で確認した。

| 対象 | 維持する条件 | イベント順序の検証 |
|---|---|---|
| Discord再同期 | 通信が正常な再取得中もライブイベントを反映し、後のスナップショットで巻き戻さない | 取得中の参加・連続更新・退出・発話を実AppEngineへ適用する。別チャンネルと古い接続世代は除外する |
| 発話保留 | 未確認の参加者は発話中として表示せず、参加が確認できたときだけ期限内の最新状態を採用する | absent/staleの再参加、STARTからSTOPへの更新、退出・期限切れ・切断を確認する |
| 手動カメラ | APIで指定したMANUAL保持、予約待ち、期限付きショット、HOLDを区別する | 予約の取り消しだけがAUTOへ戻る。設定変更は確定済み期限とHOLDを保つ |
| Misskey一時停止 | 設定のenabledやscopeと、操作者のpauseは独立した状態である | 待機中の設定や環境パッケージが後から確定してもpauseを維持する |
| 設定保存 | 検証中のライブイベントと、保存対象の状態変更を混同しない | await後に世代を再検査し、同期した変更と保存の失敗だけを巻き戻す |
| HTTP操作 | 要求の所有者と接続世代が一致する結果だけを採用する | 切断・本文の停止・期限切れ・遅い成功を確認し、結果不明の変更は再同期する |

## 検証記録

基準コミットと修正後を同じBun 1.4.4で比較した。以下は最終版に対するローカル検査の結果。CIは [修正ブランチ](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions?query=branch%3Afix%2Fbroadcast-robustness-audit) の同じHEADを確認する。

| 検査 | 結果 |
|---|---|
| 型検査 | 成功 |
| 単体・結合試験 | 596件中584成功・12失敗、117ファイル、154,823 assertions。既存の環境制約による12失敗と一致 |
| 追加した回帰試験 | 基準557件から596件へ39件増加。既存試験への遷移列追加も実施 |
| 実行ファイルのビルド | Linux用standaloneのビルド成功。web資産12件を内包 |
| 実行ファイルのsmoke | PATHを空にして単体コピーを起動し、HTTP・内包資産・SQLite設定と座席の保存と再起動を確認 |
| 実ブラウザー | ローカルでは起動時のAF_UNIX制限で未実行。追加した実Spark故障注入と既存描画試験はCIで確認する |

ローカルの基準コミットでは `bun run check` が545成功・12失敗だった。失敗は既存のIPC模擬試験がAF_UNIXのlistenを作成できない環境制約による。ダウンロードしたChrome for TestingでもAF_UNIX socketの作成で起動が停止する。いずれも実行できた試験の成功には数えず、skipや時間上限の緩和は追加しない。

## 残る検証範囲

実際のDiscordデスクトップアプリ、WindowsのOBS/CEF、配信用PCの実GPU、長時間の実放送はこの監査では検証していない。CIのソフトウェア描画や仮想2時間のドメイン試験を、その代わりとして扱わない。

運用環境での確認は既存の [配布候補の確認](release-checklist.md) と [受け入れ条件](acceptance.md) に従う。今回の修正は本番運用に関わる故障経路を減らすもので、未発見の不具合がないことや実放送での可用性を保証するものではない。

## 再実行

```sh
bun install --frozen-lockfile
bun run check
bun run build:exe
bun run smoke:exe
bunx playwright install --with-deps chromium
bun run test:e2e
```

Windowsでは `bun run package:windows` と `bun run verify:package` も実行する。再現試験の期待値を弱めず、変更と同じコミットの結果を保存する。
