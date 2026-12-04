// Custom figures: your own MP3s on the box, played by an NFC tag you write yourself.
// The box only knows a figure by its 4-digit ID; the names live in a JSON file on
// this computer (~/.faba-custom.json).
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

// Overridable so tests never touch the real file (see test/setup.js).
const CUSTOM_FILE = process.env.FABA_CUSTOM_FILE || join(homedir(), '.faba-custom.json');

// Official figures use IDs up to about 1100, plus 9999, so custom ones use 5000-9998.
export const FIRST_CUSTOM_ID = 5000;
export const LAST_CUSTOM_ID = 9998;

export const isCustomId = (id) => /^\d{4}$/.test(id) && Number(id) >= FIRST_CUSTOM_ID && Number(id) <= LAST_CUSTOM_ID;

// The text to write on the NFC tag, as an NDEF text record.
export const nfcText = (id) => `02190530${id}00`;

function load() {
  if (!existsSync(CUSTOM_FILE)) return {};
  try {
    return JSON.parse(readFileSync(CUSTOM_FILE, 'utf8')).figures ?? {};
  } catch (e) {
    // Never overwrite a file we can't read: the names in it would be lost.
    throw new Error(`Can't read ${CUSTOM_FILE}: ${e.message}`);
  }
}
const save = (figures) => writeFileSync(CUSTOM_FILE, `${JSON.stringify({ figures }, null, 2)}\n`);

export const listFigures = () =>
  Object.entries(load())
    .map(([id, figure]) => ({ id, ...figure }))
    .sort((a, b) => a.id.localeCompare(b.id));

export const getFigure = (id) => (isCustomId(id) ? (load()[id] ?? null) : null);

// Saves a new figure under the first free ID. `isTaken(id)` says whether the box
// already has a folder for that ID: those are never reused.
export function addFigure(name, isTaken) {
  const figures = load();
  for (let n = FIRST_CUSTOM_ID; n <= LAST_CUSTOM_ID; n++) {
    const id = String(n);
    if (figures[id] || isTaken(id)) continue;
    figures[id] = { name };
    save(figures);
    return { id, name };
  }
  throw new Error('No free figure ID left');
}

export function renameFigure(id, name) {
  const figures = load();
  figures[id].name = name;
  save(figures);
}

export function removeFigure(id) {
  const figures = load();
  delete figures[id];
  save(figures);
}
