export function registerExplorerMcp(
  server: unknown,
  store: unknown,
  options?: {
    scope?: 'read' | 'plan' | 'admin';
    cache?: {
      get(key: string): Promise<unknown>;
      set(key: string, value: unknown, ttlSec?: number): Promise<void>;
    } | null;
    initialConfig?: unknown;
  }
): void;

export function buildSchemaGuide(cfg: unknown, storageInfo: unknown, scope: string): unknown;
