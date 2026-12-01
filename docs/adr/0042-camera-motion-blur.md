# ADR 0042: カメラの動きに応じたモーションブラー

日付: 2026-12-01 JST

状態: 採用。Three.js 0.187.0のWebGLRendererを維持し、画面の深度と現在・直前のカメラ行列からモーションブラーを計算する。

## 対象と操作

パン、ズーム、自動ワイドなど、カメラの移動によって画面上の位置が変わる部分をぼかす。既存のカメラ計画や移動時間は変更しない。カメラが静止したときはぼかさず、過去のカラー画像を蓄積する残像も作らない。

Dockの「ポストエフェクト」に「カメラの動きにモーションブラー」を追加する。マスタースイッチと各数値の条件を満たすときだけ処理し、設定を保存・復元する。新しい項目がない既存設定には次の初期値を補う。

| 項目 | キー | 初期値 | 範囲 |
|---|---|---:|---|
| カメラの動きにモーションブラー | motionBlur | false | true / false |
| 強さ | motionBlurStrength | 0.5 | 0〜1 |
| 最大ぼけ幅（px） | motionBlurMaxPixels | 16 | 0〜64 |

強さまたは最大ぼけ幅が0なら処理を停止する。保存済み設定を更新するだけでは有効にならず、利用者がDockで選ぶ。操作手順は[ポストエフェクト](../post-effects.md#カメラのモーションブラー)を参照する。

## Three.jsの標準機能と選定

実装前に使用バージョン0.187.0を確認し、公式r187のソースを比較した。画面全体へshaderを適用する部分は公式の`ShaderPass`を使う。深度とカメラの履歴を結び付ける処理、GLSLでの速度計算、透明度を保つサンプリングだけをアプリ側に追加する。

| 候補 | 公式実装の動作 | 今回の判断 |
|---|---|---|
| [AfterimagePass](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/postprocessing/AfterimagePass.js)と[AfterimageShader](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/shaders/AfterimageShader.js) | 前のカラー画像を減衰させ、現在の画像と成分ごとの最大値で合成する | 速度方向のぼけではなく残像を作るため採用しない |
| [TAARenderPass](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/postprocessing/TAARenderPass.js)と[SSAARenderPass](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/postprocessing/SSAARenderPass.js) | カメラの微小なjitterで描画を繰り返して平均し、アンチエイリアスを行う | 露光中のカメラや物体の移動をサンプリングするAPIではないため採用しない |
| [TSL motionBlur](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/tsl/display/MotionBlur.js)と[公式例](https://github.com/mrdoob/three.js/blob/r187/examples/webgpu_postprocessing_motion_blur.html) | 速度ベクトルに沿ってカラーをサンプリングする。公式例はWebGPURendererとTSLのMRTを使う | 現在のWebGLRendererでShaderPassとSparkの描画順をアプリが管理する構成へ、そのまま追加できない。今回は描画系全体の移行を行わない |
| [VelocityShader](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/shaders/VelocityShader.js) | メッシュの現在・過去のモデル行列とカメラ行列から速度を生成する | 速度の描画先と物体ごとの履歴管理が別途必要で、Sparkのsplatや過去の骨格・モーフの状態も扱わない。今回のカメラ移動には既存の深度を使う |

深度から位置を復元する方式は[GPU Gems 3 Chapter 27](https://developer.nvidia.com/gpugems/gpugems3/part-iv-image-effects/chapter-27-motion-blur-post-processing-effect)の§27.2〜27.4を参照する。§27.4が示すように、カメラの移動だけから求める速度には物体自身の動きが含まれない。設定画面では対象をカメラの動きと表示し、物体自身の動きが対象外であることを利用手順に記載する。

## 描画順と透明度

現在の画素の深度と逆view-projection行列からworld座標を復元し、直前のview-projection行列へ投影する。現在と直前の画面上の位置の差をぼけの方向と長さに使い、カラー画像をその方向へサンプリングする。フレーム間の実時間で60Hzを基準とする移動量に換算し、設定された最大ぼけ幅で制限する。

モーションブラーはDoFの後、Bloomとガンマ変換の前に置く。線形色のpremultiplied RGBAをまとめて平均するため、透明部分の色を不透明な黒として混ぜない。別フレームのカラー画像は読み込まない。

透明な画素では最大ぼけ幅に応じた周辺8点から前景の深度を参照する。透明背景の遠い深度だけを使うと、移動する輪郭の内側だけが薄くなり、外側へぼけが広がらないためである。近傍に前景がある透明画素もその深度で移動量を求め、輪郭の外側をぼけの対象にする。参照する深度とカラーは現在のフレームに限る。

`excludeAvatars`が有効な間は従来どおり2D画像、3DGS、アイコン、名札の印刷面をポストエフェクト後に描く。3D Meshアバターはスタジオの一部として処理する。発話グローも既存の専用合成を維持する。

3DGSを効果に含める場合は、既存のproxyまたはnative geometryから得た表面深度を使う。splatごとの透明度や奥行きの重なりを完全に表す深度ではないため、輪郭や半透明部分のぼけには近似が残る。物体自身の平行移動、骨格変形、モーフの速度はこの方式の対象外とする。

## カメラ履歴の所有

単独表示と分割表示の各ビューが、それぞれの直前のカメラ行列を保持する。別のパネルの描画で履歴を上書きしない。色の履歴を持たず、カメラの履歴だけを次のフレームへ渡す。

初回、カット切り替え、入口演出の開始、長い描画休止、リサイズ、シーンやパネル構成の変更では履歴をリセットする。リセット直後のフレームは現在の画像を表示し、前の構図との位置差をぼけに使わない。次のフレームから新しいカメラの移動を計算する。効果を無効にした後の再開にも古い行列を持ち越さない。

## 検証範囲

設定の検査は初期値、数値の範囲、既存設定の復元、保存と再読み込み、マスタースイッチと強さ0での停止を対象とする。カメラ履歴の検査は静止、パン、ズーム、時刻差、カット、描画休止、リサイズ、分割の切り替えを対象とする。

GPUのブラウザ試験では実際のshader出力で移動方向のぼけ、静止時の鮮明さ、透明背景、カット直後のリセット、分割ビュー間の独立性を確認する。透明な輪郭の外側への広がりと、画面全体のアルファ値の合計も検査する。同じ速度で動くカメラを30・60・120Hzで描き、時刻差で補正したぼけを画素単位で比較する。ズームによるぼけも対象とする。

実行結果はこの文書のコミットに対応するCIを参照する。実際のWindows版OBSでの見え方とGPUごとの負荷は未確認。

## 参照先

- [設定と初期値](../../src/studio/post-effects.ts)、[Dockの設定画面](../../src/web/dock/panels/post.html)、[設定操作](../../src/web/dock/post-panel.ts)
- [カメラ履歴とブラー](../../src/web/studio/motion-blur.ts)、[描画順](../../src/web/studio/post-renderer.ts)、[カットと表示変更の検出](../../src/web/overlay/motion-blur-frame.ts)
- [描画パイプライン](../render-pipeline.md)、[発話グローの合成](0038-mesh-screen-speech-cutout.md)、[カメラの入口演出](0040-camera-switch-entrances.md)
- [Three.js ShaderPass](https://github.com/mrdoob/three.js/blob/r187/examples/jsm/postprocessing/ShaderPass.js)
