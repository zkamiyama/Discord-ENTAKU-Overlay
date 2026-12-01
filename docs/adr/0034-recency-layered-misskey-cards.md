# ADR 0034: 新着カードを前に描き、古いカードを奥へ動かす

日付: 2026-11-30 JST

状態: v0.1.2に追加。[ADR 0031](0031-screen-parallel-cards.md)の配置と描画順に関する判断を更新する。各ビューの画面と平行な姿勢、共有PlaneGeometry、近側の抑制は継続する。

後続の[ADR 0043](0043-telephoto-shoulder-and-reaction-slide.md)で、基準高さだけを1.45・2.45・3.45mへ下げた。以下の1.95・2.95・3.95は採用時の値として残す。

## 課題

固定スロットへ新しいノートを表示するだけでは、カードの重なりから新旧を読み取りにくい。新着をカード同士の重なりの前に表示し、残った古いカードを滑らかに奥へ動かす。従来のように10枚ごとに段を増やすと、50枚・100枚では新着が高い段に入り、画面外へ出やすい。人物の背後へ置く既存の関係と、SPLITの各画面で文字を水平・垂直に保つ動作も必要である。

## 決定

### 表示順を奥行きへ対応させる

Three.js 0.187.0の標準`Mesh`、`PlaneGeometry`、`MeshBasicMaterial`、`CanvasTexture`を維持する。基準位置は円卓に沿う10方向×3段とし、段の番号は`floor(slot / 10) % 3`で求める。基準高さは1.95・2.95・3.95で繰り返し、31枚目以降も段を増やさない。表示枚数にはこの基準位置の数による上限を設けず、カードごとの順位で外向きの奥行きを分ける。

表示中のカードではスロットが決める方向と基準高さを保ち、その位置から円卓の外向き法線に沿って奥行きを加える。枚数に応じて段を増やしたり、既存カードの方向を詰め直したりしない。

サーバーの`cards`配列は古い順である。表示開始前と期限切れのカードを除き、残った配列の末尾を最新の順位0とする。初期履歴では`shownAt`が同値になり得るため、時刻やスロット番号から順序を作り直さない。

奥行きの目標は`0.08 × 順位`とする。値はstageのローカル座標の単位で、最新のカードは基準位置、古いカードほど外側になる。削除や期限切れで順位が変わると、残ったカードは新しい目標へ移動し、奥行きの空きを詰める。

### 標準APIで移動を滑らかにする

現在の奥行きから目標への移動には`THREE.MathUtils.damp`を使い、係数は5とする。描画フレームの単調増加時刻から経過秒数を求め、1回の差分は最大100msに制限する。補間は`prepare`で各フレームに一度だけ進め、SPLITの各ビューの`onBeforeRender`では進めない。

同じノートIDの設定・本文・件数更新では移動中の奥行きを保持する。再利用したスロットに別のノートIDが入った場合は、新しい順位の目標から表示を始め、前のカードの奥行きを引き継がない。移動だけではCanvasを描き直さず、既存のテクスチャを使用する。

### 重なりと近側の抑制

各カードの`Object3D.renderOrder`を`-1 - 順位`にする。古いカードから先に描き、カード同士が重なった部分では新着を前に見せる。すべて負の値に保ち、透明な人物とSparkの描画より先に処理する。`depthTest=true`、`depthWrite=false`は維持し、不透明な机や壁との深度判定を残す。

r187の透明ソートは`onBeforeRender`より前に行われるため、位置と`renderOrder`は`prepare`で更新する。各ビューのhookは実際のカメラのworld回転を使い、画面と平行な姿勢を計算する。roll、親の非一様scale、SPLITの左右の独立した計算はADR 0031の方式を維持する。

近側の抑制には奥行きを加える前の基準位置と接線を使う。外側への移動で判定面まで動かすと、それまで非表示だった近側のカードが見える場合があるためである。カメラごとの判定を保ち、古くなったことだけで近側のカードを再表示しない。

## 標準機能と独自処理の範囲

最新順をどの奥行きへ対応させるかはENTAKU固有の表示規則である。この順位と目標値だけをアプリ側で決め、補間・座標変換・描画順はThree.jsの標準APIへ渡す。専用shader、描画エンジン、シーン全体の独自ソートは追加しない。

| 案 | 判断 |
|---|---|
| `MathUtils.damp`と`Object3D.renderOrder` | 随時変わる目標へ補間し、カードだけの描画順を指定できるため採用 |
| `Vector3.lerp` | 標準の位置補間として利用できるが、今回は固定方向に沿う1つの奥行き値だけが変わるため`damp`を使用 |
| `AnimationMixer`とキーフレーム | 再生用clip/actionを管理できるが、新着ごとに変わる目標に対して追加の管理が必要になるため採用しない |
| 標準の深度ソートだけ | カメラからの距離順になるため、採用した新着順を表せない |
| `WebGLRenderer.setTransparentSort` | シーン全体の透明物体へ影響する。カードの`renderOrder`で足りるため変更しない |
| `Sprite`や`InstancedMesh` | カメラ追従やdraw callの削減を扱う機能で、新着順の配置規則は別途必要。既存Meshの資源管理を維持する |

## 検証で扱う条件

新着の前面描画、途中と収束後の奥行き、同時刻の履歴順、再利用スロットの新しいID、同じIDの設定更新、削除後の奥行きの詰め直し、表示開始前・期限切れの除外を検査する。50枚・100枚でも基準の高さを増やさず、スロットが30個進むと同じ基準位置へ戻ることを確認する。フレーム間隔と長い中断、時刻の巻き戻りでも位置が有限であることを確認する。

SPLITのAB/BA描画順、カメラのroll、非一様scale、近側の抑制を継続して検査する。移動によってCanvasの更新回数やgeometry・texture・materialの個数が増えず、消去時に解放されることも対象とする。対象コミットの実行結果はCIとリリース記録で確認する。以前の30枚での描画測定を、この変更や初期値50枚の性能結果へ読み替えない。

## 公式資料

- [MathUtils.damp](https://threejs.org/docs/pages/MathUtils.html)と[r187の実装](https://github.com/mrdoob/three.js/blob/r187/src/math/MathUtils.js): 経過時間を使った補間。
- [Vector3.lerp](https://threejs.org/docs/pages/Vector3.html)と[r187の実装](https://github.com/mrdoob/three.js/blob/r187/src/math/Vector3.js): ベクトルの線形補間。
- [Object3D.renderOrder](https://threejs.org/docs/pages/Object3D.html)と[r187の実装](https://github.com/mrdoob/three.js/blob/r187/src/core/Object3D.js): 描画順の指定と各drawのhook。
- [r187 WebGLRenderLists](https://github.com/mrdoob/three.js/blob/r187/src/renderers/webgl/WebGLRenderLists.js)と[WebGLRenderer](https://github.com/mrdoob/three.js/blob/r187/src/renderers/WebGLRenderer.js): `renderOrder`・深度の比較順と、ソート後に実行する`onBeforeRender`。
- [AnimationMixer](https://threejs.org/docs/pages/AnimationMixer.html)、[Sprite](https://threejs.org/docs/pages/Sprite.html)、[InstancedMesh](https://threejs.org/docs/pages/InstancedMesh.html): 比較した標準機能。
