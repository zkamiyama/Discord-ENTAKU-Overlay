# ADR 0040: カット切り替え時のカメラ演出

日付: 2026-12-01 JST

状態: 採用。通常のカット切り替えに4種類の演出を追加する。隣接する人物間と関連する1人・2人構図の間では、既存の長いMOVE補間を維持する。

## 動作

既存のカメラ計画がCUTとなる通常のショット切り替えで、次の4種類から同じ重みで選ぶ。切替先のカメラ位置と構図は既存の計画を使う。

| 演出 | 動き | 終了時間 |
|---|---|---|
| CUT | 目標構図へ瞬時に切り替える | 0ms |
| LEFT_IN | 左に振った画角から入り、角度の反動を減衰させる | 500ms |
| RIGHT_IN | LEFT_INと左右対称の角度で入る | 500ms |
| ZOOM_IN | 表示範囲を縦横に12%広げた画角から目標構図へ寄る | 500ms |

左右のINでは切替先のカメラ位置を固定し、カメラのパン、微小なティルトとロールで反動を表す。減衰量は有限時間の関数で求め、500ms以降の角度差を0、zoomを1とする。画面比率に応じてパンの角度を調整し、2分割でも左右の人物が大きく外れないようにする。

[ADR 0041](0041-live-conversation-direction.md)の引きのリアクションでは、入口の反動が収まった後も別の微小な角度の揺れを続ける。

既存の900msの隣接SINGLE移動と、関連するSINGLE・TWO_SHOT間の950〜1,600msの移動は変更しない。自動ワイドの俯瞰ループも継続する。接続切断、配置変更、設定変更、安全のための代替全景ではINを開始しない。

## 状態と描画

AppEngineはスタジオ保護を通したCUT計画にswitchStyleを付ける。演出中の3種類はdurationMsを500、transitionをMOVEとし、カメラ位置は切替先へ固定する。通常の位置補間と区別するため、samplePlanはswitchStyleがある場合に目標の基本構図を返す。既存のMOVE計画は同じオブジェクトを保持する。

演出の選択にはserverEpochと計画IDを混合した擬似乱数を使う。ブラウザごとの抽選やフレームごとの乱数は使わず、同じ計画を複数のOverlayで再現する。リプレイでは固定の種を使い、シークで通信のepochが変わっても同じ演出を選ぶ。実際のショット切り替えだけが選択対象となり、SPLITの実現可否を調べる計画には演出を付けない。

Overlayはサーバーと同期した時刻から演出量を求める。通常画面では世界座標への変換と最後のlookAtが完了した後に角度を加える。SPLITも同じ時刻の演出量を各パネルのカメラへ適用する。新しい計画や通信切断では前の角度とzoomが残らないよう、毎フレームの基本姿勢と投影へ戻してから演出を適用する。

被写界深度の自動ピントは角度演出後の光軸に沿った被写体の深さから求める。手動のピント距離は指定値を保持する。

## 標準APIと代替案

Three.js 0.187.0のObject3D.rotateY、rotateX、rotateZでカメラのローカル軸を回転する。光学ズームにはPerspectiveCamera.zoomとupdateProjectionMatrixを使い、ズームの速度はMathUtils.smootherstepで補間する。Quaternionや投影行列の計算はThree.jsへ任せ、独自処理は演出の選択と500msの減衰量に限定する。

OrbitControlsは入力とカメラ位置の制御が既存計画と重複するため採用しない。公式addonのAnimationClipCreator.CreateShakeAnimationは位置をランダムに動かすため、今回の角度を中心とする反動とは異なる。AnimationMixerは汎用のキー再生ができるが、今回の単発演出では再生状態と基本姿勢を別に管理する必要が増える。MathUtils.dampだけでは反動と厳密な500ms終端を満たさないため、残り時間の割合を三乗した減衰量と周期関数を組み合わせる。

## 検証範囲

単体試験は演出の再現性、4種類の分布、499msと500msの境界、反動と減衰、投影行列へのzoomの反映、連続切り替え、切断、安全全景、状態差分、リプレイのシークを対象とする。隣接SINGLEと関連TWO_SHOTの既存補間、および俯瞰ループに演出が混入しないことも検査する。

ブラウザ試験では通常画面とSPLITを描画し、カメラのQuaternion、位置、zoom、投影行列を確認する。ステージを回転・平行移動した条件でも角度演出を確認する。実際のWindows版OBSでの見え方は未確認。

## 参照先

- [演出の選択](../../src/domain/camera-switch.ts)、[演出量とカメラへの適用](../../src/web/overlay/camera-switch.ts)、[状態への組込み](../../src/domain/engine.ts)
- [計画の試験](../../tests/unit/camera-switch-plan.test.ts)、[カメラ演出の試験](../../tests/unit/camera-switch-render.test.ts)、[ブラウザ試験](../../e2e/camera-switch.spec.ts)
- [Three.js Object3D](https://threejs.org/docs/pages/Object3D.html)、[PerspectiveCamera](https://threejs.org/docs/pages/PerspectiveCamera.html)、[MathUtils](https://threejs.org/docs/pages/MathUtils.html)
