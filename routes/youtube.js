// /api/youtube: a YouTube video's audio as an MP3, to add to a custom figure.
import express from 'express';
import { downloadAudio } from '../helpers/youtube.js';

const router = express.Router();

// Body: { url }. Answers the MP3, its title in X-Track-Title (URI-encoded).
router.post('/', async (req, res) => {
  try {
    const { title, mp3 } = await downloadAudio(req.body?.url);
    res.set('X-Track-Title', encodeURIComponent(title)).type('audio/mpeg').send(mp3);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

export default router;
