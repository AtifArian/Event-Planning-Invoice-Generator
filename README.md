# Event Planning Invoice Generator

Desktop invoice and event-planning application built with Electron and SQLite, with optional Google Drive backup support.

## Features

- Create and manage invoices for event workflows (including birthday and wedding flows)
- Track payment details and invoice history
- Manage reusable templates and team member assignments
- Export data snapshots
- Optional scheduled backups to Google Drive

## Tech Stack

- Electron
- Node.js
- SQLite (`better-sqlite3`)
- Zod validation

## Getting Started

### Prerequisites

- Node.js (LTS recommended)
- npm

### Installation

```bash
npm install
```

### Environment Configuration

Copy `.env.example` to `.env` and configure values as needed:

```bash
cp .env.example .env
```

Available environment variables:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- `GOOGLE_DRIVE_FOLDER_ID`
- `BACKUP_CRON`
- `ALLOW_OVERPAYMENT`

## Usage

Run the app locally:

```bash
npm start
```

Run in development mode:

```bash
npm run dev
```

## Build & Distribution

Current project scripts:

- `npm run build` — placeholder build step
- `npm run dist:win` — create Windows installer via `electron-builder`

## Project Structure

```text
.
├── app.html              # Renderer entry page
├── electron/             # Main process, IPC, services, database
├── renderer/             # Renderer-side scripts
├── assets/               # App icons and static assets
└── .env.example          # Environment variable template
```

## Data & Backups

- Local data is stored in the Electron user data directory.
- Database migrations run automatically at app startup.
- If Google Drive credentials are configured, backups can run on the schedule defined by `BACKUP_CRON`.

## Contributing

1. Create a feature branch
2. Make focused, minimal changes
3. Run applicable checks
4. Open a pull request with clear context

## License

This repository is currently marked as **UNLICENSED** in `package.json`, which means all rights are reserved unless a license is explicitly added by the maintainers.
