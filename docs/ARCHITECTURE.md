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
- `helpers/s3.js` - downloads track files, only from the myFaba S3 bucket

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
GET /api/faba/status
  Response: { connected: boolean, mountPoint, contents: [...] }

POST /api/faba/eject
  Response: { success: boolean, message }
```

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
Returns all audio, with pre-signed S3 download URLs.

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

`.MKI` files are audio in a proprietary format, probably:
- encoded for the device's audio chip
- not decodable without knowing the algorithm

The myFaba server provides both the `.MKI` files (for the device) and `.mp3` files (for previews in the app).

### Naming

- `K` + 4 digits = slot/folder (e.g. `K0128`)
- `CP` + 2 digits + `.MKI` = track (e.g. `CP01.MKI`)
