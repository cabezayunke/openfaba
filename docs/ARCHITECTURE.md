# OpenFaba architecture

## Overview

OpenFaba has two main parts:

1. **Node.js backend** - an Express server that proxies the myFaba API and handles the file operations on the device
2. **Web frontend** - a single-page app that runs in the browser

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│     Browser     │────▶│  Node.js Server │────▶│  cms.myfaba.com │
│   (Frontend)    │◀────│    (Backend)    │◀────│     (API)       │
└─────────────────┘     └────────┬────────┘     └─────────────────┘
                                 │
                                 ▼
                        ┌─────────────────┐
                        │   FABA Device   │
                        │  (USB Storage)  │
                        └─────────────────┘
```

## Backend

`server.js` listens on 127.0.0.1 only, refuses requests whose Host or Origin is not
this server, serves `public/`, and mounts one router per API area from `routes/`.
The work is done in `helpers/`:

- `helpers/auth.js` - Cognito login, the saved login file, token refresh, and the myFaba API client
- `helpers/disk.js` - where the device is mounted, eject, and the track folders on it
- `helpers/s3.js` - downloads track files, only from myFaba (its S3 bucket or its download Lambda)

### Dependencies

- `express` - web server
- `amazon-cognito-identity-js` - AWS Cognito authentication
- the built-in `fetch` (Node 18+) - HTTP client for the myFaba API

### Endpoints

#### Authentication (`routes/auth.js`)

```
POST /api/auth/login
  Body: { email, password }
  Response: { success: true, email }

POST /api/auth/logout
  Response: { success: true }

GET /api/auth/status
  Response: { authenticated: boolean }
```

#### Content (`routes/content.js`)

```
GET /api/content/characters
  Response: { data: [...] }  // the user's content

GET /api/content/audio/:characterId
  Response: { data: [...] }  // audio details with download URLs

GET /api/content/:folder/download
  A zip of MP3s of content on your account (e.g. K0478), downloaded from myFaba and
  decrypted. 404 for anything myFaba doesn't list for your account.

POST /api/content/register
  Body: { code }
  Response: { success: boolean, message, data }
```

These answer 401 once the session has ended (for example when Cognito refuses
the token refresh), and 500 for other errors.

#### Sync (`routes/sync.js`)

```
POST /api/sync/stream
  Body: { characterDir: "K0128", tracks: [{ audioUrl, fileSize }, ...] }
  Response: Server-Sent Events stream
  Events: { step, message, detail, progress, total }

  Step values:
  - prepare: preparing the folder
  - download: downloading from the server
  - write: writing to the FABA
  - complete: finished
  - error: an error (for one track, or for the whole sync)
  - done: end of the stream

DELETE /api/sync/character/:folder
  Response: { success: boolean, deleted: number }
```

#### Device (`routes/device.js`)

```
GET /api/faba/status[?refresh=1]
  Response: { connected: boolean, mountPoint, contents: [...] }
            or { connected: true, mountPoint, contents: null, error } if the box can't be read
  The folder list (or the read error) is reused until this app changes a folder, the
  box is unplugged, or ?refresh=1 (the Refresh button) asks for a new read: reading
  about 900 folders on a slow box can take minutes. Refresh while a read is running
  waits for that read instead of starting another.

GET /api/faba/tracks/:folder/:number
  A track on the box, decrypted back to MP3, for playback in the device list.

POST /api/faba/eject
  Response: { success: boolean, message }
```

#### Custom figures (`routes/custom.js`)

Your own MP3s on the box, played by an NFC tag you write yourself. IDs 5000-9998;
the names are saved on the box in `openfaba-custom.json`, next to `MKI01/` (not inside it,
where the box looks for tracks), so they travel with the tracks. Every route needs the box;
`GET /api/custom` answers `{ connected: false, figures: [] }` without it.
Every `/:id` route only reaches figures created here, never official ones.
Track files are read and written asynchronously, so a slow box never blocks other requests;
errors answer JSON.

```
GET /api/custom
  Response: { connected, figures: [{ id, name, folder, nfcText, trackCount, tracks }] }
  tracks: each track's title (its MP3's file name), or null if uploaded without one.

POST /api/custom                       (needs the box)
  Body: { name }
  Creates the figure under the first free ID that has no folder on the box.

PATCH /api/custom/:id
  Body: { name }

DELETE /api/custom/:id                 (needs the box)
  Deletes the folder on the box and the saved name.

DELETE /api/custom/:id/tracks          (needs the box)
  Removes every track, keeping the figure.

PUT /api/custom/:id/tracks/:number[?title=…]  (needs the box)
  Body: the MP3 file, Content-Type: audio/mpeg, up to 100 MB. :number is 1-99.
  Converted to the box's format (helpers/mki.js) and saved as CPnn.MKI.

PUT /api/custom/:id/order              (needs the box)
  Body: { order: [3, 1, 2] }, the old track numbers in their new order.
  Moved tracks are rewritten with their new title tag (K5000CP01…): new files are
  written as CPnn.MKI.new first, then renamed over the old ones, so a failure loses nothing.

GET /api/custom/:id/download           (needs the box)
  The figure's tracks as a zip of MP3s.

GET /api/custom/backup                 (needs the box)
  One zip: openfaba-custom.json (the names) and K5000/01.mp3, K5000/02.mp3…

POST /api/custom/restore               (needs the box)
  Body: a backup zip, Content-Type: application/zip, up to 1 GB.
  Response: { restored: [{ id, name, trackCount }], skipped: [{ id, name, reason }] }
  Figures go back under their old IDs; an ID already used on the box is skipped.

GET /api/custom/:id/tracks/:number     (needs the box)
  The track decrypted back to MP3, for playback.
```

#### YouTube (`routes/youtube.js`)

```
POST /api/youtube
  Body: { url }  (https YouTube links only)
  Response: the audio as audio/mpeg, its title in X-Track-Title (URI-encoded).
  Runs yt-dlp (with ffmpeg) without a shell or its config file, the URL after `--`, one video
  (a playlist link gives its first), up to 100 MB (413 above),
  in a temporary folder that is removed afterwards. 501 with how to install them when
  they're missing; 502 with yt-dlp's reason when a video can't be downloaded.
```

The page adds the MP3 to the tracks modal like a picked file, and uploads it with
`PUT /api/custom/:id/tracks/:number`.

Write `nfcText` (`02190530` + ID + `00`) on an NTAG213 or NTAG215 tag as an NDEF text record.

### Saved login

The login is saved to `~/.faba-credentials.json`, readable by the owner only
(`FABA_CREDENTIALS_FILE` overrides the path):

```json
{
  "email": "user@example.com",
  "tokens": {
    "idToken": "...",
    "accessToken": "...",
    "refreshToken": "..."
  }
}
```

## Frontend (public/)

### Structure

`index.html` with `style.css` and `app.js`, a classic script (not a module) so the
`onclick` handlers find its functions. No build step.

`known-figures.json` names the official figures by folder (`K0010` → name, language),
so the device list can name figures that are not on your account. It is built from
`TAGS.md` in [myfaba-hacks](https://github.com/wansors/myfaba-hacks) by
`node scripts/known-figures.mjs path/to/TAGS.md`.

### UI components

1. **Status bar** - FABA connection and login status
2. **Login card** - login form
3. **Content grid** - content with sync/delete actions
4. **QR scanner modal** - webcam scanner plus manual entry
5. **Progress overlay** - live sync progress

### External libraries

- `html5-qrcode` (CDN, pinned with an SRI hash) - QR code scanner using the webcam

### Sync flow

```
1. Click "Sync"
   │
2. Fetch /api/content/audio/:id
   │
3. Find the matching characterDir
   │
4. POST to /api/sync/stream and read the SSE stream
   │
5. Receive progress events:
   │  - prepare
   │  - download (for each track)
   │  - write (for each track)
   │  - complete
   │  - done
   │
6. Close the stream, refresh the UI
```

## myFaba API (reverse engineered)

### Authentication

AWS Cognito User Pool in `eu-west-3`:
- User Pool ID: `eu-west-3_55n00IVB6`
- Client ID: `578g34gv9hski7agkj66ecrcup`

### Main endpoints

Base URL: `https://cms.myfaba.com/api/v1`

#### GET /user/characters
Returns the content linked to the user's account.

#### GET /user/audio
Returns all audio, with download URLs (the S3 bucket, or since late 2026 a Lambda URL with a `token`; both serve `.MKI` files).

Response:
```json
{
  "data": [
    {
      "characterDir": "K0128",
      "chapters": [
        {
          "audioUrl": "https://myfaba.s3.../.MKI?...",
          "audioUrlMP3": "https://myfaba.s3.../.mp3?...",
          "fileSize": 456724,
          "order": 1
        }
      ]
    }
  ]
}
```

#### POST /miniature/pair
Registers new content with a QR code.

```json
// Request
{ "code": "ABC123XYZ" }

// Response (success)
{ "result": true, "message": "...", "data": {...} }

// Response (error)
{ "result": false, "message": "Miniature not found", "code": 404 }
```

## FABA file format

### Device layout

```
/Volumes/FABA-BOX/     (macOS; other OSes not supported yet, see helpers/disk.js)
│
└── MKI01/
    ├── K0000/         # Slot 0 (default/empty)
    ├── K0001/         # Slot 1
    │   ├── CP01.MKI   # Track 1
    │   ├── CP02.MKI   # Track 2
    │   └── ...
    ├── K0128/         # Slot 128
    └── ...
```

### .MKI files

`.MKI` files are MP3s whose only tag is an ID3v2.3 title `K<figure>CP<track>`
(for example `K0128CP01`), with every byte rotated left 3 bits and XORed with
a repeating key `30 05 19 20`. The box only plays a track whose title matches
its folder and file name. See `helpers/mki.js`.

The myFaba server provides both the `.MKI` files (for the device) and `.mp3` files (for previews in the app).

### Naming

- `K` + 4 digits = slot/folder (e.g. `K0128`)
- `CP` + 2 digits + `.MKI` = track (e.g. `CP01.MKI`)
