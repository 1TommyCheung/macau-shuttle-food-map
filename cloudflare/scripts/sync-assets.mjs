import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cfRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(cfRoot, '..');

const srcHtmlPath = path.join(repoRoot, 'index.html');
const srcBlueprintPath = path.join(repoRoot, 'replicable-design-build-blueprint.md');

const publicDir = path.join(cfRoot, 'public');
const generatedDir = path.join(cfRoot, 'src/generated');

fs.mkdirSync(publicDir, { recursive: true });
fs.mkdirSync(generatedDir, { recursive: true });

const html = fs.readFileSync(srcHtmlPath, 'utf8');
fs.writeFileSync(path.join(publicDir, 'index.html'), html, 'utf8');

const startMarker = '// BEGIN APP_CONFIG';
const endMarker = '// END APP_CONFIG';
const startIdx = html.indexOf(startMarker);
const endIdx = html.indexOf(endMarker);
if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
  throw new Error('Could not find APP_CONFIG markers in root index.html');
}

const sandbox = {};
vm.runInNewContext(`${html.slice(startIdx, endIdx)}\n;this.__CFG__ = APP_CONFIG;`, sandbox, {
  timeout: 1000,
});
const seedConfig = sandbox.__CFG__;
if (!seedConfig || !seedConfig.property || !Array.isArray(seedConfig.routes)) {
  throw new Error('Extracted APP_CONFIG failed schema check');
}

fs.writeFileSync(
  path.join(generatedDir, 'seed-config.json'),
  JSON.stringify(seedConfig, null, 2) + '\n',
  'utf8'
);

const blueprintMd = fs.existsSync(srcBlueprintPath)
  ? fs.readFileSync(srcBlueprintPath, 'utf8')
  : '# Blueprint';
fs.writeFileSync(
  path.join(generatedDir, 'blueprint.ts'),
  `export const BLUEPRINT_MD = ${JSON.stringify(blueprintMd)};\n`,
  'utf8'
);

console.log(
  `[sync-assets] Synced public/index.html + seed-config.json (${seedConfig.spots.length} spots, ${seedConfig.routes.length} routes, ${(seedConfig.plans || []).length} plans)`
);
