# KuuTuneConnecter

Home Assistant OS 向けのローカル連携アプリです。

Home Assistant で「設定 → アプリ → アプリをインストール → メニュー → リポジトリ」を開き、`https://github.com/KuroServer/KuuTuneConnecter` を追加します。KuuTuneConnecter をインストールし、[アプリの手順](kuutune_connecter/DOCS.md)に従って機器を設定してください。

Home Assistant に登録されている Matter・Bluetooth 機器を検出し、選択済みセンサーの値と電源操作を確認できます。0.3.1 では対応する KuuTune 環境に機器一覧と有効な温湿度を送信し、許可した機器のON/OFF指令を受け取れます。クラウド同期と指令受付は既定で無効です。

Apache-2.0
