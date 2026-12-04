// /api/custom: custom figures, made from your own MP3 files.
import express from 'express';
import {
  addFigure,
  getFigure,
  isCustomId,
  listFigures,
  nfcText,
  removeFigure,
  renameFigure,
  restoreFigure,
  clearTrackTitles,
  setTrackOrder,
  setTrackTitle,
} from '../helpers/custom.js';
import {
  characterFolderExists,
  countTracks,
  isDeviceConnected,
  isTrackNumber,
  prepareCharacterFolder,
  readTrack,
  removeCharacterFolder,
  replaceTracks,
  writeTrack,
} from '../helpers/disk.js';
import { decrypt, stripTags, toFabaTrack } from '../helpers/mki.js';
import { fileNameOf, unzip, zip } from '../helpers/zip.js';

const router = express.Router();

const MAX_NAME_LENGTH = 60;
const folderOf = (id) => `K${id}`;

const cleanName = (name) => (typeof name === 'string' ? name.trim() : '');
const isValidName = (name) => name.length > 0 && name.length <= MAX_NAME_LENGTH;
const NAME_ERROR = { error: `Name must be 1-${MAX_NAME_LENGTH} characters` };

const BACKUP_NAMES_FILE = 'openfaba-custom.json';

// The figure's tracks, decrypted back to MP3 without the box's title tag (K5000CP01), in order.
async function readMp3s(id) {
  const tracks = [];
  const count = await countTracks(folderOf(id));
  for (let n = 1; n <= count; n++) {
    const track = await readTrack(folderOf(id), n);
    if (track) tracks.push(stripTags(decrypt(track)));
  }
  return tracks;
}

const MAX_TITLE_LENGTH = 200;
const cleanTitle = (title) => (typeof title === 'string' ? title.trim().slice(0, MAX_TITLE_LENGTH) : '') || null;

// `tracks` holds each track's title, or null for tracks uploaded without one.
const toResponse = async ({ id, name, tracks = [] }) => {
  const trackCount = await countTracks(folderOf(id));
  return {
    id,
    name,
    folder: folderOf(id),
    nfcText: nfcText(id),
    trackCount,
    tracks: Array.from({ length: trackCount }, (_, i) => tracks[i] ?? null),
  };
};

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

// Every custom figure in one zip: the names file and each figure's MP3s
// (K5000/01.mp3…). Restore puts them back under the same IDs, so their NFC tags still work.
router.get(
  '/backup',
  requireDevice,
  handle(async (_req, res) => {
    const figures = await listFigures();
    const files = [
      {
        name: BACKUP_NAMES_FILE,
        data: Buffer.from(`${JSON.stringify({ figures: Object.fromEntries(figures.map(({ id, ...figure }) => [id, figure])) }, null, 2)}\n`),
      },
    ];
    for (const { id } of figures) {
      for (const [i, mp3] of (await readMp3s(id)).entries()) {
        files.push({ name: `${folderOf(id)}/${String(i + 1).padStart(2, '0')}.mp3`, data: mp3 });
      }
    }
    res.attachment('openfaba-custom-figures.zip').type('application/zip').send(zip(files));
  }),
);

// Puts the figures of a backup back on the box. A figure whose ID is already used
// here is skipped, never overwritten.
// ponytail: the whole zip is held in memory; stream it if backups outgrow the limit.
router.post(
  '/restore',
  requireDevice,
  express.raw({ type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], limit: '1gb' }),
  handle(async (req, res) => {
    if (!Buffer.isBuffer(req.body)) return res.status(415).json({ error: 'Send the backup zip file' });
    let files;
    let figures;
    try {
      files = unzip(req.body);
      const names = files.find((f) => f.name === BACKUP_NAMES_FILE);
      if (!names) throw new Error(`No ${BACKUP_NAMES_FILE} in it: not an OpenFaba backup`);
      figures = JSON.parse(names.data.toString('utf8')).figures ?? {};
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }

    const restored = [];
    const skipped = [];
    for (const [id, figure] of Object.entries(figures)) {
      const name = cleanName(figure?.name);
      // The ID is checked first: it goes into the pattern below.
      if (!isCustomId(id) || !isValidName(name)) {
        skipped.push({ id, name, reason: 'Not a valid custom figure' });
        continue;
      }
      const pattern = new RegExp(`^${folderOf(id)}/(\\d+)\\.mp3$`, 'i');
      const tracks = files
        .map((f) => ({ ...f, number: Number(f.name.match(pattern)?.[1]) }))
        .filter((f) => f.number)
        .sort((a, b) => a.number - b.number);
      if (tracks.length > 99) {
        skipped.push({ id, name, reason: 'More than 99 tracks' });
        continue;
      }
      let fabaTracks;
      try {
        fabaTracks = tracks.map((track, i) => toFabaTrack(track.data, id, i + 1));
      } catch (e) {
        skipped.push({ id, name, reason: e.message });
        continue;
      }
      const titles = tracks.map((_, i) => cleanTitle(figure.tracks?.[i]));
      if (!(await restoreFigure(id, name, titles, (taken) => characterFolderExists(folderOf(taken))))) {
        skipped.push({ id, name, reason: 'This ID is already used on the box' });
        continue;
      }
      prepareCharacterFolder(folderOf(id));
      for (const [i, track] of fabaTracks.entries()) await writeTrack(folderOf(id), i + 1, track);
      restored.push({ id, name, trackCount: tracks.length });
    }
    res.json({ restored, skipped });
  }),
);

// One figure's tracks as MP3s in a zip.
router.get(
  '/:id/download',
  handle(async (req, res) => {
    const name = fileNameOf(req.figure.name);
    const files = (await readMp3s(req.params.id)).map((data, i) => ({
      name: `${name} - ${String(i + 1).padStart(2, '0')}.mp3`,
      data,
    }));
    res.attachment(`${name}.zip`).type('application/zip').send(zip(files));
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
    res.json(await toResponse({ ...req.figure, id: req.params.id, name }));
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
router.delete(
  '/:id/tracks',
  requireDevice,
  handle(async (req, res) => {
    const { removed } = prepareCharacterFolder(folderOf(req.params.id));
    await clearTrackTitles(req.params.id);
    res.json({ success: true, removed });
  }),
);

// Puts the tracks in a new order. Body: { order: [3, 1, 2] }, the old track numbers
// in their new order. Each moved track is rewritten, since its title tag must match
// its new number (K5000CP01) for the box to play it.
router.put(
  '/:id/order',
  requireDevice,
  handle(async (req, res) => {
    const folder = folderOf(req.params.id);
    const count = await countTracks(folder);
    const order = req.body?.order;
    const isPermutation =
      Array.isArray(order) && order.length === count && [...order].sort((a, b) => a - b).every((n, i) => n === i + 1);
    if (!isPermutation) return res.status(400).json({ error: `Order must list tracks 1-${count}, each once` });

    const moved = [];
    for (const [i, oldNumber] of order.entries()) {
      if (oldNumber === i + 1) continue;
      const track = decrypt(await readTrack(folder, oldNumber));
      moved.push({ number: i + 1, data: toFabaTrack(track, req.params.id, i + 1) });
    }
    await replaceTracks(folder, moved);
    await setTrackOrder(req.params.id, order);
    res.json(await toResponse({ id: req.params.id, ...(await getFigure(req.params.id)) }));
  }),
);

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
    await setTrackTitle(req.params.id, req.trackNumber, cleanTitle(req.query.title));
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
