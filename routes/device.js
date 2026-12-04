// /api/faba: the FABA device's connection status, its tracks, and eject.
import express from 'express';
import {
  deviceMountPoint,
  ejectDevice,
  forgetFolderScan,
  isCharacterDir,
  isDeviceConnected,
  isTrackNumber,
  listCharacterFolders,
  readTrack,
  refreshFolderScan,
} from '../helpers/disk.js';
import { decrypt } from '../helpers/mki.js';

const router = express.Router();

// Check if Faba is connected. The folder list is read once and reused;
// ?refresh=1 (the Refresh button) reads the box again.
router.get('/status', async (req, res) => {
  const connected = isDeviceConnected();
  if (!connected) {
    forgetFolderScan(); // a box plugged back in may have changed
    return res.json({ connected, mountPoint: deviceMountPoint(), contents: [] });
  }
  if (req.query.refresh) refreshFolderScan();
  try {
    res.json({ connected, mountPoint: deviceMountPoint(), contents: await listCharacterFolders() });
  } catch (e) {
    res.json({ connected, mountPoint: deviceMountPoint(), contents: null, error: e.message });
  }
});

// Play a track that is on the box: decrypted back to a normal MP3.
router.get('/tracks/:folder/:number', async (req, res) => {
  const trackNumber = Number(req.params.number);
  if (!isCharacterDir(req.params.folder)) return res.status(400).json({ error: 'Invalid folder' });
  if (!isTrackNumber(trackNumber)) return res.status(400).json({ error: 'Track number must be 1-99' });
  if (!isDeviceConnected()) return res.status(400).json({ error: 'FABA not connected' });
  try {
    const track = await readTrack(req.params.folder, trackNumber);
    if (!track) return res.status(404).json({ error: 'Track not found' });
    res.type('audio/mpeg').send(decrypt(track));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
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
