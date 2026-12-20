# KuuTuneConnecter の設定

Web UI の「検出した機器」で、Home Assistant のレジストリに登録済みの Matter・Bluetooth 機器を確認できます。一覧への表示で電源操作が有効になることはありません。操作を許可するにはアプリ設定にエンティティを指定します。

1. Home Assistant のデバイス画面で、温度と湿度のエンティティ ID を確認します。
2. アプリの設定で `devices` に機器を登録します。同じ物理機器の温度と湿度は同じ行にまとめます。電源試験を行う機器だけ `power` を登録します。
3. アプリを起動し、「Web UI を開く」で値を表示します。電源操作は対象機器のボタンから行います。操作後は機器の状態を Home Assistant で確認します。

```yaml
devices:
  - id: living-room-hub
    temperature: sensor.example_temperature
    humidity: sensor.example_humidity
  - id: test-switch
    power: switch.example
```

`power` の対応ドメインは `switch`、`fan`、`humidifier` です。実機確認用の機器は、他の自動化から操作されていないものを選んでください。各エンティティは1か所に登録します。Home Assistant の報告から5分を超えた値は、最終取得時刻と「古い値」を表示します。利用不能な値と単位を確認できない値は欠測として扱います。

この版は Home Assistant Supervisor の内部 API を使用します。アプリには公開ポートがなく、画面は管理者用の Ingress から開きます。

クラウドの機器一覧同期は既定で無効です。対応する KuuTune 環境で端末登録と SQL が利用できるときは、発行された ID・秘密と対象環境を `cloud` に設定します。同期は機器名、内部ID、接続分類、対応機能、利用可否のみを送ります。温湿度の値や Home Assistant のエンティティID、Supervisorトークンは送信しません。
