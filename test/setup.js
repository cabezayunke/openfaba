import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// server.js reads, writes and deletes the saved login file. Point it at a fresh
// temporary folder for every test file, so tests never touch the developer's real
// ~/.faba-credentials.json and never see each other's file.
// (Setting HOME here does not work: os.homedir() reads the real process environment,
// not the copy Jest gives each test file.)
process.env.FABA_CREDENTIALS_FILE = join(mkdtempSync(join(tmpdir(), 'openfaba-test-')), '.faba-credentials.json');
process.env.FABA_CUSTOM_FILE = join(mkdtempSync(join(tmpdir(), 'openfaba-test-')), '.faba-custom.json');
