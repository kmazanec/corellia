import { loadDotEnv } from '../src/env.js';

// A developer's .env (e.g. DATABASE_URL) flows into the suite so the pg
// integration tests enable themselves; real environment variables still win.
loadDotEnv();

// Git may reach a repo on this machine and nothing else, so a test whose stand-in
// for GitHub is not in place fails rather than calling the real one.
process.env['GIT_ALLOW_PROTOCOL'] = 'file:http';
