# KuuTuneConnecter

## 目的・構成
Home Assistant OS 向けの公開ローカル連携アプリ。GitHubの正本は https://github.com/KuroServerSystems/KuuTuneConnecter 、ライセンスは Apache-2.0。

- 導入案内は README.md、アプリ設定は kuutune_connecter/DOCS.md を参照する。
- 配下の AGENTS.md はなし（2026-12-23確認）。追加・移動・削除時はここに相対パスを記載する。

## 作業方針
- 作業前に最新の main と対象範囲の指示を確認し、既存実装・設定と資料を照合する。変更履歴・課題を保存し、既存内容を不用意に上書きしない。
- 機器操作・外部サービス変更・公開/更新は対象と影響を確認し、必要な承認を得る。秘密値・個人情報・非公開資料を公開リポジトリへ含めない。
- Markdown は LF、日本語コミット。文書のみの修正ではアプリのコード、バージョン、配布設定を変更しない。

## 2026-12-23 確認
- README.md と kuutune_connecter/DOCS.md の配布参照は新所有者名へ反映済み。旧URLの既存登録に関する互換性案内は維持する。
- 実機・クラウド・アプリ更新の検証は今回の対象外。次の変更時に必要な検証を個別に実施する。
