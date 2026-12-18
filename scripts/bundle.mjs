/**
 * What the build adds to dist/ besides what tsc compiles, run after tsc:
 *
 * - dist/vendor/yaml: the yaml package's browser build (plain ES modules, no
 *   dependency of its own), copied in so `--help <key>` can parse the
 *   openapi.yaml the API serves while the installed CLI still depends on
 *   nothing. yaml stays a devDependency.
 * - dist/spec/openapi.json: spec/openapi.yaml as JSON, descriptions and all,
 *   for `--help <key>` when the API cannot be asked. Built, never committed.
 *
 * Usage: node scripts/bundle.mjs (npm run build runs it)
 */
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const yamlRoot = dirname(require.resolve('yaml/package.json'));

const vendor = join(root, 'dist', 'vendor', 'yaml');
mkdirSync(vendor, { recursive: true });
cpSync(join(yamlRoot, 'browser', 'dist'), vendor, { recursive: true });
cpSync(join(yamlRoot, 'LICENSE'), join(vendor, 'LICENSE'));
// The browser build sits under a package.json saying "type": "module"; this
// copy sits under ours, which says the same, and says it here too so the
// directory reads the same wherever it is copied.
writeFileSync(join(vendor, 'package.json'), `${JSON.stringify({ type: 'module' })}\n`);

const text = readFileSync(join(root, 'spec', 'openapi.yaml'), 'utf8');
const spec = parse(text, { maxAliasCount: 0, schema: 'core' });
mkdirSync(join(root, 'dist', 'spec'), { recursive: true });
writeFileSync(join(root, 'dist', 'spec', 'openapi.json'), JSON.stringify(spec));
