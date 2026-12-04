// /api/auth: log in, log out, and check whether the user is logged in.
import express from 'express';
import { isLoggedIn, login, logout } from '../helpers/auth.js';

const router = express.Router();

// Login
router.post('/login', async (req, res) => {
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
router.post('/logout', (_req, res) => {
  logout();
  res.json({ success: true });
});

// Check auth status
router.get('/status', (_req, res) => {
  res.json({ authenticated: isLoggedIn() });
});

export default router;
