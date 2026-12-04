import express from 'express';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { realpathSync } from 'fs';
import deviceRoutes from './routes/device.js';
import authRoutes from './routes/auth.js';
import contentRoutes from './routes/content.js';
import syncRoutes from './routes/sync.js';
import customRoutes from './routes/custom.js';
import youtubeRoutes from './routes/youtube.js';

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

app.use('/api/faba', deviceRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/custom', customRoutes);
app.use('/api/youtube', youtubeRoutes);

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
