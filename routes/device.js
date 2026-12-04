// /api/faba: the FABA device's connection status, and eject.
import express from 'express';
import { deviceMountPoint, ejectDevice, isDeviceConnected, listCharacterFolders } from '../helpers/disk.js';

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
