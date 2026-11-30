# ADR 0038: 画面上の発話グローと本体の除外

日付: 2026-11-30 JST

状態: 採用。[ADR 0025](0025-mesh-avatar-speech.md)のMesh用の裏面シェルを画面上のグローへ置き換える。[ADR 0035](0035-gltf-pbr-mesh-avatars.md)の読み込み、PBR、席への配置は維持する。

## 課題

Meshの発話グローは元のメッシュに膨張した裏面シェルを追加していた。形状や面の重なりによって顔・身体の内側へ発光面が現れるため、画面で見える人物の輪郭に沿って外側だけを光らせたい。

2D画像のグローにも本体との重なりがあった。画像の距離マップは身体の内側まで発光を許しており、透明物体の描画順や深度が同じ面の重なりによって、本体を描いた後にグローが重なる。半透明の画像では本体を後から描くだけでもグローが透けるため、身体の画素をグローから除外する必要がある。

## 決定

### 元のMeshから画面マスクを作る

MeshSpeechGlowは発話強度、発光幅、在席状態に応じた元のマテリアルの透明度を保持する。追加のシェルやジオメトリは作らない。MeshSpeechPassが表示中のMeshを一時的にレイヤー6へ移し、素材ごとのMeshBasicMaterialでマスクを描く。

元のメッシュをそのまま描画するため、スキニング、モーフ、インスタンスはThree.js 0.187.0の標準処理を使う。マスク用マテリアルへ元のmap、alphaMap、alphaTest、面の向き、頂点色、クリッピングを反映する。マスクの描画後は元のマテリアルとレイヤーを必ず戻す。本体のPBR描画、影、SSR用の深度・法線は維持する。

マスクのRは発話強度を含むアルファ、Gは発光半径を掛けた値、Aは発話強度と独立した身体のアルファとする。無発話のMeshもAへ描く。最終的なグローの合成では、合成先のAが0より大きい画素を除外する。弱い発話、発話終了時のフェード、半透明の本体でも身体の穴を保つ。

距離計算は既存のGaussianSpeechHaloを共用する。全解像度のマスクと深度、半解像度の座標伝播用テクスチャ2枚を使い、元の発光元までの距離を描画先の実画素で評価する。話者ごとの強度と半径、机などの深度による遮蔽を継続して使う。

### 2D画像をグローから除外する

カスタム画像自身のグローは元画像のアルファを直接参照する。本体と同じアルファ0.1の境界以上の画素を除外し、距離マップの内側も描かない。元画像のアルファを使うため、在席フェードの透明度や描画順に依存しない。正面・背面・鏡像と床の切り取りは本体と一致させる。

Meshと3DGSの画面グローからも2D画像を除外する。registerSpeechBodyでカスタム画像のbodyMeshとDiscordアイコンのbodyをWeakSetへ登録する。グローと名札は登録しない。renderSpeechBodyCoverageは表示中の登録済みMeshを一時的にレイヤー7へ移し、元のマテリアルのまま既存のマスクへ描く。

この描画はThree.jsのCustomBlendingでRGBを保持し、Aだけに元の画像のアルファを合成する。depthTestとdepthWriteを無効にし、他の身体の深度に隠れても画像の範囲を除外する。元の画像シェーダーがアルファ境界、鏡像、床、在席フェードを処理する。独自の画像マスク用シェーダー、追加の描画先、CPUへの画素の読み戻しは用意しない。

3DGSの外側グローにも同じAによる本体除外を適用する。Gaussian本体のFresnel発光は維持し、今回の外側グローとは分けて扱う。

### 外側グローを後処理の後へ合成する

外側グローをDoFやBloomへ含めると、くり抜いた身体の内側へ再び光が広がる。そのため、Mesh・3DGS・2D画像・Discordアイコンの外側グローを専用レイヤー8へ置き、PostRendererの入力から除外する。

QualityRendererはDoF・Bloom・色調整・FXAAの後へ外側グローを合成する。人物を後処理へ含める設定では本体だけを先に描き、最後にグローだけを重ねる。人物を除外する設定では本体とグローを後処理後に描く。3DGS本体のFresnel発光は本体と同じ経路を使う。

左右分割の合成は実際の左右の画素数から境界を求める。画面幅が奇数のときも左右を一律に半分へ伸縮せず、各入力の画素位置を保つ。半画素のずれによって外側グローが身体の縁へ混ざることを防ぐ。

### 描画先と失敗時の扱い

QualityRendererがシーンとWebGLRendererごとのMeshSpeechPassを参照カウントで所有する。単独表示と左右分割で同じGaussianSpeechHaloPoolを使い、サイズ別に最大2組を再利用する。左右の幅が1px異なる分割でも毎回確保し直さない。最後の所有者が解放すると描画フックと全描画先を破棄する。

マスクの描画では元のマテリアル、レイヤー、scene.overrideMaterialをfinallyで戻す。描画先、viewport、scissor、背景、色空間、autoClear、影の更新状態も復元する。グローの準備に失敗した場合はその描画先を解放し、RetryBudgetで間隔を設けて再試行する。本体の描画は続ける。

## 検討した方法

Three.js 0.187.0のOutlinePassは選択した物体のマスクと輪郭を作るが、共通の置換マテリアルでは素材ごとの画像アルファや話者ごとの半径をそのまま扱えない。既存のGaussian用距離計算と別の描画先・合成処理も必要になるため採用しない。

UnrealBloomPassの輝度しきい値からグローを作る方法は、発話強度と身体のアルファを別に扱う契約を満たさない。膨張した3DシェルやrenderOrderの調整だけでは、半透明な身体への重なりを除外できない。

標準のMeshBasicMaterial、WebGLRenderTarget、DepthTexture、FullScreenQuad、CustomBlendingを使い、独自処理を発話マスクのデータ出力と既存の距離場・合成へ限定する。共有ShaderChunkは変更しない。

## 検証

単体試験では元のジオメトリとマテリアルの保持、スキニング・モーフ・インスタンス、素材ごとのアルファ、無発話の身体、マスク描画失敗後の復元を確認する。描画先の共有・解放、再試行の間隔、本体表示の継続も対象にする。

ブラウザ試験では発話前後の画素を比較し、Meshの本体に差がなく外側にはグローが出ることを確認する。半透明、遮蔽物、別の2D画像、分割、リサイズ、ポスト処理を組み合わせる。2D画像は正面・背面、フェード、逆転した描画順を比較する。共通の画像描画ではマスクのRGBが変わらず、Aの範囲が本体と一致することを検査する。

これらは自動試験の範囲であり、WindowsのOBS/CEF、実GPUの速度、長時間配信の保証とは分ける。

## 参照先

- [Meshの発話状態](../../src/web/studio/mesh-speech.ts)、[画面マスク](../../src/web/studio/mesh-speech-pass.ts)、[共有と再試行](../../src/web/studio/mesh-speech-runtime.ts)
- [共通の画面グロー](../../src/web/gaussian/speech-halo.ts)、[2D画像のアルファ描画](../../src/web/studio/speech-body-coverage.ts)、[2D画像のグロー](../../src/web/overlay/custom-avatar.ts)
- [Meshの単体試験](../../tests/unit/mesh-speech-glow.test.ts)、[画像マスクの単体試験](../../tests/unit/speech-body-coverage.test.ts)、[Meshの画素試験](../../e2e/mesh-speech-glow.spec.ts)、[2D画像の画素試験](../../e2e/avatar-speech-cutout.spec.ts)
- [Three.js r187 MeshBasicMaterial](https://github.com/mrdoob/three.js/blob/r187/src/materials/MeshBasicMaterial.js)、[OutlinePass](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/postprocessing/OutlinePass.js)、[UnrealBloomPass](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/postprocessing/UnrealBloomPass.js)
