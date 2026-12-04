# OpenFaba

An open-source alternative to the official myFaba Desktop app for managing your FABA device.

<img width="1710" height="989" alt="image" src="https://github.com/user-attachments/assets/68ba7710-83b9-42cf-946e-8b7578b3cf45" />


## Features

- **Content sync**: download the content you bought and sync it to your FABA
- **QR code scanner**: add new content by scanning its QR code or entering the code by hand
- **Live progress**: see each track as it is downloaded and written to the device
- **Saved login**: your login is saved locally, so you don't have to enter it again
- **Custom figures**: put your own MP3s on the box and play them with an NFC tag you write yourself (original FABA only, not FABA+). Their names are saved on the box, in `openfaba-custom.json` next to `MKI01/`. Add tracks from MP3 files (picked or dragged in) or YouTube links, and put them in order when adding them or later
- **MP3 backups**: download the content on your account, or a custom figure, as a zip of MP3s. Back up every custom figure in one zip and restore it onto a new box under the same IDs, so your NFC tags keep working
- **Names for everything on the box**: the device list names the official figures you don't own too, with their language, from the community list of figure IDs (see Credits). Search it by name or folder, and filter it by language

## Requirements

- Node.js 18+
- A myFaba account with purchased content
- A FABA device connected over USB (macOS only for now, see `helpers/disk.js`)

Optional, for adding custom tracks from YouTube links: [yt-dlp](https://github.com/yt-dlp/yt-dlp) and ffmpeg (`brew install yt-dlp ffmpeg`). Only add videos you're allowed to download.

## Installation

```bash
git clone https://github.com/gabro/openfaba.git
cd openfaba
npm install
npm start
```

Then open http://localhost:3333 in your browser.

## Architecture

```
openfaba/
├── server.js          # Express app: local-only checks, static files, mounts the routes
├── routes/            # One file per API area: auth, content, custom, device, sync
├── helpers/
│   ├── auth.js        # Cognito login, saved login file, myFaba API client
│   ├── custom.js      # Custom figures: IDs 5000-9998, names saved on the box
│   ├── disk.js        # Where the device is mounted, eject, track folders
│   ├── mki.js         # MP3 <-> FABA track format
│   └── s3.js          # Track downloads from myFaba (S3 or its Lambda)
├── public/
│   ├── index.html     # The page
│   ├── app.js         # The page's script
│   └── style.css
├── test/              # Jest tests
└── docs/
    └── ARCHITECTURE.md
```

### Backend

The Node.js/Express backend handles:

- **Authentication**: logs in with AWS Cognito and refreshes the tokens when they expire
- **API proxy**: forwards requests to the myfaba.com API
- **Files**: downloads the .MKI files and writes them to the FABA device
- **SSE (Server-Sent Events)**: streams the sync progress to the page

It listens on 127.0.0.1 only and refuses requests from other websites.

### Frontend (public/)

A vanilla JS single-page app that offers:

- Login with your myFaba account
- Your purchased content
- Sync with a live progress bar
- A QR code scanner to add new content

## myFaba API

The app uses these `cms.myfaba.com` endpoints:

| Endpoint | Description |
|----------|-------------|
| `GET /api/v1/user/characters` | The user's content |
| `GET /api/v1/user/audio` | Audio details and download URLs |
| `POST /api/v1/miniature/pair` | Register new content with a QR code |

### Authentication

Authentication goes through AWS Cognito:
- User Pool: `eu-west-3_55n00IVB6`
- Region: `eu-west-3`

## FABA file format

The FABA device mounts as USB storage (`/Volumes/FABA-BOX` on macOS).

Layout:
```
FABA-BOX/
└── MKI01/
    ├── K0000/          # Content slot
    │   ├── CP01.MKI    # Track 1
    │   ├── CP02.MKI    # Track 2
    │   └── ...
    ├── K0001/
    └── ...
```

`.MKI` files use a proprietary format (audio encoded for the device's chip).

## Development

```bash
npm run lint   # Biome
npm test       # Jest
```

## Credits

- Icons: [Lucide](https://lucide.dev) (ISC). `public/icons.svg` holds the ones the page uses,
  built with `node scripts/icons.mjs path/to/lucide-static` (see the script).
- The FABA track format, the NFC tag format and the list of known figure IDs come from
  [myfaba-hacks](https://github.com/wansors/myfaba-hacks) (GPL-3.0).
  `public/known-figures.json` is built from its `TAGS.md` with
  `node scripts/known-figures.mjs path/to/TAGS.md`.

## License

MIT

## Disclaimer

This project is not affiliated with FABA S.r.l. It is an independent project made for personal use.
