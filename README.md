# KuuTuneConnecter

Home Assistant OS 向けのローカル連携アプリです。

Home Assistant で「設定 → アプリ → アプリをインストール → メニュー → リポジトリ」を開き、`https://github.com/KuroServerSystems/KuuTuneConnecter` を追加します。KuuTuneConnecter をインストールし、[アプリの手順](kuutune_connecter/DOCS.md)に従って機器を設定してください。

旧URLから導入済みの場合は、既存のリポジトリ登録を維持してアップデートしてください。旧URLは新しい配布元へ転送されます。新URLを別途登録すると、Home Assistantでは別のアプリとして表示されます。

Home Assistant に登録されている Matter・Bluetooth 機器を検出し、選択済みセンサーの値と電源操作を確認できます。0.4.0 では、ローカルの Matter Server から温度・湿度を直接取得し、照合できた機器の行に取得経路を追加します。対応する KuuTune 環境との機器・温湿度同期と、許可した機器への ON/OFF 指令受付は、設定で有効にできます。

Apache-2.0


## 対応範囲（2026-12-24）
現在の公開配布はHome Assistant OS向けです。Matter直接・HA経由の取得/制御の対応能力は機器・接続環境によって異なります。経路冗長化、単独構成の配布、機器対応拡大、同期容量の確認は残作業であり、本版で新たな機能を保証するものではありません。[設定・制約](kuutune_connecter/DOCS.md)を参照してください。

## 開発資料（2026-12-25）
[設計](docs/設計.md)・[全体スケジュール](docs/全体スケジュール.md)・[Codex作業指示書](docs/Codex作業指示書.md)。ソース上の対応と公開版の提供範囲を区別し、実機・更新・配布は別確認します。
