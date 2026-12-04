// /api/custom: custom figures, made from your own MP3 files.
import express from 'express';
import { addFigure, getFigure, isCustomId, listFigures, nfcText, removeFigure, renameFigure } from '../helpers/custom.js';
import {
  characterFolderExists,
  countTracks,
  isDeviceConnected,
  isTrackNumber,
  prepareCharacterFolder,
  readTrack,
  removeCharacterFolder,
  writeTrack,
} from '../helpers/disk.js';
import { decrypt, toFabaTrack } from '../helpers/mki.js';

const router = express.Router();

const MAX_NAME_LENGTH = 60;
const folderOf = (id) => `K${id}`;

const cleanName = (name) => (typeof name === 'string' ? name.trim() : '');
const isValidName = (name) => name.length > 0 && name.length <= MAX_NAME_LENGTH;
const NAME_ERROR = { error: `Name must be 1-${MAX_NAME_LENGTH} characters` };

const toResponse = async ({ id, name }) => ({
  id,
  name,
  folder: folderOf(id),
  nfcText: nfcText(id),
  trackCount: await countTracks(folderOf(id)),
});

// Express 4 does not catch a rejected promise: pass it on to the error handler below.
const handle = (fn) => (req, res, next) => fn(req, res).catch(next);

// Every /:id route works on a custom figure listed in the names file, nothing else:
// the official figures' folders on the box can't be reached from here. The names
// file is on the box, so every /:id route needs the box.
router.param('id', async (req, res, next, id) => {
  if (!isCustomId(id)) return res.status(400).json({ error: 'Invalid custom figure ID' });
  if (!isDeviceConnected()) return res.status(400).json({ error: 'FABA not connected' });
  try {
    req.figure = await getFigure(id);
  } catch (e) {
    return next(e);
  }
  if (!req.figure) return res.status(404).json({ error: 'Unknown custom figure' });
  next();
});

// Changing the box needs the box.
const requireDevice = (_req, res, next) => {
  if (!isDeviceConnected()) return res.status(400).json({ error: 'FABA not connected' });
  next();
};

const requireTrackNumber = (req, res, next) => {
  req.trackNumber = Number(req.params.number);
  if (!isTrackNumber(req.trackNumber)) return res.status(400).json({ error: 'Track number must be 1-99' });
  next();
};

router.get(
  '/',
  handle(async (_req, res) => {
    // The names are on the box: nothing to list without it.
    if (!isDeviceConnected()) return res.json({ connected: false, figures: [] });
    res.json({ connected: true, figures: await Promise.all((await listFigures()).map(toResponse)) });
  }),
);

// Creates a figure under the first free ID and its empty folder on the box.
router.post(
  '/',
  requireDevice,
  handle(async (req, res) => {
    const name = cleanName(req.body?.name);
    if (!isValidName(name)) return res.status(400).json(NAME_ERROR);
    const figure = await addFigure(name, (id) => characterFolderExists(folderOf(id)));
    prepareCharacterFolder(folderOf(figure.id));
    res.status(201).json(await toResponse(figure));
  }),
);

router.patch(
  '/:id',
  handle(async (req, res) => {
    const name = cleanName(req.body?.name);
    if (!isValidName(name)) return res.status(400).json(NAME_ERROR);
    await renameFigure(req.params.id, name);
    res.json(await toResponse({ id: req.params.id, name }));
  }),
);

router.delete(
  '/:id',
  requireDevice,
  handle(async (req, res) => {
    await removeCharacterFolder(folderOf(req.params.id));
    await removeFigure(req.params.id);
    res.json({ success: true });
  }),
);

// Removes every track, before uploading a new list.
router.delete('/:id/tracks', requireDevice, (req, res) => {
  const { removed } = prepareCharacterFolder(folderOf(req.params.id));
  res.json({ success: true, removed });
});

// Uploads one MP3 as track :number (1-99), converted to the box's format.
router.put(
  '/:id/tracks/:number',
  requireDevice,
  requireTrackNumber,
  express.raw({ type: 'audio/mpeg', limit: '100mb' }),
  handle(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Send the MP3 file as audio/mpeg' });
    let track;
    try {
      track = toFabaTrack(req.body, req.params.id, req.trackNumber);
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    await writeTrack(folderOf(req.params.id), req.trackNumber, track);
    res.json({ success: true, trackCount: await countTracks(folderOf(req.params.id)) });
  }),
);

// Plays a track back: decrypted to a normal MP3.
router.get(
  '/:id/tracks/:number',
  requireDevice,
  requireTrackNumber,
  handle(async (req, res) => {
    const track = await readTrack(folderOf(req.params.id), req.trackNumber);
    if (!track) return res.status(404).json({ error: 'Track not found' });
    res.type('audio/mpeg').send(decrypt(track));
  }),
);

// Disk errors (box unplugged mid-upload, drive full…) answer JSON like the rest of the API.
router.use((err, _req, res, _next) => {
  console.error('Custom figures error:', err);
  res.status(err.status || 500).json({ error: err.message });
});

export default router;
