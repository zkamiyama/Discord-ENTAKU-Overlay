# 描画パスの契約

対象はThree.js 0.187.0のWebGLRenderer。色変換、透過、深度を変更するときは、この順序と既存の画素回帰を一緒に確認する。

## 入力と出力

| 段階 | 色と透過 | 深度・レイヤー |
|---|---|---|
| World | HalfFloatのlinear HDR。露出測光もこの領域を読む | スタジオ・机。人物とunlit印刷面を除外 |
| SSGI・SSR・GTAO | HDRのまま効果を合成。SSRは受け手のマスクを再適用 | Worldの深度を使う。人物RGBは対象外 |
| OutputPass | AgX・露出を一度適用。ポスト処理へ渡す場合はlinear displayへ出力 | 元の深度を引き継ぐ |
| Display art | スタジオのunlit素材を露出なしで描き、除外設定がOFFの表示物を後から重ねる | 深度を書き戻してから描く。机を透過しない |
| DoF・Bloom | display-linearで計算。Bloomのしきい値は露出後の線形輝度 | DoFは設定に応じた深度と鮮明な範囲を使う |
| 彩度・コントラスト | アルファで除算してsRGBへ変換し、自然な彩度とコントラストを適用。最終RGBを再びアルファで乗算 | 透過ピクセルのRGBを残さない |
| FXAA・最終合成 | sRGB符号化済みの画像を使い、再度AgXを適用しない | Worldまたはポストの深度を最終画面へ戻す |
| 発話の外側グロー | DoF・Bloom・色調整・FXAAの後へ合成。本体の穴をぼかさない | 専用レイヤー8。元の身体マスクによる除外と机の深度を使う |
| 人物除外ON | 直描画時は最終段、分割時はDisplayCompositeで人物を重ねる | DisplayCompositeはsRGBを一度linearへ戻し、共有深度で描いて再符号化 |
| 左右分割 | 各パネルの完成画像を中央で合成。色変換は追加しない | 左右は実際の縦長アスペクト比で独立した深度を持つ |

露出は左右で共有する。影を更新するためのシーン世代と、露出の初期測光をやり直す世代は別にする。机の成長アニメーションで初期測光を毎フレーム繰り返してはならない。

## スタジオ画像と表示物の描画順

スタジオのunlit画像と、カード・2D画像・3DGSなどの表示物を同じ段階で描く場合は、`renderStudioAndDisplay`でスタジオを先に、表示物を後に描く。Three.js標準の`Camera.layers`で対象を分け、後半は`autoClear=false`で同じ深度を使う。ポストエフェクトへ表示物を含める場合と、効果を無効にした直接描画でこの順序を共有する。効果を利用できない場合や、効果の処理に失敗した場合も同じ順序で描く。

Misskeyカードは[ADR 0034](adr/0034-recency-layered-misskey-cards.md)の負の`renderOrder`で、新着を古いカードより前に、カード全体を人物より後ろに保つ。r187の透明ソートでは距離より`renderOrder`を先に比較するため、カードとスタジオのBLEND画像を同じ透明描画リストへ入れると、奥の画像がカードを上書きする。レイヤーごとに描くことで既存の新着順を保ち、シーン全体の独自透明ソートを追加しない。

OPAQUEとMASKのスタジオ素材は元の深度書き込みを保つため、手前にある部分がカードを隠し、MASKの抜けた部分にはカードが見える。BLEND素材は[ADR 0018](adr/0018-ipc-heartbeats-unlit-and-alpha-shadows.md)の取り込み方針を引き継ぎ、滑らかなアルファと`depthWrite=false`を維持する。BLENDのスタジオ画像は表示物より先に描くため、手前の半透明画像とカードを距離順に交互に合成する動作は対象外である。

標準APIの参照先は[Object3D.renderOrder](https://threejs.org/docs/pages/Object3D.html)、[WebGLRenderer.autoClear](https://threejs.org/docs/pages/WebGLRenderer.html)、[r187の透明ソート](https://github.com/mrdoob/three.js/blob/r187/src/renderers/webgl/WebGLRenderLists.js)、[GLTFLoaderのalphaMode処理](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/loaders/GLTFLoader.js)。

## 所有権と復元

OverlaySceneがシーンと参加者の配置を管理し、ProgramRendererが全ビュー共通のSceneEffectsIndexを所有する。カメラ別の描画ターゲット、ソート、LoD選択は共用しない。GLBの素材はStudioModelRegistryから参照し、配置ごとの変更可能なマテリアルと骨格は各インスタンスが所有する。詳細は[ADR 0026](adr/0026-state-stream-and-resource-ownership.md)と[ADR 0028](adr/0028-render-generation-and-screen-halo.md)を参照する。検証範囲は[アーキテクチャの現状](architecture-status.md)に記録する。

ProgramRendererが単独・分割レンダラーと標準照明を所有する。EffectTargetsは画面効果のターゲットを必要時に確保し、Three.js標準のsetSizeとdisposeを呼ぶ。読み込み中のスタジオ候補は表示中のスタジオと別の所有者である。

QualityRenderer、PostRenderer、DisplayComposite、SplitRendererは複数パスで変更した状態をsaveRenderStateで復元する。対象は描画先、キューブ面・mip、viewport、scissor、クリア色、背景、色空間、レイヤー、autoClear、影の自動更新である。正常終了・例外のどちらでも復元し、出力テクスチャの中身は解放しない。

viewportとscissorはRenderer全体の論理座標を先に復元し、最後にsetRenderTargetを呼ぶ。Three.jsが描画先ごとの実画素viewportを復元するため、分割パネルが全画面の大きさに引き伸ばされない。DPR、独自viewport、入れ子のパスを単体テストで確認する。

ScenePresentationは完成済みのスタジオ設定とカメラ計画を同時に表示へ反映する。候補の読み込み中・失敗時も参加者と発話は更新する。2D画像、3DGS、連動GLBの発話強度は共通のAvatarEnvelopeから取得し、Three.jsのMathUtils.dampに実際の経過時間を渡す。

3DGSの外側グローは表示中のLoDとソート結果を使う通常サイズのマスクから生成する。GaussianSpeechHaloはマスク、深度、距離計算用の2枚のテクスチャを所有する。サイズ別に最大2組を再利用し、奇数幅の左右分割で毎回再確保しない。視点固有のLoDとソートを混ぜず、不要な組と終了時の全組はdisposeで解放する。[発話グロー](gaussian-speech-glow.md)に描画順と近似の範囲を記載する。

Meshの外側グローもGaussianSpeechHaloPoolを使う。MeshSpeechGlowが元のマテリアルの在席フェードとマスク用マテリアルを所有し、MeshSpeechPassが元のメッシュを一時的にレイヤー6へ移して描く。マスク用MeshBasicMaterialは素材ごとのアルファとThree.jsの標準のスキニング・モーフ・インスタンス描画を使う。描画後は元のマテリアルとレイヤーを戻し、本体のPBR描画を続ける。

画面上のグローは発話強度のRと身体のアルファのAを分ける。合成先のAが0より大きい画素ではグローを描かない。登録した2D画像とDiscordアイコンを一時的にレイヤー7で描き、CustomBlendingでR・Gを保ったままAだけを追加する。元の画像シェーダーが鏡像、床の切り取り、アルファ境界を処理する。正常終了・例外のどちらでもマテリアル、レイヤー、scene.overrideMaterialと描画状態を復元する。2D画像自身のグローも元画像のアルファで本体を除外する。

外側グローはレイヤー8に置き、PostRendererの入力から除外する。QualityRendererがDoF・Bloom・色調整・FXAAの後へ合成するため、ぼかしでグローが本体の穴へ広がらない。人物を後処理へ含める設定でも本体だけを先に描き、外側グローは最後へ重ねる。3DGS本体のFresnel発光は本体と同じ経路を使う。

QualityRendererはシーンとWebGLRendererごとのMeshSpeechPassを参照カウントで共有する。単独表示と左右分割を合わせてサイズ別に最大2組の描画先を保持し、最後の所有者が終了するとフックと全資源を解放する。グローの準備に失敗した場合はRetryBudgetで再試行の間隔を設け、本体の描画は続ける。所有権と本体除外の判断は[ADR 0038](adr/0038-mesh-screen-speech-cutout.md)に記録する。

スタジオ破棄時はライトのdisposeも呼び、影用テクスチャを解放する。Overlay終了時は描画ループ、WebSocket、人物、机、照明、描画パイプライン、Rendererを解放する。編集中の画像プレビューは本番とは別の所有者で、古い非同期ビルドを新しい画像へ接続しない。

## 更新条件

影・SSRの索引はスタジオ世代、机の形状、アンカー、席の変更、卓上小物の表示、影の設定、反射のON/OFFで更新する。退出して席予約が残る場合も、卓上小物の表示が変われば更新する。カメラ移動だけでは世界座標の影を作り直さない。

変更後はrender-regressions、post-effects、studio-materials、split-screen、exposureのブラウザ試験を実行する。透過、人物色、unlitロゴ、アルファ境界の影、SSRの黒い画素、DoF境界を確認する。カードとスタジオ画像の順序は、除外のON/OFF、単独・分割表示、効果無効時を対象とし、半透明の背景画像とOPAQUE・MASKの前景による遮蔽も検査する。ソフトウェアWebGLの成功を実GPUの速度保証に置き換えない。

参照：[Three.js Color Management](https://threejs.org/manual/en/color-management.html)、[LightShadow](https://threejs.org/docs/pages/LightShadow.html)、[OutputPass](https://threejs.org/docs/pages/OutputPass.html)。実装上の例外はaddon-adapters.tsへ局所化する。
