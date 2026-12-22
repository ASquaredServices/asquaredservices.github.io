// =====================================================================
//  Trailmapper settings. Change these if the site moves.
// =====================================================================

export const CONFIG = {
  // Where the files live on GitHub, for the "Put it on the site" buttons.
  repo: "ASquaredServices/asquaredservices.github.io",
  branch: "main",
  folder: "trailmapper", // "" if Trailmapper gets its own repository

  // Where trips start until someone picks their own home on the map.
  // A home that someone picks stays in their browser.
  home: { name: "Kendall/MIT", lat: 42.36249, lon: -71.08618 },

  // Easy pace for a 3 mile run, in minutes per mile. Longer runs get slower.
  pace: 9.5,

  // Free, no key needed: https://openfreemap.org
  tiles: "https://tiles.openfreemap.org/planet",
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
};
