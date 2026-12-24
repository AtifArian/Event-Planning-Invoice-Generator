# Chitradarpan Planner

Windows app for event invoices, payments and accounts. Built with Rust, [Tauri](https://tauri.app) and SQLite.

- Wedding and birthday invoices, saved as PDF
- Payments, event costs and profit per event
- Accounts: cash, mobile banking, bank and card balances, expenses, income, transfers, and who still owes money
- Team members and who works at which event
- JSON export and import, CSV export, and scheduled Google Drive backups
- Updates itself

## Releasing an update

```bash
npm run release
```

This runs the tests, raises the version, and pushes a version tag. GitHub then builds the installer and publishes it. Installed apps find it within four hours, or at their next start. *Settings → Check for updates* downloads and installs it right away.

One-time setup: updates are signed, so the repository needs the private key as the Actions secret `TAURI_SIGNING_PRIVATE_KEY`. **Keep a backup of that key.** Without it, installed apps can't accept any further update.

## Installing on a PC

Download the setup file from the [latest release](https://github.com/AtifArian/Event-Planning-Invoice-Generator/releases/latest) and run it. It replaces the old version and keeps its data, Google settings (`.env`) and Google login. Don't uninstall the old version first: its uninstaller deletes the `.env` file. The setup file isn't signed with a paid certificate, so Windows may show "Windows protected your PC": choose *More info*, then *Run anyway*. Later updates don't need this.

Data lives in `%APPDATA%\chitradarpan-planner-desktop`. A copy of the database is put in `data\backups` there before a new version first opens it.

### Google Drive backup

Only needed on a PC that never had the app set up for Drive. Copy `.env.example` to `%APPDATA%\chitradarpan-planner-desktop\.env`, fill in the Google details, and restart the app. Never commit that file.

## Working on the app

Needs [Rust](https://rustup.rs) and Node.js 22.

```bash
npm install
npm run dev      # run the app
npm test         # unit tests, and a comparison with answers recorded from the old Electron app
npm run build    # build the installer
```

Set `PLANNER_DATA_DIR` to use another data folder while testing.

| Folder | What it holds |
| --- | --- |
| `ui/` | The screens, in plain HTML, CSS and JavaScript |
| `src-tauri/src/` | Invoices, accounts, PDF, Drive backup and updates |
| `src-tauri/migrations/` | Database changes, applied in order at startup |
| `tests/parity/`, `rust/app-cases/` | The comparison with the old app |

## License

UNLICENSED: all rights reserved.
