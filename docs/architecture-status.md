# アーキテクチャの現状

この文書と同じコミットの実装を説明する。接続・操作・保存・描画に関わる監査修正とDockのMisskey設定は、[PR #10](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/pull/10)でmainの`535a2f3`へ統合済み。その後、mainのCI成功時にWindows実行ファイルをプレリリースへ自動公開する処理と、Dockでメンバーを選んで席を予約する処理を追加した。配布への反映は[リリース](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/releases)に記載されたコミットで確認する。

最新HEADの検証結果は[GitHub Actions](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions)で対象コミットの実行を参照する。再現条件と回帰試験は[追加エッジケース監査](edge-case-audit-2026-11-29.md)と[前回の堅牢性監査](broadcast-robustness-audit-2026-11-29.md)に記録した。過去の合格を新しいHEADへ流用しない。[2026-11-27の引き継ぎ](handoff-2026-11-27.md)はa160eac／67bac9e時点の記録として保持する。

## 構成

| 層 | 主な所有者 | 役割 |
|---|---|---|
| 通話入力とドメイン | Discord provider、AppEngine | 参加者、発話、席、カメラ計画を更新する。席のない退出者の履歴を解放する |
| 席の事前予約 | SeatAllocator、SeatReservationPanel | IPCで取得した名前・ID・アイコンの参照先をVCごとに最大512人保存する。履歴からの選択とID指定で未入室の席を予約できる。入室権限の確認には使わない |
| 公開ノート | MisskeyStream、MisskeyFeed | 匿名hashtag購読、有限の補完、審査、表示上限（初期30件）＋待機60件、削除と期限を扱う。表示時間0秒では時間切れがなく、上限に達すると表示順の最古カード（投稿者上限では同じ投稿者の最古カード）を置き換える。表示設定の保存では適格なカードを保持する。通話状態や録画へ本文を入れない |
| ノート紹介 | VcChatFeed、NoteIntroductionFeed | チャットの新しいURLから公開ノートを取得し、表示1件と最新の取得待ち1件を管理する。Dockで終了する |
| 設定操作 | WorkQueue、SettingsService | 受付数と要求の寿命を管理し、素材検証後に状態変更と保存を実行する |
| 環境の共有 | EnvironmentService、environment/package | 現在の設定と素材をZIPで移す。確認後の競合を検査し、保存時の出演者は独立したプレビューへ渡す |
| 保存 | SettingsStore、SessionWriter | SQLiteへ設定と現在の座席を同時に保存する。通常の座席保存はチャンネルごとの最新変更へまとめる |
| 素材 | AvatarStore、StudioStore、PresetStore | 内容で識別する素材、named preset、インポート検査を扱う |
| 状態通信 | StatePublisher、StateReceiver、StudioClient | 全状態と差分を検証し、欠落時に再同期する。古い接続からの応答を反映しない |
| 表示状態 | OverlayScene、ScenePresentation、StudioVisual | 完成済みのスタジオとカメラを組み合わせ、参加者・発話を継続更新する |
| 資源 | ResourceCache、StudioModelRegistry、AlphaFieldQueue | 共有参照、所有者による取り消し、遅れて完了した資源の破棄を扱う |
| 描画 | ProgramRenderer、GaussianRuntime | 世界座標の影・反射対象を共有し、視点ごとのLoD・ソート・描画先を管理する |

ライブラリはThree.js 0.187.0、Spark 2.4.0、fflate 0.8.3に加え、MFMを静的テキストへ変換するため`mfm-js 0.28.0`を使用する。保存はBun 1.4.4標準の`bun:sqlite`を使う。[ADR 0026](adr/0026-state-stream-and-resource-ownership.md)、[ADR 0027](adr/0027-durable-settings-and-command-transactions.md)、[ADR 0028](adr/0028-render-generation-and-screen-halo.md)、[ADR 0029](adr/0029-public-hashtag-cards.md)、[ADR 0030](adr/0030-tilted-cards-and-phrase-moderation.md)、[ADR 0031](adr/0031-screen-parallel-cards.md)に判断と代替案を記録した。

## 障害時の動作

差分の連番が途切れた場合は最後の確定状態を残し、全状態を要求する。同期が戻るまで編集コマンドは送らない。接続の置換で古いHTTP要求とハンドラーを終了し、成功したか不明な変更操作を自動再送しない。最初の状態を待つ間はSTATE_WAITING、同期を失った場合はSTATE_STALEを報告する。

保存などwriterを使用する操作の受付上限は実行中を含め8件。待機中の要求が取り消されたら受付枠を解放する。すでに始まった保存操作はcommitまたはrollbackまで完了させる。競合はHTTP 409、書込み失敗は500、入力や素材の検証失敗は422で返す。停止時も実行中の変更と最後の座席保存を待つ。mode・全景・個別カメラはwriterを待たずに実行し、そのrevision変更によって古い設定の確定を拒否する。要求IDは待機中も予約し、同じ内容の再送は結果を共有する。

Dockの変更操作、設定・診断・一覧の取得はHTTP本文の読み取りも含め通常15秒、素材・環境パッケージの大きな転送は120秒で待機を打ち切る。変更結果が不明な場合は再同期を要求する。接続に属する取得は旧接続の応答を除外する。Misskeyのclear/pauseは永続設定のwriterを待たずに実行し、一時停止は設定変更後も明示的な再開まで保持する。

席予約はBotを使わず、操作する人が接続中のVCを対象とする。候補にはIPCで取得した名前・ID・アイコンを使う。「IDから追加」では未取得のIDも予約でき、管理用の名前も任意で指定できる。管理用の名前はDiscordの人物情報と分け、実際に同じIDの人が入室してから名前とアイコンを更新する。まだ取得したことのない人の列挙や、IDの存在、現在の入室権限の確認はできない。選択UIは読み込み・操作待ち・送信中・失敗などを明示した状態で管理し、VCやセッションの切り替えと画面を閉じた後の応答を区別する。予約追加は現在の入室者へ先に席を割り当ててから実行し、全員分の予約とSQLite保存を同時に確定する。失敗時はカメラ・席・revisionを元に戻す。[操作と保存範囲](seat-reservations.md)を参照する。

スタジオの候補が失敗しても、完成済みの表示とカメラ計画を保持する。同じ設定のスタジオ読み込みと画質処理は500ms、2,000ms後に最大2回再試行する。画像workerは64件の受付上限と15秒のタイムアウトを持ち、実行中の処理を取り消した場合はworkerを終了する。画像の取得・デコードとプレビューのコピーにも15秒の期限を設け、遅れて完成したbitmapを閉じる。GLTFLoaderのデコード待ちは120秒または取消で終了し、標準manager・decoderの終了処理と遅れて完成したモデルの破棄を行う。

モデル素材のURL変換と固定codecの取得先を区別し、外部KTX2テクスチャも取得済みの素材へ解決する。テクスチャ参照の拒否や読込失敗を候補モデル全体の失敗として扱う。Dracoは公開preloadを遅延し、native decodeが初期化Promiseの取消と失敗を受け取る。[追加監査](edge-case-audit-2026-11-29.md)に標準APIの制約と回帰試験を記録した。

3DGSは元の大きさのSplatから発話マスクを作り、画面上の距離計算で外側グローを生成する。新しい視点はLoDとソートの準備を進め、初回から描画予算内の選択を使う。分割画面では各描画先の実画素viewportを復元する。[描画パイプライン](render-pipeline.md)と[発話グロー](gaussian-speech-glow.md)に詳細を記載する。

Gaussianの準備・描画・非同期更新が失敗した場合は通常シーンの描画を継続し、人物をアイコンで表示する。ロード済みsourceを認識した後の準備は15秒で打ち切る。500ms、2,000ms後の最大2回を再試行し、全視点でreadyとなってから5秒間正常だった場合に予算を戻す。Spark 2.4.0の非同期エラーを回収するadapterの制約は[監査記録](broadcast-robustness-audit-2026-11-29.md#gaussianのエラー処理)を参照する。

Misskeyはsocketのopenと購読ACKを区別し、切断時に表示と待機を消してから再接続する。補完は最近2分、最大100件×3要求に限定し、埋まらない欠落をUIへ表示する。HTTP 429の`Retry-After`は1時間を超えても期限を保持し、再接続後も早く再試行しない。待機中に停止した場合はタイマーを取り消す。表示対象の削除・編集通知でも即時取り下げる。既存の通信と別の購読を使い、古い接続のHTTP応答・イベントは無効にする。[利用・調査記録](misskey-hashtag-cards.md)に実接続で確認できた範囲を記載した。

DockのMisskey欄は受信先とハッシュタグを初期表示で開き、表示・除外の詳細設定を折りたたむ。ホスト名だけの入力をHTTPS URLへ補完し、タグ先頭の`#`・`＃`を取り除いてから既存の設定APIへ送る。接続先とタグはサーバーと共通の検証関数で保存前に検査する。設定保存中もDockのpause・clearは独立して送信し、古い制御応答や画面を閉じた後の応答で結果表示を更新しない。

除外されたノートは専用のDock用APIで直近100件を確認できる。除外理由と短い本文プレビューをメモリに保持し、Overlayの状態通信やSQLiteへ追加しない。本文の公開可否は除外理由とは独立して検査し、非公開・CW・センシティブの本文を履歴へ入れない。Dockは一覧を開いている間だけ取得し、購読先の変更や接続終了後に古い応答を表示しない。

Misskeyカードは共有PlaneGeometryを使い、各ビューの画面と平行に表示する。XYZの装飾回転とカードごとの位置へのlookAtを除き、画面端でも文字と辺を水平・垂直に揃える。SPLITの左右やカメラアニメーションで前のビューの姿勢を流用しない。反復判定は長い歓声・笑いを許可し、長さ・文字の種類・回数・全文に占める割合が条件を満たすフレーズの連続反復を除外する。

VCチャットのURLによる紹介は独立したDOMカードで、画面幅80%・高さ最大50%へ全文を収める。カメラやSPLITの描画先に依存せず、文字サイズの計測後に画面下端から入場する。古い計測の完了で新しいカードを露出させない。Dockで保存した許可先と公開範囲を確認し、遅い旧応答で表示を上書きしない。

紹介元の削除ではその投稿に対応するカードと取得待ちを取り下げる。同じ投稿のURLを編集し、取得中に表示中のURLへ戻した場合は、途中の取得を取り消す。切断・主購読の失敗・手動の取り下げでも待機処理を取り消す。主購読の失敗時は旧イベントの世代を失効させ、表示中のカードも取り下げる。紹介設定はDockの通常フォームからSQLiteへ保存する。複数のDockを開いた場合は設定を同期し、未保存の入力を保持したまま保存時の競合を検査する。[利用手順](note-introduction.md)と[ADR 0033](adr/0033-vc-note-introduction.md)を参照する。

## データの移行

現在の環境を他のPCへ渡す場合は[環境パッケージ](environment-package.md)を使う。設定に加え、参照中の画像・StudioBundle・GaussianAssetと保存時の人物情報をZIPにまとめる。Discordの保存アイコンは独立したプレビューにだけ使用し、ライブ側は現在のDiscord画像を使う。素材を検査・公開してから設定を確定するため、失敗や確認後の競合で現設定を部分的に置き換えない。[ADR 0032](adr/0032-portable-environment-packages.md)に詳細を記録した。

可変設定と座席セッションの保存先は`data/settings.sqlite`。初回だけ`scene.json`、`avatars.json`、`preset-state.json`、`sessions/demo`、`sessions/ipc`を検証して取り込み、元ファイルは保持する。素材とnamed presetはそれぞれの既存フォルダに残る。バックアップするときはアプリを終了し、素材を含む`data/`全体を保存する。

スタジオ設定は参照bundleの実ファイルの長さとハッシュも検証してから保存する。同じ内容IDの素材が破損している場合は、検証済みの同じ素材を再取り込みして復元できる。環境パッケージ内のStudio・Gaussian素材は種類ごとにまとめて検証・容量計算し、複数の索引が破損した場合も修復する。正常ファイルは再書き込みせず、復元後の容量にも保存上限を適用する。途中の公開が失敗した場合は完成済みの素材を再利用して再試行でき、全公開成功前に設定を確定しない。

設定世代と座席行のversionで別プロセスの上書きを検出する。設定変更で現在の座席も変わる場合は、同じSQLiteトランザクションで保存する。保存失敗時はカメラ計画やrevisionを含むAppEngineの状態も戻す。通常の座席保存は変更内容と設定世代の確認を分け、設定だけの変更で保存済みの全チャンネルを書き直さない。

メンバー候補の履歴は座席セッションへ保存するが、通常の状態配信と匿名の診断記録へ含めない。予約中の人の名前はDockに表示し、環境パッケージでは参照される人の情報にだけ使う。発話イベントごとの保存判定はセッションIDとrevisionで行い、変更したセッションの履歴だけをコピーする。保存失敗の再試行と設定世代による古い書き込みの拒否を保つ。

初回DBは完全に作成・closeした一時ファイルをhardlinkで公開する。hardlinkを使えないファイルシステムではSETTINGS_PUBLISH_FAILEDで停止し、移行候補と旧データを残す。公開済みDBの破損や未知のschemaを検出した場合は起動を失敗させ、旧JSONへ暗黙に戻さない。初回公開後のdirectory fsyncは実装していないため、初回の電源断耐性を検証済みとは扱わない。

## 検証

| 対象 | 自動試験の範囲 |
|---|---|
| 保存・再起動 | 一度だけの移行、元JSONの保持、別プロセスとの競合、設定と座席の同時保存、SQL途中失敗、強制終了からの復旧 |
| 席の事前予約 | 検索・複数選択・ページ送り、VCやセッションの切り替え、古い応答の排除、二重要求、満席、保存失敗時の全件取消、再起動後の名前と席、入室時の席引継ぎ、診断記録の匿名化 |
| 環境パッケージ | 空環境への素材と設定の復元、元ID・相対参照、ZIP破損・展開量・欠損、SQL失敗と確認後の競合、再起動後の再配布、ライブと保存プレビューの分離、Discordアイコン更新・削除 |
| 通信 | 不正な全状態・差分、連番の欠落、旧接続の遅延イベント、編集要求の取り消し、受付上限、停止処理 |
| Misskey | 範囲・MFM・重複・歓声とフレーズ反復・投稿者上限・期限、再接続と429、長いRetry-After、型不正なvisibility、補完cursor、遅延応答、削除と反復過負荷、実Overlayの30枚とSPLIT、画面端の辺の水平・垂直、カメラ移動・roll・左右描画順・非一様scale、3DGS人物との描画順序 |
| ノート紹介 | URL許可先、匿名公開範囲、全文と寸法、遅延応答、紹介元URLを戻したときの取り消し、取り下げと古いrevision、独立購読、フォーム設定、複数Dock間の設定更新と競合、計測が完了する前の表示防止、保存失敗、再起動、環境パッケージとの往復 |
| 資源と非同期処理 | 最後の参照解放、古い候補の取り消し、遅れた成功・失敗、worker異常・タイムアウト、描画状態の復元 |
| 長時間のドメイン更新 | 16話者、仮想2時間の更新。有限のカメラ値、席予約、診断履歴の上限 |
| ブラウザ描画 | 初期状態待機、GLB発話停止、Gaussianの発話・遮蔽・複数話者、分割の逆向き視点、CUT、リサイズ、描画予算、ポストエフェクト |
| 配布 | Linux／Windowsで型検査・単体結合・実行ファイルビルド・起動確認。WindowsでZIP作成と内容検証 |

保存までを反映したae208c2の[CI](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46028554489)はLinux／Windowsそれぞれ393テスト、実行ファイルのビルド、SQLite保存・再起動のsmokeに成功した。Windowsの配布ZIP検証も成功した。この記録より後のGaussian変更を含む結果は、同じHEADのChecksで確認する。

修正前の`63ecf04`に対する[CI 46110114682](https://github.com/zkamiyama/Discord-ENTAKU-Overlay/actions/runs/46110114682)は終了している。Linux／Windowsの各553テスト、実行ファイルのビルドとsmoke、Windowsの配布ZIP検証、browser (1)は成功した。browser (2)は43件成功・1件失敗で、ノート紹介の試験が90秒でタイムアウトした。CI全体の成功とは扱わない。

`21529a7`までの修正は[安定性監査](stability-audit-2026-11-29.md)、`81a1ed0`までは[生放送向け堅牢性監査](broadcast-robustness-audit-2026-11-29.md)、それ以降は[追加エッジケース監査](edge-case-audit-2026-11-29.md)に記録する。ローカル`bun run check`では既存のIPC模擬試験12件がAF_UNIXのlistenで停止しており、全体検査の成功とは扱わない。環境制約のためのskipやテスト上限の緩和は追加していない。修正後の全体判定は修正を含むコミットのCIで確認する。

実GPU、実際のDiscordデスクトップアプリ、WindowsのOBS/CEF、長時間の実配信は未検証。仮想時間の試験は実時間でのGPU資源やOBSの出力fpsの測定ではない。

## 性能の確認

状態同期は`bun run bench:state`で全状態との一致とJSONの転送量を比較できる。3DGSの発話グローは同じ合成人物・視点・選択Splat数で、描画後のreadPixels完了までを含めて比較した。条件と生の値は[比較記録](measurements/architecture-refactor.json)に保存する。フレーム送信だけの時間をGPU完了時間として扱わない。

発話グローの同じ条件は`bun run bench:gaussian-speech --software`で再実行できる。比較対象のcheckoutを使う場合は`--repository`、出力先は`--output`で指定する。実GPUを測る場合は`--software`を外す。ソフトウェア描画を検出した場合は、その実行を実GPUの測定として保存せず停止する。

SwiftShaderによる単一条件の比較は、そのソフトウェア描画環境での結果である。実GPUのfps、ネットワーク圧縮後の転送量、実配信全体の改善率へは置き換えない。

## 再実行

```sh
bun install --frozen-lockfile
bun run check
bun run build:exe
bun run smoke:exe
bunx playwright install chromium
bun run test:e2e
bun run bench:state
```

Windowsでは続けて`bun run package:windows`と`bun run verify:package`を実行する。Linux上のPlaywrightにOS依存ライブラリが不足する場合は、CIと同じ`bunx playwright install --with-deps chromium`を使う。

変更を反映するときは最新のリモートHEADを確認し、GitHub Pluginでコミットを作成してexpected_sha付きでブランチを更新する。実装、試験、設計文書を同じHEADで照合する。

3DGS単体取り込みは素材軸+Z上/-X正面で正規化する。位置の入力範囲と机の自動成長上限を分離する。スタジオの衝突回避はモデル別に保存した保守的判定箱とプリミティブを共有し、サーバーのカメラ計算とクライアントの座席描画で同じ退避関数を使う。元のアバター位置は保存したまま保持する。GLBの自動生成箱は近似であり、専用COLLIDER_メッシュで調整できる。
