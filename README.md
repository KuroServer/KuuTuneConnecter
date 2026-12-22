# KuuTuneConnecter

Home Assistant OS 向けのローカル連携アプリです。

Home Assistant で「設定 → アプリ → アプリをインストール → メニュー → リポジトリ」を開き、`https://github.com/KuroServerSystems/KuuTuneConnecter` を追加します。KuuTuneConnecter をインストールし、[アプリの手順](kuutune_connecter/DOCS.md)に従って機器を設定してください。

旧URLから導入済みの場合は、既存のリポジトリ登録を維持してアップデートしてください。旧URLは新しい配布元へ転送されます。新URLを別途登録すると、Home Assistantでは別のアプリとして表示されます。

Home Assistant に登録されている Matter・Bluetooth 機器を検出し、選択済みセンサーの値と電源操作を確認できます。0.4.0 では、ローカルの Matter Server から温度・湿度を直接取得し、照合できた機器の行に取得経路を追加します。対応する KuuTune 環境との機器・温湿度同期と、許可した機器への ON/OFF 指令受付は、設定で有効にできます。

Apache-2.0
