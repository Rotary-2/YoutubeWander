// Adapted from Silkvain/youtube-reborn, src/core/ranker.ts (8ddc62f).
// Copyright (c) 2026 Silkvain. MIT, see Reborn.LICENSE.txt.
// YoutubeWander: plain JavaScript port for a classic MV3 service worker.
const FEED_SAMPLING_SHARPNESS = 1.5;
function unitRandom(seed, id) {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return ((h >>> 0) + 0.5) / 4294967296;
}

/**
 * Sort key for a weighted draw without replacement (Efraimidis–Spirakis): sorting by
 * log(u) / weight gives each item a chance to come first proportional to its weight.
 */
function drawKey(seed, id, weight) {
  return weight > 0 ? Math.log(unitRandom(seed, id)) / Math.pow(weight, FEED_SAMPLING_SHARPNESS) : -Infinity;
}

/**
 * A weighted draw over an ordered list: earlier items (and heavier ones) tend to come first, but
 * each seed gives a different order. Same seed, same order.
 */
function drawOrder(items, seed, idOf, weightOf) {
  return items
    .map((t, i) => ({ t, key: drawKey(seed, idOf(t), weightOf(t, i)) }))
    .sort((a, b) => b.key - a.key)
    .map(({ t }) => t);
}
if (typeof module !== 'undefined') module.exports = { drawOrder };
