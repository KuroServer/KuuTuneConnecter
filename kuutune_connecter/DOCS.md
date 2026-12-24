# KuuTuneConnecter の設定

> 2026-12-24 補足：この文書は現在のHAOS版の操作・設定説明です。取得と制御の経路選択見直しは今後の対応であり、本更新でアプリ/クラウド側の実動作を変更したものではありません。使用可能な機能は対象機器・環境と公開能力に依存します。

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

クラウド同期は既定で無効です。対応する KuuTune 環境で端末登録と SQL が利用できるときは、発行された ID・秘密と対象環境を `cloud` に設定します。同期が有効な場合は、機器名、内部ID、接続分類、対応機能、利用可否に加えて有効な温湿度と元の計測時刻を送ります。Home Assistant のエンティティIDと Supervisor トークンは送信対象外です。

クラウドから電源指令を受けるには `cloud.receive_power` を有効にし、ローカル設定の `power` で個別に許可します。KuuTune の制御方式は ON/OFF を指定します。期限切れの指令は実行せず、同じ指令を繰り返し実行しません。受付応答は Home Assistant のサービス受付を示します。

Matter の直接取得を使うには、`matter_server` に同一ネットワーク内の Matter Server の URL（例 `ws://core-matter-server:5580/ws`）を指定します。Home Assistant に登録済みで、ファブリック・ノード・エンドポイントを照合できる温湿度センサーを読み取ります。同じ機器の Home Assistant OS 経由の情報を残したまま、直接取得した値を追加します。Matter Server のポートをインターネットに公開する必要はありません。

同一のセンサーが SwitchBot Cloud API にも存在する場合は、対象の `devices` 項目の `cloud_id` にアカウントの完全な機器 ID（16進数12桁）を指定します。KuuTune は認証済みの Cloud API 一覧で ID が一意に一致する機器をまとめます。

表示名は、機器IDで照合できるベンダーアプリの登録名、Home Assistant で付けた名前、Matter 統合などが認識した機器名の順に使います。センサーをまとめる設定の `id` は内部識別子です。

エアコンを KuuTune から制御するには、対応環境で空調指令が有効になった後に `devices` の `climate` へ対象の `climate.*` エンティティ ID を指定します。Connector は Home Assistant に公開された運転モード・設定温度範囲を確認してから指令を送信します。停止・送風と、対象が対応する冷房・暖房・自動の単一設定温度を扱います。

送風モードのないエアコンで、不感帯の送風指令を停止へ切り替える場合は、対象の `devices` 項目に `climate_fan_fallback: "off"` を設定します。Home Assistant が停止を公開している場合に限り、KuuTune は停止指令を作成し、履歴にも停止と記録します。

`power` に設定した `fan.*` が風量制御を公開していて、KuuTune 環境側で風量指令が有効な場合は、冷房補助・暖房補助・循環と既存の季節ルールを使用できます。On/Off も選べます。プラグ経由の加湿器は、Home Assistant に対象の `switch.*` が登録されていることを確認し、その ID を `power` に設定します。

HAOSとSwitchBot Cloud APIの両方から操作できる同一の物理機器は、対応する `power` または `climate` の設定に、SwitchBotの完全な機器IDを `control_cloud_id` として指定できます。エアコンなどの赤外線リモコンIDも設定できます。KuuTuneの操作経路選択が有効な環境では、照合できた操作候補を1件にまとめ、経路ごとの機能を表示します。自動は制御周期ごとに、必要な操作を提供するHAOSの有効な経路を優先します。HAOSを使えない場合に限り、資格情報と対応機能を確認したCloud API経路を送信前に選びます。送信後の結果が不明の場合は別経路へ切り替えません。
HAOS版では、操作を許可したMatterの電源スイッチについて、同じファブリックのOn/OffクラスターがONとOFFの両方を受け付けることを確認し、同じ操作機器にMatter経路を追加します。KuuTuneの自動では、ON/OFFに限りMatter、Home Assistant OS、SwitchBot Cloud APIの順に送信先を選びます。操作を許可したMatterサーモスタットは、暖房・冷房（16〜30℃）と停止を対応確認できた範囲で自動制御に使用します。固定経路は指定どおりに使います。クラウド側はSQL 051の適用が必要です。

Matter Serverの接続先を省略すると、HAOS公式Matter Serverの内部アドレス `ws://core-matter-server:5580/ws` を使用します。別のMatter Serverを使う場合は `matter_server` に接続先を設定します。Matter Serverから取得できない場合も、Home Assistant経由の取得を続けます。

操作を許可したMatterサーモスタットでは、現在のモードと暖房・冷房の設定温度をMatter Serverから読み取り、KuuTuneに同期します。KuuTuneの「操作機器」欄に、モード・設定温度・取得時刻を表示します。停止時は設定温度を省略します。表示される値はMatter Serverが報告した値です。


### 今後の経路選択・対応範囲の確認
取得は測定項目単位、制御は指令単位の対応能力を確認する。HAベンダー統合とHA経由Matterを区別し、KuuTune側が対応しているベンダーAPIのみを候補にする。送信後の結果が不明の場合は、別経路から重複操作しない。現行配布版の説明と将来の設計を区別し、HAOS以外の単独利用や未対応機種操作は正式な導入手順・検証が整うまで保証しない。
機器一覧同期は現行200件・96KiBの境界がある。大量機器の同期、障害・再接続時の状態回復、独立経路と機能差の確認が残る。設定や配布を変更せず、個別操作は安全に確認できる機器に限定する。
