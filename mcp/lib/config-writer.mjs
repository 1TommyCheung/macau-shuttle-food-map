import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HTML_TEMPLATE = path.resolve(__dirname, '../../index.html');

const START_MARKER = '// BEGIN APP_CONFIG';
const END_MARKER = '// END APP_CONFIG';

/**
 * Validates minimum required structure of APP_CONFIG before persisting.
 */
export function validateConfigStructure(cfg) {
  if (!cfg || typeof cfg !== 'object') {
    throw new Error('APP_CONFIG must be an object.');
  }
  if (!cfg.property || !cfg.property.title || !cfg.property.hubName) {
    throw new Error('APP_CONFIG.property must include title and hubName.');
  }
  if (!cfg.locale || !cfg.locale.timeZone) {
    throw new Error('APP_CONFIG.locale must include timeZone.');
  }
  if (!Array.isArray(cfg.routes) || cfg.routes.length === 0) {
    throw new Error('APP_CONFIG.routes must be a non-empty array.');
  }
  if (!Array.isArray(cfg.spots)) {
    throw new Error('APP_CONFIG.spots must be an array.');
  }
  if (cfg.plans !== undefined && !Array.isArray(cfg.plans)) {
    throw new Error('APP_CONFIG.plans must be an array when provided.');
  }
  if (cfg.videos !== undefined && !Array.isArray(cfg.videos)) {
    throw new Error('APP_CONFIG.videos must be an array when provided.');
  }
}

/**
 * Injects serialized APP_CONFIG between the BEGIN/END APP_CONFIG markers of an HTML template
 * and validates the entire resulting <script> block with Node's vm.Script before returning.
 */
export function renderHtmlWithConfig(templateHtml, newConfig) {
  validateConfigStructure(newConfig);

  const startIdx = templateHtml.indexOf(START_MARKER);
  const endIdx = templateHtml.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
    throw new Error(
      `Could not locate APP_CONFIG markers (${START_MARKER} ... ${END_MARKER}) in HTML template.`
    );
  }

  const startLineStart = templateHtml.lastIndexOf('\n', startIdx) + 1;
  const endLineNewline = templateHtml.indexOf('\n', endIdx);
  const endLineEnd = endLineNewline === -1 ? templateHtml.length : endLineNewline;

  // Escape any accidental </script sequence inside strings so HTML parsing never breaks
  const safeJson = JSON.stringify(newConfig, null, 2).replace(/<\/script/gi, '<\\/script');
  const indentedJson = safeJson
    .split('\n')
    .map((line, i) => (i === 0 ? line : `    ${line}`))
    .join('\n');

  const replacement = [
    `    // BEGIN APP_CONFIG — ONLY EDIT THIS OBJECT WHEN REPLICATING FOR A NEW PROPERTY`,
    `    // =========================================================================`,
    `    const APP_CONFIG = ${indentedJson};`,
    `    // =========================================================================`,
    `    // END APP_CONFIG — GENERIC PROPERTY TRANSIT & LIFESTYLE ENGINE BELOW`,
  ].join('\n');

  const updatedHtml =
    templateHtml.slice(0, startLineStart) + replacement + templateHtml.slice(endLineEnd);

  // Verify every inline <script> block parses cleanly with zero JS syntax errors
  const scriptRegex = /<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let verifiedScripts = 0;
  while ((match = scriptRegex.exec(updatedHtml)) !== null) {
    new vm.Script(match[1], { filename: `inline-script-${verifiedScripts}.js` });
    verifiedScripts++;
  }
  if (verifiedScripts === 0) {
    throw new Error('Rendered HTML contains no inline <script> blocks.');
  }

  // Verify APP_CONFIG block can be extracted identically by config-loader logic
  const newStart = updatedHtml.indexOf(START_MARKER);
  const newEnd = updatedHtml.indexOf(END_MARKER);
  const sandbox = {};
  vm.runInNewContext(
    `${updatedHtml.slice(newStart, newEnd)}\n;this.__CHECK__ = APP_CONFIG;`,
    sandbox,
    { timeout: 500 }
  );
  validateConfigStructure(sandbox.__CHECK__);

  return updatedHtml;
}

/**
 * Atomically writes text to disk using temp file + rename to avoid partial/corrupted files.
 */
function atomicWriteFile(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${Date.now()}`
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Persists newConfig to either a single-file HTML app or a standalone JSON config file.
 * Runs full structural and JS syntax verification before atomically replacing the target file.
 */
export function saveConfig(configPath, newConfig) {
  validateConfigStructure(newConfig);

  if (configPath.endsWith('.json')) {
    const jsonText = JSON.stringify(newConfig, null, 2) + '\n';
    JSON.parse(jsonText); // sanity check
    atomicWriteFile(configPath, jsonText);
    return {
      savedPath: configPath,
      format: 'json',
      bytes: Buffer.byteLength(jsonText, 'utf8'),
      spotCount: newConfig.spots.length,
      routeCount: newConfig.routes.length,
      videoCount: (newConfig.videos || []).length,
      planCount: (newConfig.plans || []).length,
    };
  }

  const currentHtml = fs.readFileSync(configPath, 'utf8');
  const updatedHtml = renderHtmlWithConfig(currentHtml, newConfig);
  atomicWriteFile(configPath, updatedHtml);

  return {
    savedPath: configPath,
    format: 'html',
    bytes: Buffer.byteLength(updatedHtml, 'utf8'),
    spotCount: newConfig.spots.length,
    routeCount: newConfig.routes.length,
    videoCount: (newConfig.videos || []).length,
    planCount: (newConfig.plans || []).length,
  };
}

/**
 * Exports a standalone, self-contained HTML snapshot (or JSON backup) of the current map.
 * Defaults to <configDir>/snapshots/<filename>.html and blocks directory traversal outside baseDir.
 */
export function exportMapSnapshot(configPath, { filename, format = 'html' } = {}, currentConfig) {
  validateConfigStructure(currentConfig);

  const baseDir = path.dirname(configPath);
  const snapshotsDir = path.join(baseDir, 'snapshots');
  const ext = format === 'json' ? '.json' : '.html';

  const safeSlug = String(
    filename ||
      `${(currentConfig.property.hubName || 'property-map')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}-${new Date().toISOString().slice(0, 10)}`
  )
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/^\.+/, '');

  const finalName = safeSlug.endsWith(ext) ? safeSlug : `${safeSlug}${ext}`;
  const outPath = path.resolve(snapshotsDir, finalName);

  // Prevent traversal outside snapshotsDir
  if (!outPath.startsWith(snapshotsDir + path.sep)) {
    throw new Error('Invalid snapshot filename.');
  }

  if (format === 'json') {
    const content = JSON.stringify(currentConfig, null, 2) + '\n';
    atomicWriteFile(outPath, content);
    return {
      savedPath: outPath,
      format: 'json',
      bytes: Buffer.byteLength(content, 'utf8'),
      spotCount: currentConfig.spots.length,
      planCount: (currentConfig.plans || []).length,
    };
  }

  const templatePath = !configPath.endsWith('.json')
    ? configPath
    : fs.existsSync(DEFAULT_HTML_TEMPLATE)
      ? DEFAULT_HTML_TEMPLATE
      : null;

  if (!templatePath) {
    throw new Error('No HTML template available to export an HTML snapshot.');
  }

  const templateHtml = fs.readFileSync(templatePath, 'utf8');
  const renderedHtml = renderHtmlWithConfig(templateHtml, currentConfig);
  atomicWriteFile(outPath, renderedHtml);

  return {
    savedPath: outPath,
    format: 'html',
    bytes: Buffer.byteLength(renderedHtml, 'utf8'),
    spotCount: currentConfig.spots.length,
    planCount: (currentConfig.plans || []).length,
  };
}
