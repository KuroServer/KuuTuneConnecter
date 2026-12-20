# KuuTuneConnecter

Home Assistant OS 向けのローカル連携アプリです。

Home Assistant で「設定 → アプリ → アプリをインストール → メニュー → リポジトリ」を開き、`https://github.com/KuroServer/KuuTuneConnecter` を追加します。KuuTuneConnecter をインストールし、[アプリの手順](kuutune_connecter/DOCS.md)に従って機器を設定してください。

0.2 系では Home Assistant に登録されている Matter・Bluetooth 機器を検出し、選択済みセンサーの値と電源操作を確認できます。0.2.1 では対応する KuuTune 環境への機器一覧同期を追加します。クラウド同期は既定で無効で、PID 運転は後続リリースの対象です。

Apache-2.0
