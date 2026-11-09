import { cp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const source = dirname(require.resolve('@docviewkit/viewer/package.json'));
const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../../../apps/web/static/vendor/docviewkit');

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true });

console.log(`[kuva] synced @docviewkit/viewer assets to ${target}`);
