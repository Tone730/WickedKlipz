'use strict';
// Install/download counter, privacy-first: this only READS the public
// GitHub Releases download counts for Tone730/WickedKlipz. The app sends
// nothing about the user or their PC — no telemetry, no phone-home, no
// account or token. Downloads ≈ installs: updates and re-downloads count
// too, and one person can download more than once, so this is a rough
// popularity number, never a count of people. See docs/INSTALL-TRACKING.md.
const RELEASES_API = 'https://api.github.com/repos/Tone730/WickedKlipz/releases?per_page=100';
const CACHE_MS = 10 * 60 * 1000;
const MIN_REFRESH_MS = 60 * 1000;

// Only the installer itself counts. latest.yml / .blockmap are updater
// plumbing fetched alongside it; counting them would inflate the number.
function isInstallerAsset(name) {
  return /setup.*\.exe$/i.test(String(name || '')) && !/\.blockmap$/i.test(String(name || ''));
}

function aggregateDownloads(releases) {
  const list = Array.isArray(releases) ? releases : [];
  const versions = [];
  let total = 0;
  for (const release of list) {
    if (!release || release.draft) continue;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    let downloads = 0, hasInstaller = false;
    for (const asset of assets) {
      if (!isInstallerAsset(asset && asset.name)) continue;
      hasInstaller = true;
      const n = Number(asset.download_count);
      if (Number.isFinite(n) && n > 0) downloads += Math.floor(n);
    }
    if (!hasInstaller) continue;
    total += downloads;
    versions.push({
      version: String(release.tag_name || release.name || 'unknown').replace(/^v/i, ''),
      downloads,
      prerelease: !!release.prerelease,
      publishedAt: release.published_at || null,
    });
  }
  const latest = versions.find(v => !v.prerelease) || versions[0] || null;
  return { total, latest, versions };
}

function friendlyDownloadError(error, status, rateRemaining) {
  if (status === 403 && String(rateRemaining) === '0') {
    return 'GitHub rate limit hit for now — download counts will load again later. Nothing is wrong with the app.';
  }
  if (status === 404) return 'No releases found yet, so there are no download counts to show.';
  if (status) return `GitHub answered with an error (HTTP ${status}) — download counts could not load. Try Refresh later.`;
  const text = String((error && error.message) || error || '');
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|fetch failed|network/i.test(text)) {
    return 'Could not reach GitHub — you may be offline. Download counts need a connection; everything else works without one.';
  }
  return 'Download counts could not load. Try Refresh later.';
}

// fetchImpl/now injectable for mocked tests. Cache respects GitHub's
// unauthenticated rate limit (60/hour/IP): repeat views inside the cache
// window make no request at all, and manual refresh is throttled.
function createDownloadCounter({ fetchImpl = null, now = () => Date.now() } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  let cache = null; // { at, data }
  let inflight = null;

  async function get({ force = false } = {}) {
    const t = now();
    if (cache && t - cache.at < CACHE_MS && (!force || t - cache.at < MIN_REFRESH_MS)) {
      return { ok: true, ...cache.data, fetchedAt: cache.at, cached: true };
    }
    if (!doFetch) return { ok: false, error: friendlyDownloadError(new Error('fetch unavailable')) };
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const res = await doFetch(RELEASES_API, {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'WickedClips' },
        });
        if (!res || !res.ok) {
          const remaining = res && res.headers && typeof res.headers.get === 'function'
            ? res.headers.get('x-ratelimit-remaining') : null;
          const error = friendlyDownloadError(null, res && res.status, remaining);
          // Stale counts beat an error screen when we have them.
          if (cache) return { ok: true, ...cache.data, fetchedAt: cache.at, cached: true, staleError: error };
          return { ok: false, error };
        }
        const data = aggregateDownloads(await res.json());
        cache = { at: now(), data };
        return { ok: true, ...data, fetchedAt: cache.at, cached: false };
      } catch (e) {
        const error = friendlyDownloadError(e);
        if (cache) return { ok: true, ...cache.data, fetchedAt: cache.at, cached: true, staleError: error };
        return { ok: false, error };
      } finally { inflight = null; }
    })();
    return inflight;
  }

  return { get };
}

module.exports = { createDownloadCounter, aggregateDownloads, isInstallerAsset, friendlyDownloadError, RELEASES_API, CACHE_MS, MIN_REFRESH_MS };
