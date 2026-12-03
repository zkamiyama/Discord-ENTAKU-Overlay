# ENTAKU 開発資料

最新の作業状況と過去の実装記録を区別する。開発者・引き継ぎ担当者はまず次の文書を読む。

| 目的 | 文書 |
|---|---|
| 作業を再開する | [アーキテクチャの現状](architecture-status.md)（PR、構成、検証範囲、再現手順） |
| 今回の安定性修正を確認する | [2026-11-29 追加エッジケース監査](edge-case-audit-2026-11-29.md)（緊急操作・購読失敗・複数素材破損・未完了処理の再現と修正） |
| 現行の設計判断を理解する | [ADR 0026](adr/0026-state-stream-and-resource-ownership.md)（差分通信と資源所有権）、[ADR 0027](adr/0027-durable-settings-and-command-transactions.md)（保存と設定操作）、[ADR 0028](adr/0028-render-generation-and-screen-halo.md)（表示世代と発話グロー）、[描画パイプライン](render-pipeline.md) |
| 利用・開発環境を準備する | [起動とOBSへの登録](getting-started.md)、[ルートREADME](../README.md)、[開発ルール](../AGENTS.md) |
| 検証する | [診断と発話イベント再生](diagnostics.md)、[ブラウザCIの設計](ci-render-tests.md)、[受け入れ条件](acceptance.md)、[配布候補の確認](release-checklist.md) |

## 機能別

| 分野 | 文書 |
|---|---|
| 2D画像 | [カスタムアバター](custom-avatars.md)（調整、元画像の保存と編集、旧ハッシュ形式からの移行）、[シルエットによる席間隔と自動後退](adr/0044-image-silhouette-seating.md)（透明な余白、重なり許容率、幅が大きい人の配置） |
| 3DGS | [利用手順](gaussian-avatars.md)、[素材形式](gaussian-package.md)、[native geometry](gaussian-native-geometry.md)、[発話グロー](gaussian-speech-glow.md) |
| メッシュアバター | [glTF 2.0 PBRの取り込みと調整](mesh-avatars.md)、[発話表示](mesh-avatar-speech.md)、[ADR 0035](adr/0035-gltf-pbr-mesh-avatars.md)、[ADR 0046](adr/0046-editable-model-files.md)（元ファイルの保存と停止中の上書き）、[ADR 0038](adr/0038-mesh-screen-speech-cutout.md)（画面上の発話グローと本体の除外） |
| スタジオ・画質 | [スタジオ](studio.md)、[カードとスタジオの衝突回避](adr/0045-studio-card-collision.md)（アバターの退避を撤去、空洞を保つ判定、既存モデルの更新）、[露出](exposure.md)、[画質と机](quality-and-desk.md)、[ポストエフェクト](post-effects.md)、[カメラのモーションブラー](adr/0042-camera-motion-blur.md) |
| カメラ・席 | [肩なめの望遠化と話者を注視する横移動](adr/0043-telephoto-shoulder-and-reaction-slide.md)、[発話のテンポとリアクションカット](adr/0041-live-conversation-direction.md)、[カット切り替え時の演出](adr/0040-camera-switch-entrances.md)、[自動ワイドの俯瞰ループ](adr/0039-auto-wide-motion.md)、[メンバーを選んで席を予約](seat-reservations.md)、[RC.15](rc15-controls-and-camera.md)、[発話終了](rc11-speech-end.md)、[分割](rc10-dialogue-split.md)、[プリセットと席](rc12-presets-and-seats.md) |
| 環境の共有 | [環境パッケージ](environment-package.md)（書き出し・適用・保存時プレビュー・受け取り側での編集）、[ADR 0047](adr/0047-editable-environment-assets.md)（v2の元ファイル名、画像・3DGSの移行、編集済み素材の保護）、[ADR 0032](adr/0032-portable-environment-packages.md)（初期形式・整合検査・Discord画像の扱い） |
| Discord | [認証とスタジオ](rc13-auth-and-studio.md)、[VC-CHAT](rc14-vc-chat.md)、[チャット検証](vc-chat-probe.md) |
| ノート紹介 | [VCチャットからの紹介](note-introduction.md)（Dockでの設定・差し替え・取り下げ・全文表示）、[ADR 0033](adr/0033-vc-note-introduction.md)（変更通知と画面上のカード） |
| Misskey | [ハッシュタグ受信・3Dカード](misskey-hashtag-cards.md)（設定、制限、荒らし対策、実験）、[ADR 0029](adr/0029-public-hashtag-cards.md)（初期設計）、[ADR 0030](adr/0030-tilted-cards-and-phrase-moderation.md)（平面メッシュ、フレーズ反復）、[ADR 0031](adr/0031-screen-parallel-cards.md)（装飾の傾きを除き、各画面に平行な姿勢）、[ADR 0034](adr/0034-recency-layered-misskey-cards.md)（新着を前に描き、古いカードを奥へ移動）、[ADR 0036](adr/0036-content-sized-misskey-cards.md)（本文の行数に合わせたカードの高さ）、[ADR 0037](adr/0037-misskey-resume-and-web-updates.md)（行数制限の撤去、再開時の取得と画面更新）、[ADR 0045](adr/0045-studio-card-collision.md)（壁・床・天井を避けるカード配置と視点別の非表示） |

## 過去の検証記録

以下は記載された時点・コミットに対する記録であり、最新PRの合格を示すものではない。

| 文書 | 内容 |
|---|---|
| [2026-11-29 生放送向け堅牢性監査](broadcast-robustness-audit-2026-11-29.md) | `81a1ed0`までの接続・操作・保存・描画の修正。追加エッジケース監査の起点 |
| [2026-11-29 安定性監査](stability-audit-2026-11-29.md) | `21529a7`までの修正記録。前回の堅牢性監査の起点 |
| [2026-11-27 改修の引き継ぎ](handoff-2026-11-27.md) | PR #6の途中段階。実装a160eacと文書67bac9eの時点の失敗と調査 |
| [開発・検証状況](implementation-status.md) | 2026-11-09までのRC別の検証 |
| [3DGS検証記録](gaussian-validation.md) | 静的3DGS導入時の自動テストと測定 |
| [2026-11-10 監査](refactoring-audit-2026-11-10.md)、[進捗](refactoring-progress-2026-11-10.md)、[第2段階](refactoring-stage2-2026-11-10.md)、[完了記録](refactoring-completion-2026-11-10.md) | 以前のリファクタリングの経緯 |
| [ADR一覧](adr/) | 採用した設計と理由。新しい判断が古い判断を変更した場合は新しいADRを参照 |
| [測定資料](measurements/)、[ドメイン測定](benchmarks/) | 過去の測定値。コミット・環境・条件を確認して比較する |

引き継ぎを更新するときは、対象のブランチ・コミット、実施した検査、失敗した検査、未実施の検査、再開手順を記載する。古い検証結果はそのまま残し、新しい結果と混ぜない。
