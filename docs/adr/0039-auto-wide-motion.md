# ADR 0039: 自動ワイドの俯瞰ループ

日付: 2026-12-01 JST

状態: 採用。通常の全景は司会席の正面軸を保ち、自動ワイドが30秒続いた場合に俯瞰のカメラ移動を追加する。

## 動作

自動撮影の全景が連続30秒になると、8秒かけて少し高い視点へ移る。その後は正面を中心に左右10度の範囲を片道30秒で往復する。往復は約60秒で繰り返し、開始時と折り返しで速度を滑らかに変える。標準の俯角は約20度とし、設定した通常ワイド以上の高さを保つ。

円卓、表示中の人物、名札を画面内へ収める。机の長さ、アバターの外形と奥行き、低い位置にある3DGSの顔、ニアクリップを画角の計算へ含める。画角が確保できない場合や、移動経路にスタジオの障害物がある場合は、現在の全景を維持する。

Dockの理由欄には移動中に「俯瞰ループ」と表示する。発話によるショット変更は通常の確認時間で実行し、俯瞰移動の終了を待たない。全景ボタンは正面の固定ワイドへ戻す。自動撮影をOFFにすると、その時点の位置で止まる。

手動操作、接続切断、席や素材の変更では継続時間をリセットする。自動撮影へ戻り、接続と席の配置が安定してから30秒を数え直す。無音、相槌、複数人の発話など、同じ自動ワイドのまま理由だけが変わった場合は継続時間を保つ。色や露出などの変更でも継続する。

## 実装

継続時間と次の移動先はAppEngineが管理する。移動は既存のCameraPlanのMOVEとして配信し、Overlayは同期時計とsamplePlanで描画位置を求める。ブラウザごとの開始タイマーは追加しない。描画の再接続では配信中の計画から位置を復元する。

planWideMotionは開始時に移動経路を作り、途中の画角も検査する。開始区間と往復区間の両方をprotectStudioCameraへ渡す。障害物によってCUTや代替ワイドへ変更された計画は演出へ採用しない。同じ配置では確認した往復経路を再利用し、毎フレームの経路探索は行わない。

長い演出時間をShotDirectorのtransitionEndsAtへ渡さない。次の発話ショットはその瞬間のsamplePlanの位置から通常の計画を作る。設定保存のチェックポイントにはカメラと演出の継続時間・次区間を含め、保存失敗時には一緒に復元する。

## 標準APIと代替案

Three.js 0.187.0のVector3.setFromCylindricalCoordsで位置を作り、既存のQuadraticBezierCurve3とMathUtils.smootherstepで移動を補間する。PerspectiveCameraによる投影とBox3・Rayによるスタジオ保護も既存処理を使う。独自処理は自動ワイドの継続判定と経路候補の選択に限定する。

OrbitControls.autoRotateは毎フレームカメラを更新するため、CameraPlanによる制御と重複する。方位角の制限も往復移動を提供しないため採用しない。CatmullRomCurve3による閉曲線は今回の左右往復には必要ない。既存の二次ベジェ経路を逆順で使うことで、描画・中断・障害物検査を共通化する。

## 検証範囲

単体試験で30秒の境界、区間の連続性、発話による中断、手動操作、接続復帰、席の変更、設定保存失敗、処理が遅れた場合を検査する。画角の試験では4・8・16・32席と、大きいアバター、奥行きのある素材、低い顔、机のオフセットを組み合わせる。

ブラウザ試験では実際のサーバー時刻で開始まで待ち、Overlayの移動、手動固定、正面ワイドへの復帰を検査する。実際のWindows版OBSでの見え方と長時間運転は別途確認する。

## 参照先

- [継続時間と手動操作](../../src/domain/engine.ts)、[移動経路](../../src/domain/wide-motion-planner.ts)、[共通の位置補間](../../src/domain/camera-planner.ts)、[スタジオ保護](../../src/studio/camera-safety.ts)
- [状態遷移の試験](../../tests/unit/auto-wide-motion.test.ts)、[画角の試験](../../tests/unit/wide-motion-planner.test.ts)、[ブラウザ試験](../../e2e/auto-wide-motion.spec.ts)
- [Three.js MathUtils](https://threejs.org/docs/pages/MathUtils.html)、[Vector3](https://threejs.org/docs/pages/Vector3.html)、[OrbitControls](https://threejs.org/docs/pages/OrbitControls.html)、[CatmullRomCurve3](https://threejs.org/docs/pages/CatmullRomCurve3.html)
