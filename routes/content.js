// /api/content: the user's myFaba content, fetched from the myFaba API.
import express from 'express';
import { isLoggedIn, myFabaApi } from '../helpers/auth.js';
import { decrypt, stripTags } from '../helpers/mki.js';
import { fetchTrack } from '../helpers/s3.js';
import { fileNameOf, zip } from '../helpers/zip.js';

const router = express.Router();

// 401 once the session is gone (logged out, or Cognito refused the refresh), so the
// page can show the login form again; any other failure is a 500.
const errorStatus = () => (isLoggedIn() ? 500 : 401);

// Get user's characters/content
router.get('/characters', async (_req, res) => {
  try {
    const data = await myFabaApi('/user/characters');
    res.json(data);
  } catch (e) {
    res.status(errorStatus()).json({ error: e.message });
  }
});

// Get audio details for a character
router.get('/audio/:characterId', async (req, res) => {
  try {
    const data = await myFabaApi(`/user/audio?characterId=${encodeURIComponent(req.params.characterId)}`);
    res.json(data);
  } catch (e) {
    res.status(errorStatus()).json({ error: e.message });
  }
});

// myFaba writes folders as K478 or K0478.
const folderOf = (dir) => (/^K\d+$/.test(dir ?? '') ? `K${dir.slice(1).padStart(4, '0')}` : dir);

// Content on your account as a zip of MP3s, a backup to keep outside the box. Only
// what myFaba lists for your account can be downloaded: it comes from your myFaba
// audio, never from the box.
router.get('/:folder/download', async (req, res) => {
  try {
    const folder = req.params.folder;
    if (!/^K\d{4}$/.test(folder)) return res.status(400).json({ error: 'Invalid folder' });
    const [characters, audio] = await Promise.all([myFabaApi('/user/characters'), myFabaApi('/user/audio?characterId=0')]);
    const group = audio.data?.find((g) => folderOf(g.characterDir) === folder);
    if (!group?.chapters?.length) return res.status(404).json({ error: 'Not on your account' });
    const character = characters.data?.find((c) => folderOf(c.characterDir) === folder);
    const title = fileNameOf(character?.title || character?.character || folder);

    const chapters = [...group.chapters].sort((a, b) => a.order - b.order);
    const files = [];
    for (const [i, chapter] of chapters.entries()) {
      // Without the box's title tag (K0478CP01): players show the file name instead.
      const track = stripTags(decrypt(await fetchTrack(chapter.audioUrl)));
      files.push({ name: `${title} - ${String(i + 1).padStart(2, '0')}.mp3`, data: track });
    }
    res.attachment(`${title}.zip`).type('application/zip').send(zip(files));
  } catch (e) {
    res.status(errorStatus()).json({ error: e.message });
  }
});

// Register new content via QR code
router.post('/register', async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, error: 'Missing code' });
    }

    const data = await myFabaApi('/miniature/pair', 'POST', { code });

    if (data.result) {
      res.json({
        success: true,
        message: 'Content registered!',
        data: data.data
      });
    } else {
      res.json({
        success: false,
        error: data.message || 'Invalid code'
      });
    }
  } catch (e) {
    res.status(errorStatus()).json({ success: false, error: e.message });
  }
});

export default router;
