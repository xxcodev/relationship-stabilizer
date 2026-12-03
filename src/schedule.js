/**
 * @file Reads the unified schedule config for an account.
 *
 * The new source of truth is `account_settings.schedulePoints`. Databases written by 0.27 and
 * earlier have no such key, so their config (burst points, or the old daily-total/bands setup)
 * is converted on read. Nothing is written until the user saves the config.
 *
 * Every reader accepts an optional preloaded settings map (repos.listEffectiveAccountSettings)
 * so a screen can build the whole schedule from one query instead of one per key.
 */
const repos = require('./repos');
const burst = require('./burst');

function settingValue(acc, settings, name, fallback) {
  // A preloaded map is complete (account rows + global defaults), so a missing key means the
  // caller's fallback applies: never fall back to another round trip.
  if (settings) return Object.prototype.hasOwnProperty.call(settings, name) ? settings[name] : fallback;
  return repos.getAccountSetting(acc.id, name, fallback);
}

function legacyRawPoints(acc, settings) {
  return {
    burstPoints: settingValue(acc, settings, 'burstPoints', null),
    burstStart: settingValue(acc, settings, 'burstStart', null),
    burstCount: settingValue(acc, settings, 'burstCount', null),
    bands: repos.listBands(acc.id),
    dailyTotal: settingValue(acc, settings, 'dailyTotal', 0),
    mode: settingValue(acc, settings, 'scheduleMode', null),
  };
}

/** Raw point list: stored schedulePoints, or a conversion of the previous config. */
function pointsForAccount(acc, settings) {
  const stored = settingValue(acc, settings, 'schedulePoints', null);
  if (Array.isArray(stored) && stored.length) return burst.normalizePoints(stored);
  return burst.pointsFromLegacy(legacyRawPoints(acc, settings));
}

/** Normalized schedule for one account (points + shared interval settings). */
function fromAccount(acc, settings) {
  const weekendRaw = settingValue(acc, settings, 'weekendRandomEnabled', true);
  const randomModeRaw = settingValue(acc, settings, 'scheduleRandomMode', 'independent');
  return burst.normalizeConfig({
    points: pointsForAccount(acc, settings),
    minSec: settingValue(acc, settings, 'burstMinSec', burst.DEFAULTS.minSec),
    maxSec: settingValue(acc, settings, 'burstMaxSec', burst.DEFAULTS.maxSec),
    floor: settingValue(acc, settings, 'burstDurationFloor', burst.DEFAULTS.floor),
    fallbackSec: settingValue(acc, settings, 'burstFallbackSec', burst.DEFAULTS.fallbackSec),
    weekendRandom: !(weekendRaw === false || weekendRaw === 0 || weekendRaw === '0' || weekendRaw === 'false'),
    randomMode: randomModeRaw === 'shared' ? 'shared' : 'independent',
  });
}

module.exports = { legacyRawPoints, pointsForAccount, fromAccount };
