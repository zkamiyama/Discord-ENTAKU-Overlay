# ADR 0035: glTF 2.0 PBRのMeshアバター

## 背景

参加者に直接割り当てられるアバターは2D画像と静的3DGSだった。スタジオへ置いたGLBに発話者を指定する機能はあるが、参加者のアバターとして顔位置・座席・保存・カメラをまとめて扱えない。通常のglTF 2.0 PBRモデルを第3のアバター種として扱う。

実装前にThree.js 0.187.0のGLTFLoader、LoadingManager、SkeletonUtils、RoomEnvironment、PMREMGeneratorとKhronosのglTF 2.0仕様を確認した。既存のStudioStore、loadStudioBundle、StudioModelRegistryが外部参照、固定デコーダー、取り消し、共有資源の寿命を扱っている。

## 決定

`kind: 'mesh'`のプロファイルはStudioBundleの内容ID、元モデルの境界、顔の基準位置、倍率、Y軸回転、XYZの移動量を持つ。画像の矩形やGaussian固有のmanifestは持たない。保存・プリセット適用時に参照する全ファイルの長さとハッシュを検査し、環境パッケージではスタジオと同じ素材集合へ含める。

取り込みと描画は既存のStudioStoreとloadStudioBundleを再利用する。GLTFLoaderとLoadingManager.setURLModifier()で相対参照、PBR、スキン、モーフ、対応拡張を処理する。アプリ側はパス・容量・参照の検査と保存を担当する。外部ネットワークへのモデル参照は許可しない。

OverlayごとにStudioModelRegistryを持ち、同じ内容IDを使う参加者は取得・デコード済みの素材を共有する。SkeletonUtils.clone()で骨格を含むインスタンスを作り、マテリアルだけを参加者ごとに複製する。モデルの変換は親Groupへ適用し、元の階層や骨格の基準を変更しない。アニメーションクリップは自動再生しない。

顔の位置と身体の境界をカメラ・席間隔・スタジオ衝突にも使う。単位が異なる素材でも、カメラの顔サイズは換算後の身体の高さから見積もる。数値入力の位置をスライダーの±2mへ切り詰めず、有限値と身体の大きさを検証する。

Mesh本体は物理的な照明・影・反射・ポスト処理を受けるworld側に置く。発話グローは既存のMeshSpeechGlowを使う。RoomEnvironmentとPMREMGeneratorで作った環境マップはMeshのPBRマテリアルだけに適用し、スタジオ全体の環境を変えない。環境マップはビューが所有し、最後に解放する。

未完成の素材は適用できない。Overlayの読み込み失敗時はアイコンを表示し、既存のRetryBudgetで有限回再試行する。操作によるAppSnapshot.revisionの変更で失敗済み予算を戻し、同じ素材の修復・再適用でも復旧させる。発話によるseq更新だけでは予算を戻さない。取消後に完成したモデルは解放する。

## 代替案

| 候補 | 採用しなかった理由 |
|---|---|
| glTF用の新しい独自ローダーと保存形式 | 標準GLTFLoaderと既存StudioBundleが必要な処理を持つ。材質・拡張・相対参照の別実装を増やす必要がない |
| 既存のspeakerUserId付きスタジオモデルだけを拡張 | 固定したステージ配置と参加者の座席配置は用途が異なる。既存用途を保持し、第3のプロファイルを追加する |
| 通常のObject3D.clone()だけで複製 | SkinnedMeshの骨格参照をインスタンスへ対応付けるため、公式SkeletonUtils.clone()を使う |
| すべてをアイコンと同じdisplay layerに置く | PBRモデルがスタジオの照明・影・ポスト処理へ参加できなくなる。除外UIは実際の対象である2D画像・3DGSなどを明記する |
| 各参加者専用の環境マップ | 同じ環境を人数分作る必要がない。PMREMをビューごとに共有し、素材のtexture寿命とは分ける |

## 検証

GLBと外部ファイル付きglTFの合成モデルを試験で生成する。基本色・金属度／粗さ・法線・遮蔽・発光、alpha、スキン、既定のモーフを含め、実際のGLTFLoaderとWebGLで読み込む。共有元のマテリアルを変更しないこと、参加者ごとの透明度、最後の参照の解放も検査する。

Dock・Overlay試験では取り込み、適用前の隔離、再編集、解除、複数参加者、席移動、退出・復帰、素材の読み込み失敗を扱う。単体・結合試験は変換、保存、再起動、プリセット、環境パッケージ、取消と有限再試行を扱う。手順と制約は[利用資料](../mesh-avatars.md)に記載する。

## 参照

- [Khronos glTF 2.0仕様](https://github.com/KhronosGroup/glTF/blob/main/specification/2.0/Specification.adoc)
- [Three.js GLTFLoader](https://threejs.org/docs/pages/GLTFLoader.html)
- [Three.js LoadingManager](https://threejs.org/docs/pages/LoadingManager.html)
- [Three.js SkeletonUtils](https://threejs.org/docs/pages/module-SkeletonUtils.html)
- [Three.js RoomEnvironment](https://threejs.org/docs/pages/RoomEnvironment.html)
- [Three.js PMREMGenerator](https://threejs.org/docs/pages/PMREMGenerator.html)
- [既存メッシュの発話表示](0025-mesh-avatar-speech.md)
