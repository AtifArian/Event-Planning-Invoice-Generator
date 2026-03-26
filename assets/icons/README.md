# App Logo and Installer Guide

## 1) App logo files
Place your logo files in this folder:

- `assets/icons/app.png` → runtime app window icon (used if present)
- `assets/icons/app.ico` → Windows installer/app icon for packaged build

Recommended sizes:

- `app.png`: 512x512 (or 256x256 minimum)
- `app.ico`: multi-size ICO containing 16, 32, 48, 256 px layers

## 2) Make installer (.exe)
From project root, run:

```bash
npm install
npm run dist:win
```

Output folder:

- `dist/`

The NSIS setup `.exe` is generated in `dist/` and can be copied to another Windows PC.

## 3) If icon is not picked in installer
If you want to force installer icon usage, add this in `package.json` under `build.win`:

```json
"icon": "assets/icons/app.ico"
```

(Only do this after `app.ico` exists.)
