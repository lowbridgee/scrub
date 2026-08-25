# Changelog

Scrubの主な変更を記録します。

## [0.1.0] - 2026-08-25

### Added

- Morning Scrub、Today、Later、Parking、Evening、Recoveryの日次ループ
- 長期的な方向へ小さく進むTricklesとtouch履歴
- SQLiteによるローカル保存と、Option + SpaceのParkingショートカット
- TypeScript / Rustの自動テストとmacOS Release workflow

### Fixed

- macOSアプリとDMGにScrubアイコンが表示されない問題
- Morning Scrubの判断時にSQLite接続が自己ロックする問題
