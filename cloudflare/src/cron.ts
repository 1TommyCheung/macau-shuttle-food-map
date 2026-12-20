import { verifyImageUrl, verifyYoutubeVideo } from '../../mcp/lib/research.mjs';
import { createDurableObjectConfigStore, createKvResearchCache } from './do-store';
import type { Env } from './types';

/**
 * Scheduled weekly audit verifying spot cover images & YouTube embeddability.
 * Stores a JSON health report in R2 under health/<slug>-latest.json.
 */
export async function runScheduledHealthAudit(env: Env): Promise<void> {
  const slug = env.DEFAULT_PROPERTY_SLUG || 'one-oasis';
  const store = createDurableObjectConfigStore(env, slug, 'https://cron.internal');
  const cache = createKvResearchCache(env.RESEARCH_CACHE);
  const cfg = await store.getConfig();

  const brokenImages: Array<{ spotId: string; url: string; status: number | null; error?: string }> = [];
  const brokenVideos: Array<{ spotId: string; videoId: string; reason?: string | null }> = [];

  for (const spot of cfg.spots) {
    if (spot.image) {
      const img = await verifyImageUrl(spot.image, cache);
      if (!img.ok) {
        brokenImages.push({
          spotId: spot.id,
          url: spot.image,
          status: img.status ?? null,
          error: img.error,
        });
      }
    }
    if (spot.videoId) {
      const vid = await verifyYoutubeVideo(spot.videoId, cache);
      if (!vid.embeddable) {
        brokenVideos.push({
          spotId: spot.id,
          videoId: spot.videoId,
          reason: vid.reason,
        });
      }
    }
  }

  const report = {
    slug,
    checkedAt: new Date().toISOString(),
    totalSpots: cfg.spots.length,
    brokenImages,
    brokenVideos,
  };

  if (env.SNAPSHOTS_R2) {
    await env.SNAPSHOTS_R2.put(`health/${slug}-latest.json`, JSON.stringify(report, null, 2), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
  }
}
