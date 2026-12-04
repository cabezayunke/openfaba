import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { realpathSync } from 'fs';
import { isLoggedIn, login, logout, myFabaApi } from './helpers/auth.js';
import { downloadFile } from './helpers/s3.js';
import {
  clearCharacterFolder,
  deviceMountPoint,
  ejectDevice,
  isCharacterDir,
  isDeviceConnected,
  listCharacterFolders,
  prepareCharacterFolder,
  trackFileName,
} from './helpers/disk.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PORT = process.env.PORT || 3333;
const HOST = '127.0.0.1';
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map(host => `http://${host}`));

const app = express();
// The page and the API share one origin, so no CORS headers: other websites must not call this API.
// Host blocks DNS rebinding (a website pointing its own domain at 127.0.0.1);
// Origin blocks cross-site form posts, which browsers send without a preflight.
app.use((req, res, next) => {
  const { host, origin } = req.headers;
  if (!ALLOWED_HOSTS.has(host) || (origin && !ALLOWED_ORIGINS.has(origin))) {
    return res.status(403).send('Forbidden');
  }
  next();
});
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

// API Routes

// Check if Faba is connected
app.get('/api/faba/status', (_req, res) => {
  const connected = isDeviceConnected();
  let contents = [];

  if (connected) {
    try {
      contents = listCharacterFolders();
    } catch (e) {
      console.error('Error reading Faba:', e);
    }
  }

  res.json({ connected, mountPoint: deviceMountPoint(), contents });
});

// Login
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    await login(email, password);
    res.json({ success: true, email });
  } catch (err) {
    console.error('Auth error:', err);
    res.status(401).json({ success: false, error: err.message });
  }
});

// Logout
app.post('/api/auth/logout', (_req, res) => {
  logout();
  res.json({ success: true });
});

// Check auth status
app.get('/api/auth/status', (_req, res) => {
  res.json({ authenticated: isLoggedIn() });
});

// Get user's characters/content
app.get('/api/content/characters', async (_req, res) => {
  try {
    const data = await myFabaApi('/user/characters');
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Get audio details for a character
app.get('/api/content/audio/:characterId', async (req, res) => {
  try {
    const data = await myFabaApi(`/user/audio?characterId=${req.params.characterId}`);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Register new content via QR code
app.post('/api/content/register', async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, error: 'Missing code' });
    }

    const data = await myFabaApi('/miniature/pair', 'POST', { code });

    if (data.result) {
      res.json({
        success: true,
        message: 'Contenuto registrato con successo!',
        data: data.data
      });
    } else {
      res.json({
        success: false,
        error: data.message || 'Invalid code'
      });
    }
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Sync a character to Faba (with SSE progress)
app.post('/api/sync/stream', async (req, res) => {
  const { characterDir, tracks } = req.body;

  // Setup SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendProgress = (step, message, detail = '', progress = 0, total = 0) => {
    res.write(`data: ${JSON.stringify({ step, message, detail, progress, total })}\n\n`);
  };

  try {
    if (!isCharacterDir(characterDir) || !Array.isArray(tracks)) {
      sendProgress('error', 'Invalid request', 'Invalid folder or tracks');
      res.end();
      return;
    }

    if (!isDeviceConnected()) {
      sendProgress('error', 'FABA not connected', 'Connect the device and try again');
      res.end();
      return;
    }

    const totalTracks = tracks.filter(t => t.audioUrl).length;

    // Step 1: Prepare folder
    sendProgress('prepare', 'Preparazione cartella', `Cartella: ${characterDir}`, 0, totalTracks);

    const { dir: targetDir, removed } = prepareCharacterFolder(characterDir);
    if (removed > 0) {
      sendProgress('prepare', 'Pulizia cartella', `Rimozione ${removed} file esistenti`, 0, totalTracks);
    }

    // Step 2: Download and write each track
    const results = [];
    let trackNum = 0;

    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (!track.audioUrl) continue;

      trackNum++;
      const filename = trackFileName(i);
      const destPath = join(targetDir, filename);
      const fileSize = track.fileSize ? `(${(track.fileSize / 1024).toFixed(0)} KB)` : '';

      // Download phase
      sendProgress('download', `Download dal server`, `Traccia ${trackNum}/${totalTracks}: ${filename} ${fileSize}`, trackNum, totalTracks);

      try {
        await downloadFile(track.audioUrl, destPath);

        // Write phase (file is already written, but we signal completion)
        sendProgress('write', `Scrittura su FABA`, `Traccia ${trackNum}/${totalTracks}: ${filename} salvata`, trackNum, totalTracks);

        results.push({ filename, success: true });
      } catch (e) {
        sendProgress('error', `Track ${trackNum} failed`, e.message, trackNum, totalTracks);
        results.push({ filename, success: false, error: e.message });
      }
    }

    // Step 3: Complete
    const successCount = results.filter(r => r.success).length;
    const failCount = results.filter(r => !r.success).length;

    if (failCount === 0) {
      sendProgress('complete', 'Sincronizzazione completata!', `${successCount} tracce sincronizzate su FABA`, totalTracks, totalTracks);
    } else {
      sendProgress('complete', 'Sync finished with errors', `${successCount} OK, ${failCount} failed`, totalTracks, totalTracks);
    }

    sendProgress('done', 'done', JSON.stringify({ success: true, results }), totalTracks, totalTracks);

  } catch (e) {
    sendProgress('error', 'Error', e.message);
  }

  res.end();
});

// Delete content from Faba
app.delete('/api/sync/character/:folder', (req, res) => {
  const { folder } = req.params;
  if (!isCharacterDir(folder)) {
    return res.status(400).json({ error: 'Invalid folder' });
  }
  if (!isDeviceConnected()) {
    return res.status(400).json({ error: 'Faba not connected' });
  }
  try {
    const deleted = clearCharacterFolder(folder);
    if (deleted === null) {
      return res.status(404).json({ error: 'Folder not found' });
    }
    res.json({ success: true, deleted });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Eject Faba (macOS only for now, see helpers/disk.js)
app.post('/api/faba/eject', async (_req, res) => {
  try {
    const message = await ejectDevice();
    res.json({ success: true, message });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export { app };

export function startServer(port = PORT) {
  return app.listen(port, HOST, () => {
    console.log(`
  ╔═══════════════════════════════════════╗
  ║         FABA Sync - Web App           ║
  ╠═══════════════════════════════════════╣
  ║  Open: http://localhost:${port}          ║
  ╚═══════════════════════════════════════╝
  `);
  });
}

// Start only when run directly (`node server.js`), so tests can import the app.
if (process.argv[1] && realpathSync(process.argv[1]) === __filename) {
  startServer();
}
