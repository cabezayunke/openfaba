import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

// server.js reads and writes ~/.faba-credentials.json. Give every test file its own
// empty HOME so tests never touch, or get logged in by, the developer's real credentials.
process.env.HOME = mkdtempSync(join(tmpdir(), 'openfaba-test-home-'));
