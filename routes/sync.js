// /api/sync: write a character's tracks to the device, and delete them.
import express from 'express';
import { join } from 'path';
import { clearCharacterFolder, forgetFolderScan, isCharacterDir, isDeviceConnected, prepareCharacterFolder, trackFileName } from '../helpers/disk.js';
import { downloadFile } from '../helpers/s3.js';

const router = express.Router();

// Sync a character to Faba (with SSE progress)
router.post('/stream', async (req, res) => {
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
    sendProgress('prepare', 'Preparing folder', `Folder: ${characterDir}`, 0, totalTracks);

    const { dir: targetDir, removed } = prepareCharacterFolder(characterDir);
    if (removed > 0) {
      sendProgress('prepare', 'Clearing folder', `Removing ${removed} existing files`, 0, totalTracks);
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
      sendProgress('download', 'Downloading from the server', `Track ${trackNum}/${totalTracks}: ${filename} ${fileSize}`, trackNum, totalTracks);

      try {
        await downloadFile(track.audioUrl, destPath);

        // Write phase (file is already written, but we signal completion)
        sendProgress('write', 'Writing to FABA', `Track ${trackNum}/${totalTracks}: ${filename} saved`, trackNum, totalTracks);

        results.push({ filename, success: true });
      } catch (e) {
        sendProgress('error', `Track ${trackNum} failed`, e.message, trackNum, totalTracks);
        results.push({ filename, success: false, error: e.message });
      }
    }

    // A status check during the downloads saw a half-written folder: list it again.
    forgetFolderScan();

    // Step 3: Complete
    const successCount = results.filter(r => r.success).length;
    const failCount = results.filter(r => !r.success).length;

    if (failCount === 0) {
      sendProgress('complete', 'Sync complete!', `${successCount} tracks synced to FABA`, totalTracks, totalTracks);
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
router.delete('/character/:folder', (req, res) => {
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

export default router;
