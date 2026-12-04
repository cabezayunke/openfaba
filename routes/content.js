// /api/content: the user's myFaba content, fetched from the myFaba API.
import express from 'express';
import { isLoggedIn, myFabaApi } from '../helpers/auth.js';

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
    res.status(errorStatus()).json({ success: false, error: e.message });
  }
});

export default router;
