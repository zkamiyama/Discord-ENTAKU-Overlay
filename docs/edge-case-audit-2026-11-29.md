# 2026-11-29 追加エッジケース監査

## 対象と結果

前回の堅牢性修正 `81a1ed016b71d1da22eefcba9416c1353a0ada1c` を起点に、操作の競合、購読の失敗、複数素材の破損、通信と画像処理の未完了を追加監査した。放送中のカメラ操作を止める経路、購読できないチャットから紹介カードを表示する経路、正常なバックアップから復旧できない経路を再現して修正した。診断と素材読込が待機したままになるケースも修正した。

前回の [push CI](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46213757268) と [PR CI](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46213764858) は、Linux・Windows各596件とブラウザ94件が成功していた。今回の再現試験はその実装に残っていた順序依存と未完了の経路を対象にしている。

監査開始時に最新のmainを確認した。`e2ab9824d0fe2e92bcd0146e8d07c844dd62328a` は既存PRの統合であり、treeは `21529a7` と同じ `1919e5b7c1d1a37f7f91e9c9b74fe34fbedac3f6` だった。修正は引き続き `fix/broadcast-robustness-audit` と [PR #10](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/pull/10) で確認できる。

## 再現した問題

### 緊急カメラ操作が設定の検証を待つ

スタジオ設定の検証を待機させると、後から送ったHOLD・全景・個別カメラも同じWorkQueueで待たされた。放送中の映像を操作者が切り替えられなくなる。

これらの同期的なカメラ操作はwriterを待たずに実行するようにした。操作でrevisionが進むため、先に検証を始めていた設定は確定直前の再検査で409となり、後からカメラを巻き戻さない。設定保存の単一writerとSQLiteの確定処理は引き続き使用する。

要求IDは受付済みの処理が所有する。同じ内容の再送は処理結果を共有し、異なる内容のID再利用を拒否する。これにより、即時操作を追加しても二重実行や手動ショットの期限延長を起こさない。[camera-command-priority.test.ts](../tests/integration/camera-command-priority.test.ts)で、設定検証の待機中に実HTTP経由で操作し、古い設定が後から確定しないことを確認する。[command-request-ownership.test.ts](../tests/unit/command-request-ownership.test.ts)はwriter待機中のID所有、同内容の結果共有、受付満杯・取消・停止後のID解放を検証する。

### チャット購読の失敗後に紹介カードが表示される

`MESSAGE_CREATE` の購読ACKを待つ間にイベントが届き、紹介ノートのHTTP取得が始まることがある。その後に主購読がタイムアウトしても、取得待ちの所有権が残り、遅い成功応答からカードを表示していた。カードがすでに表示されている場合も残った。いずれも紹介元の削除・編集を受信できない状態である。

主購読の失敗時にチャットの世代を更新し、依存するNoteIntroductionFeedへresetを通知する。表示中のカードと取得待ちを取り下げ、旧イベントハンドラーと遅いHTTP完了を無効にする。任意のUPDATE・DELETE購読だけが失敗した場合の既存動作は維持する。

[vc-chat-feed.test.ts](../tests/unit/vc-chat-feed.test.ts)は実NoteIntroductionFeedを接続し、取得待ち中・表示済みの双方で旧実装の失敗を確認した。主購読失敗後の再startと、再start後に届く旧購読の失敗も独立レビューで確認した。

### 複数の素材索引が壊れるとバックアップから復旧できない

StudioBundleまたはGaussianAssetの索引を2件破損させて再起動すると、正常な環境パッケージを使っても復旧できなかった。各素材の修復は自分の古い索引を除外して容量を計算するが、もう一方の壊れた索引で失敗するため、取り込む順序を変えても完了しない。

同じ種類の修復対象をまとめて検証し、その全IDについて検証済みの容量へ置き換えてから公開するようにした。既存の論理ファイル単位の容量上限を保ち、対象外の素材を無条件に無視しない。同じIDを複数回指定しても容量を重複計上しない。

素材全体を一つの原子トランザクションとして扱う変更ではない。途中の公開が失敗した場合、それまでに完成した不変素材を再利用し、再起動後に再試行できる。設定の適用は従来どおり全素材の公開と検証に成功した後だけ行う。

[environment-package.test.ts](../tests/integration/environment-package.test.ts)で複数破損からの復旧を確認し、[studio-store.test.ts](../tests/integration/studio-store.test.ts)と[gaussian-store.test.ts](../tests/integration/gaussian-store.test.ts)で全件検証、容量の事前拒否、重複ID、途中失敗後の再試行を確認する。

### 診断とスタジオ読込が終了しない

診断HTTPの本文を途中で止めると、共有されたpendingが解放されず、その後の手動更新と自動更新も進まなかった。再接続前に取得を始めた診断情報が、新しい接続へ反映されるケースも再現した。スタジオのファイル本文が止まると、取込検証も終了しなかった。

raw Responseを返していたlocalFetchを、本文の読み取りまで管理するlocalJson・localBlobへ置き換えた。既存の接続世代、取消、期限の管理を診断・プリセット一覧・スタジオ素材・診断書き出しにも適用する。JSONの取得は15秒、大きな素材と書き出しは120秒で待機を終了し、本文の取得元を取り消す。

[diagnostics-feed.test.ts](../tests/unit/diagnostics-feed.test.ts)は期限後の再取得と旧接続の応答除外を検証する。画像が404の場合のように、本文を読まずに失敗を返す経路でも、内部のsignalを取り消してreaderを解放する。

モデルの通信が終わった後にも終了しない経路があった。実GLTFLoaderを通してDracoのデコード完了だけを止めると、取消後も待機し、decoderと一時URLを解放できなかった。Three.js 0.187.0の[LoadingManager.abort](https://threejs.org/docs/pages/LoadingManager.html)と[DRACOLoader](https://threejs.org/docs/pages/DRACOLoader.html)の公開API・実装を確認した。managerのabortは対応するloaderの通信に作用するが、worker終了だけでは未完了のデコードPromiseがsettleしない。

標準GLTFLoaderとdecoderを継続使用し、デコード待ちに120秒の期限と呼出元の取消を適用する。manager.abortとdecoder.disposeで終了処理を行い、遅れて完成したモデルは公開せず破棄する。独自のglTF解析・デコードは追加しない。[studio-loader-cancellation.test.ts](../tests/unit/studio-loader-cancellation.test.ts)で、本文の停止とnative decoderの未完了を検証する。Dracoの試験はデコード完了コールバックを差し替え、完了しない状態を再現する。

Dracoの先行preloadは初期化Promiseを呼出元へ返さないため、圧縮bufferが届く前の取消で未処理のAbortErrorも再現した。公開preloadを遅延する小さなサブクラスを使い、実際のnative decodeが初期化Promiseを所有してからcodec取得を始める。内部デコーダーの実装やprivateメンバーには変更を加えない。

### 画像デコードとプレビュー終了の資源所有権

アバター画像の本文やデコードが完了しない場合、編集画面の待機が終わらなかった。表裏のプレビュー画像をコピーする途中で画面を閉じると、片面のコピーが止まったまま、先に完成したもう片面を解放できないケースもあった。

画像の取得・本文・デコードを期限の対象にした。取り消せないネイティブのデコードは、呼出元の待機を終了し、遅れて完成したbitmapをcloseする。プレビューのコピーも取消と15秒の期限を共有し、片面の失敗で完成済みのもう片面を解放する。正常に受け渡した画像は呼出先が所有し、後の取消によって共通処理が閉じない。

[studio-client.test.ts](../tests/unit/studio-client.test.ts)、[image-decode.test.ts](../tests/unit/image-decode.test.ts)、[avatar-preview.test.ts](../tests/unit/avatar-preview.test.ts)で、未完了、取消、遅い成功、正常な受け渡しの違いを検証する。

### 外部KTX2テクスチャの欠落を読込成功として扱う

glTFが相対パスで参照する外部KTX2テクスチャは、KTX2LoaderのFileLoaderを通る。そのmanagerにモデル素材のURL変換が適用されておらず、取得済みblobへ解決できなかった。GLTFLoaderはこのテクスチャ失敗を受けてもmaterial.mapをnullにしてモデルを返すため、欠けた表示を採用していた。

固定のローカルcodec URLとモデル素材の参照を区別した。codecは正確に一致する既定パスだけを許可し、外部テクスチャはモデルのLoadingManagerで取得済みblobへ解決する。ネイティブのtranscode失敗もmanager.onErrorには届かず成功扱いになることを再現したため、[KTX2Loader.loadの公開onError](https://threejs.org/docs/pages/KTX2Loader.html)を捕捉する小さなサブクラスで記録する。参照拒否と読込・transcode失敗は候補モデル全体の失敗として報告する。

[studio-ktx-routing.test.ts](../tests/unit/studio-ktx-routing.test.ts)は実GLTFLoader・KTX2Loader・FileLoaderを使い、ネイティブのtranscode workerとの境界だけを置き換える。正常な相対参照に加え、欠損ファイル・外部URL・transcode失敗を検証する。パーサーやテクスチャ形式の独自実装は追加しない。

## 状態遷移で確認した条件

| 対象 | イベントの順序 | 維持する条件 |
|---|---|---|
| カメラと設定 | 設定検証開始→緊急操作→設定検証完了 | 緊急操作を即時反映し、古い設定を確定しない |
| 紹介カード | CREATE→紹介取得→主購読失敗→遅い取得成功 | 購読を失った世代からカードを公開しない |
| 素材復旧 | 複数索引の破損→再起動→検証済みバックアップ | 修復対象同士の索引検査で復旧を妨げず、容量上限を守る |
| 診断情報 | HTTP開始→再接続→旧HTTP完了 | 新しい接続へ古い診断を反映しない |
| 画像 | デコード開始→取消または期限→遅い成功 | 呼出元を解放し、所有者のない画像を閉じる |
| 画像 | デコード成功→呼出先へ移譲→後の取消 | 受け渡し済みの画像を共通処理が閉じない |
| モデルのテクスチャ | glTF解析→KTX2の相対参照→素材またはcodecの取得 | 正常な参照を解決し、欠落を成功として採用しない |

## 検証と限界

以下は追加修正を含むローカル検証の結果である。

| 検査 | 結果 |
|---|---|
| 型検査 | 成功 |
| 単体・結合試験 | 631件中619成功・12失敗、123ファイル、155,020 assertions |
| 既存の失敗との比較 | 12件すべて前回と同じAF_UNIX制限のIPC模擬試験。失敗した試験名も一致 |
| 回帰試験の追加 | 前回596件から35件追加。今回の追加試験はすべて成功 |
| 実行ファイルのビルド | Linux standalone成功。Web資産12件を内包 |
| 実行ファイルのsmoke | PATHが空の状態で単体コピーを起動し、HTTP・内包資産・SQLite設定と座席の保存・再起動を確認 |

今回の修正と同じHEADの結果は[ブランチのCI](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions?query=branch%3Afix%2Fbroadcast-robustness-audit)とPRのChecksで確認する。前回の596件成功を今回の成功として扱わない。

実際のDiscordデスクトップ、WindowsのOBS/CEF、配信用PCの実GPU、長時間の実放送は今回の監査でも未検証である。ローカル環境のAF_UNIX制限で実行できないIPC模擬試験とChrome起動は、Linux・Windows・ブラウザのCIで別途確認する。環境制約を避けるためのskipや試験時間上限の緩和は追加しない。

Misskey streamの停止後の遅延処理、設定変更と再接続、紹介元の通常の編集・削除、設定保存中のライブイベント、座席保存の失敗後の再試行も確認した。これらでは今回追加で修正すべき重大不具合を再現していない。
