// Custom figures: your own MP3s on the box, played by an NFC tag you write yourself.
// The box only knows a figure by its 4-digit ID; the names are saved in a JSON file
// on the box itself, next to MKI01/ (not inside it, where the box looks for tracks).
// That way the names travel with the tracks and stay in step with the folders.
import { readFile, rename, writeFile } from 'fs/promises';
import { dirname, join } from 'path';
import { deviceMountPoint } from './disk.js';

export const namesFile = () => join(dirname(deviceMountPoint()), 'openfaba-custom.json');

// Official figures use IDs up to about 1100, plus 9999, so custom ones use 5000-9998.
export const FIRST_CUSTOM_ID = 5000;
export const LAST_CUSTOM_ID = 9998;

export const isCustomId = (id) => /^\d{4}$/.test(id) && Number(id) >= FIRST_CUSTOM_ID && Number(id) <= LAST_CUSTOM_ID;

// The text to write on the NFC tag, as an NDEF text record.
export const nfcText = (id) => `02190530${id}00`;

async function load() {
  const file = namesFile();
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  try {
    return JSON.parse(text).figures ?? {};
  } catch (e) {
    // Never overwrite a file we can't read: the names in it would be lost.
    throw new Error(`Can't read ${file}: ${e.message}`);
  }
}

// Written to a temporary file, then renamed over the old one: unplugging the box
// mid-write can't leave half a file.
async function save(figures) {
  const file = namesFile();
  await writeFile(`${file}.tmp`, `${JSON.stringify({ figures }, null, 2)}\n`);
  await rename(`${file}.tmp`, file);
}

// Changes run one at a time, so two requests can't read the same file and both
// save their own version (two figures created at once would get the same ID).
let lastChange = Promise.resolve();
function oneAtATime(change) {
  const run = lastChange.then(change);
  lastChange = run.catch(() => {});
  return run;
}

export const listFigures = async () =>
  Object.entries(await load())
    .map(([id, figure]) => ({ id, ...figure }))
    .sort((a, b) => a.id.localeCompare(b.id));

export const getFigure = async (id) => (isCustomId(id) ? ((await load())[id] ?? null) : null);

// Saves a new figure under the first free ID. `isTaken(id)` says whether the box
// already has a folder for that ID: those are never reused.
export const addFigure = (name, isTaken) =>
  oneAtATime(async () => {
    const figures = await load();
    for (let n = FIRST_CUSTOM_ID; n <= LAST_CUSTOM_ID; n++) {
      const id = String(n);
      if (figures[id] || isTaken(id)) continue;
      figures[id] = { name };
      await save(figures);
      return { id, name };
    }
    throw new Error('No free figure ID left');
  });

// Saves a figure from a backup under its old ID, so its NFC tag still plays it.
// False when that ID is already used here or `isTaken(id)` (a folder on the box).
export const restoreFigure = (id, name, tracks, isTaken) =>
  oneAtATime(async () => {
    const figures = await load();
    if (figures[id] || isTaken(id)) return false;
    figures[id] = tracks.some(Boolean) ? { name, tracks } : { name };
    await save(figures);
    return true;
  });

// Each track's title (the name of the MP3 it came from), so the tracks can be told
// apart when putting them in order. Figures made before titles were kept have none.
export const setTrackTitle = (id, number, title) =>
  oneAtATime(async () => {
    const figures = await load();
    const tracks = figures[id].tracks ?? [];
    while (tracks.length < number - 1) tracks.push(null);
    tracks[number - 1] = title;
    figures[id].tracks = tracks;
    await save(figures);
  });

// `order` lists the old track numbers in their new order: [3, 1, 2] moves track 3 first.
export const setTrackOrder = (id, order) =>
  oneAtATime(async () => {
    const figures = await load();
    const tracks = figures[id].tracks ?? [];
    figures[id].tracks = order.map((n) => tracks[n - 1] ?? null);
    await save(figures);
  });

export const clearTrackTitles = (id) =>
  oneAtATime(async () => {
    const figures = await load();
    delete figures[id].tracks;
    await save(figures);
  });

export const renameFigure = (id, name) =>
  oneAtATime(async () => {
    const figures = await load();
    figures[id].name = name;
    await save(figures);
  });

export const removeFigure = (id) =>
  oneAtATime(async () => {
    const figures = await load();
    delete figures[id];
    await save(figures);
  });
