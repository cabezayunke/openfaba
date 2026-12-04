// /api/faba: the FABA device's connection status, its tracks, and eject.
import express from 'express';
import { deviceMountPoint, ejectDevice, isCharacterDir, isDeviceConnected, listCharacterFolders, readTrack } from '../helpers/disk.js';
import { decrypt } from '../helpers/mki.js';

const router = express.Router();

// Check if Faba is connected
router.get('/status', async (_req, res) => {
  const connected = isDeviceConnected();
  let contents = [];

  if (connected) {
    try {
      contents = await listCharacterFolders();
    } catch (e) {
      console.error('Error reading Faba:', e);
    }
  }

  res.json({ connected, mountPoint: deviceMountPoint(), contents });
});

// Play a track that is on the box: decrypted back to a normal MP3.
router.get('/tracks/:folder/:number', (req, res) => {
  if (!isCharacterDir(req.params.folder)) return res.status(400).json({ error: 'Invalid folder' });
  if (!isDeviceConnected()) return res.status(400).json({ error: 'FABA not connected' });
  let track;
  try {
    track = readTrack(req.params.folder, Number(req.params.number));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!track) return res.status(404).json({ error: 'Track not found' });
  res.type('audio/mpeg').send(decrypt(track));
});

// Eject Faba (macOS only for now, see helpers/disk.js)
router.post('/eject', async (_req, res) => {
  try {
    const message = await ejectDevice();
    res.json({ success: true, message });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
