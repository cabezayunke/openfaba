// /api/custom: custom figures, made from your own MP3 files.
import express from 'express';
import { addFigure, getFigure, isCustomId, listFigures, nfcText, removeFigure, renameFigure } from '../helpers/custom.js';
import { characterFolderExists, countTracks, isDeviceConnected, prepareCharacterFolder, readTrack, removeCharacterFolder, writeTrack } from '../helpers/disk.js';
import { decrypt, toFabaTrack } from '../helpers/mki.js';

const router = express.Router();

const MAX_NAME_LENGTH = 60;
const folderOf = (id) => `K${id}`;

const cleanName = (name) => (typeof name === 'string' ? name.trim() : '');
const isValidName = (name) => name.length > 0 && name.length <= MAX_NAME_LENGTH;

const toResponse = ({ id, name }, connected) => ({
  id,
  name,
  folder: folderOf(id),
  nfcText: nfcText(id),
  trackCount: connected ? countTracks(folderOf(id)) : null,
});

// Every /:id route works on a custom figure saved on this computer, nothing else:
// the official figures' folders on the box can't be reached from here.
router.param('id', (req, res, next, id) => {
  if (!isCustomId(id)) return res.status(400).json({ error: 'Invalid custom figure ID' });
  req.figure = getFigure(id);
  if (!req.figure) return res.status(404).json({ error: 'Unknown custom figure' });
  next();
});

// Changing the box needs the box.
const requireDevice = (_req, res, next) => {
  if (!isDeviceConnected()) return res.status(400).json({ error: 'FABA not connected' });
  next();
};

router.get('/', (_req, res) => {
  const connected = isDeviceConnected();
  res.json({ connected, figures: listFigures().map((figure) => toResponse(figure, connected)) });
});

// Creates a figure under the first free ID and its empty folder on the box.
router.post('/', requireDevice, (req, res) => {
  const name = cleanName(req.body?.name);
  if (!isValidName(name)) return res.status(400).json({ error: `Name must be 1-${MAX_NAME_LENGTH} characters` });
  const figure = addFigure(name, (id) => characterFolderExists(folderOf(id)));
  prepareCharacterFolder(folderOf(figure.id));
  res.status(201).json(toResponse(figure, true));
});

router.patch('/:id', (req, res) => {
  const name = cleanName(req.body?.name);
  if (!isValidName(name)) return res.status(400).json({ error: `Name must be 1-${MAX_NAME_LENGTH} characters` });
  renameFigure(req.params.id, name);
  res.json(toResponse({ id: req.params.id, name }, isDeviceConnected()));
});

router.delete('/:id', requireDevice, (req, res) => {
  removeCharacterFolder(folderOf(req.params.id));
  removeFigure(req.params.id);
  res.json({ success: true });
});

// Removes every track, before uploading a new list.
router.delete('/:id/tracks', requireDevice, (req, res) => {
  const { removed } = prepareCharacterFolder(folderOf(req.params.id));
  res.json({ success: true, removed });
});

const trackNumber = (req) => Number(req.params.number);

// Uploads one MP3 as track :number (1-99), converted to the box's format.
router.put('/:id/tracks/:number', requireDevice, express.raw({ type: 'audio/mpeg', limit: '100mb' }), (req, res) => {
  if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Send the MP3 file as audio/mpeg' });
  try {
    writeTrack(folderOf(req.params.id), trackNumber(req), toFabaTrack(req.body, req.params.id, trackNumber(req)));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  res.json({ success: true, trackCount: countTracks(folderOf(req.params.id)) });
});

// Plays a track back: decrypted to a normal MP3.
router.get('/:id/tracks/:number', requireDevice, (req, res) => {
  let track;
  try {
    track = readTrack(folderOf(req.params.id), trackNumber(req));
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
  if (!track) return res.status(404).json({ error: 'Track not found' });
  res.type('audio/mpeg').send(decrypt(track));
});

export default router;
