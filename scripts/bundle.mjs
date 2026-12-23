/**
 * What the build adds to dist/ besides what tsc compiles, run after tsc:
 * dist/spec/openapi.json, spec/openapi.yaml as JSON, descriptions and all, for
 * `--help <key>` when the API cannot be asked. Built, never committed.
 *
 * Usage: node scripts/bundle.mjs (npm run build runs it)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('..', import.meta.url));

const text = readFileSync(join(root, 'spec', 'openapi.yaml'), 'utf8');
const spec = parse(text, { maxAliasCount: 0, schema: 'core' });
mkdirSync(join(root, 'dist', 'spec'), { recursive: true });
writeFileSync(join(root, 'dist', 'spec', 'openapi.json'), JSON.stringify(spec));
