# Scrub

Scrubは、今日の注意資源を配分するためのmacOS向けローカルファースト・デスクトップアプリです。

![Scrubのオンボーディング](./docs/scrub-onboarding.png)

タスクを増やして管理するのではなく、毎日このループを完走することに集中します。

1. **Morning Scrub** — Laterを1件ずつ見て、Today / Later / Deleteを判断する
2. **Today** — 朝に引き受けた仕事だけを実行する
3. **Parking** — 日中の思いつきや割り込みを、現在の作業から退避する
4. **Trickles** — 長期的に重要な方向へ、小さな次の一手で進む
5. **Evening Review** — 未完了と割り込みを再判断し、翌日へ自動で繰り越さない

前日のReviewを行わずに日付をまたいだ場合は、次のMorningより先に**Recovery Review**が始まります。

## プライバシー

- アカウント登録、クラウド同期、テレメトリ、外部API通信はありません。
- リリース版のデータはSQLiteでmacOSのアプリデータ領域にのみ保存されます。
- タスク名や履歴が外部へ送信されることはありません。
- ブラウザ開発モードだけは、UI確認用にlocalStorageを使用します。

## 必要環境

- macOS
- Node.js 20以降
- Rust stable
- [Tauri 2のmacOS前提環境](https://v2.tauri.app/start/prerequisites/)

## 開発

```bash
npm install
npm run dev
```

ブラウザ開発モードではlocalStorageを利用します。実際のSQLite、グローバルショートカット、macOSウィンドウを含めて確認する場合:

```bash
npm run tauri dev
```

Parkingはアプリ内のナビゲーションに加え、デフォルトで `Option + Space` から呼び出せます。OSまたは別アプリとの競合で登録できない場合は、Scrub内に非致命的な警告が表示されます。

## アーキテクチャ

- **Rust**: タスク状態遷移の許可、原子的なSQLite更新、Undo整合性、Recoveryを含む起動時の日次フロー判定
- **React / TypeScript**: 画面、入力、キーボード操作、Repositoryアダプタ
- **SQLite**: Tauri SQL plugin経由のローカル永続化とdecision履歴

Tauriリリースでは中核ルールをRust commandへ問い合わせます。ブラウザ開発モードではUIを単独確認できるよう、同じRepository契約のlocalStorage実装とTypeScriptフォールバックを使います。

## 品質チェック

```bash
npm run lint
npm test
npm run build
cd src-tauri && cargo test
```

## macOSアプリをビルド

```bash
npm run tauri build
```

`.app` と `.dmg` は `src-tauri/target/release/bundle/` 以下に生成されます。v0.1はad-hoc署名で、Apple notarizationは行いません。

### Gatekeeperでブロックされた場合

1. FinderでScrubをControlクリックし、「開く」を選ぶ
2. それでも開けない場合は「システム設定」→「プライバシーとセキュリティ」からScrubの起動を許可する

配布物は信頼できるGitHub Releaseから取得してください。

## リリース

`.github/workflows/release.yml` は次の条件でApple Silicon / Intel向けDMGをビルドし、GitHub Releaseへ添付します。

- `v*` タグのpush
- GitHub Actionsの手動実行

タグは3つのバージョン定義と一致する必要があります。生成したDMGには `SHA256SUMS.txt` を添付し、公開済みReleaseのバイナリは再実行で上書きしません。

## v0.1の既知の制約

- macOSのみ
- クラウド同期、モバイル、通知、自動アップデートはなし
- Developer ID署名とnotarizationはなし
- メニューバー常駐、独立Quick Captureウィンドウはなし
- ブラウザ開発モードのデータはデスクトップ版へ移行されない

## License

[MIT](./LICENSE)
