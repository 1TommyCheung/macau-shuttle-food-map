import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HTML_PATH = path.resolve(__dirname, '../../index.html');
const DEFAULT_BLUEPRINT_PATH = path.resolve(__dirname, '../../replicable-design-build-blueprint.md');

/**
 * Extracts APP_CONFIG from a single-file Explorer HTML app or loads a standalone JSON config.
 * Automatically hot-reloads whenever the source file's mtime changes.
 */
export function createConfigLoader(explicitPath) {
  const configPath = path.resolve(
    explicitPath || process.env.PROPERTY_CONFIG_PATH || DEFAULT_HTML_PATH
  );

  let cachedConfig = null;
  let cachedSig = '';

  function invalidate() {
    cachedConfig = null;
    cachedSig = '';
  }

  function load() {
    const stat = fs.statSync(configPath);
    const sig = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
    if (cachedConfig && sig === cachedSig) {
      return cachedConfig;
    }

    const raw = fs.readFileSync(configPath, 'utf8');
    let parsed;

    if (configPath.endsWith('.json')) {
      parsed = JSON.parse(raw);
    } else {
      const startMarker = '// BEGIN APP_CONFIG';
      const endMarker = '// END APP_CONFIG';
      const startIdx = raw.indexOf(startMarker);
      const endIdx = raw.indexOf(endMarker);

      if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
        throw new Error(
          `Could not locate APP_CONFIG markers (${startMarker} ... ${endMarker}) in ${configPath}`
        );
      }

      const block = raw.slice(startIdx, endIdx);
      const sandbox = {};
      vm.runInNewContext(`${block}\n;this.__EXPORTED_CONFIG__ = APP_CONFIG;`, sandbox, {
        timeout: 500,
        filename: path.basename(configPath),
      });
      parsed = sandbox.__EXPORTED_CONFIG__;
    }

    if (!parsed || !parsed.property || !Array.isArray(parsed.routes) || !Array.isArray(parsed.spots)) {
      throw new Error(`Invalid APP_CONFIG schema in ${configPath}`);
    }

    cachedConfig = parsed;
    cachedSig = sig;
    return cachedConfig;
  }

  function loadBlueprint() {
    const bpPath = path.resolve(path.dirname(configPath), 'replicable-design-build-blueprint.md');
    const target = fs.existsSync(bpPath) ? bpPath : DEFAULT_BLUEPRINT_PATH;
    if (!fs.existsSync(target)) {
      return null;
    }
    return fs.readFileSync(target, 'utf8');
  }

  return {
    configPath,
    load,
    invalidate,
    loadBlueprint,
  };
}
