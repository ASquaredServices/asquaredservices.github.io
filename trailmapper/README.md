# Trailmapper

A map and catalog of runs around Boston. It is plain HTML, CSS and JavaScript with no build step, so the folder works anywhere files can be served.

On the map, runs are green and everything else stays neutral. Pick a run to see it in four colors:

| Color | Name | Meaning |
| --- | --- | --- |
| Green | Natural | A trail or path |
| Yellow | Quiet | A small street, a bridge over water, or a trail with a highway not far off |
| Orange | Busy | A main road, or a trail right next to a highway |
| Red | Harsh | Only the worst: a bare, wide road through pavement or industry, or a main road under a highway |

The start is a green dot and the finish is a red one. A loop has one dot, half green and half red. Numbers mark each mile, and a red sign marks a closed path.

The buttons in the bottom right corner switch between dark and light, show other trails, show transit lines, and zoom. Click a transit line to see its stations. Click a neighborhood or town's name to see only the runs near it, and click it again, or an empty part of the map, to see them all.

## Add or change a run on the site

1. Click **Add run**. To change a run, open it and click **Edit** or **Fix it**.
2. Click along the route on the map, or open a GPX file (Strava, onthegomap and most watches can export one). The route takes the fastest way along paths and streets between the points you click.
   A new loop is tagged "Good by car", because you end up where you parked. Click the tag to take it off, or to put it on an out-and-back.
3. To adjust it, drag the line anywhere. Each drag adds one point, and only the part next to it changes. Right-click a point to delete it (double-tap on a phone), and the line goes back to how it was. Ctrl+Z or ⌘Z undoes the last change.
4. A point that's a little off moves onto the nearest path. If it's more than 60 meters from any path or street, such as in the middle of the river, the lines to it turn red and the run can't be saved until the point is moved or removed.
5. Fill in the rest and click **Save**. If you opened an existing run and want to keep it too, give yours a new name and click **Save as new run**. The change is now in your browser only. The natureness score and the final colors take up to a minute, and you don't have to wait for them.
6. If the route goes back the way it came, the map shows a U-turn sign, and draws the passes side by side. If that wasn't meant, open the run, click **Edit** and then **Take out**.
7. Click **Publish** at the bottom of the list, and follow the steps there to show it to everyone.

**Done** on a run's card marks it as run. **Delete** takes a run off the list. Both are changes like any other, so publish them too. Until then, a deleted run can be brought back under **Publish**.

If a route ends within 150 meters of where it starts, it becomes a loop.

## Publish changes

Everything you change on the site is published in one go, by replacing one file: `runs/index.json`.

1. Click **Publish** at the bottom of the list, then **Copy**.
2. Click **Open GitHub**, and sign in if it asks.
3. Click in the big text box. Select everything in it (Ctrl+A, or ⌘A on a Mac), then paste (Ctrl+V or ⌘V).
4. Click the green **Commit changes** button at the top right, then **Commit changes** again in the box that opens.
5. Wait two minutes and reload the site.

You need edit access to this repository. If GitHub offers to fork it instead, ask the owner to add you as a collaborator (Settings, then Collaborators).

## Check a route

Routes that nobody has checked are under **To check** in the list. Open one, compare it with what you remember, and click **Yes** or **Fix it**. Then publish.

## Add a run straight on GitHub

Create a file in `runs/`, such as `runs/castle-loop.json`. Only `name` and `points` matter. The points are latitude and longitude, in order, and a few dozen are plenty.

```json
{
  "name": "Castle Loop",
  "area": "South Boston",
  "start": "Broadway station",
  "finish": "Broadway station",
  "pros": ["Waterfront"],
  "cons": ["Crowded"],
  "notes": "Best at sunrise.",
  "points": [[42.3426, -71.0569], [42.3380, -71.0120], [42.3426, -71.0569]]
}
```

The run shows up as a dotted, rough line. To make it exact, open it on the site, click **Fix it**, then **Save**.

To remove a run, use **Delete** on the site and publish. To do it by hand, delete its file from `runs/`, if it has one. Then take it out of `runs/index.json`: its name from `runs` and `confirmed`, and everything about it from `edits`.

## Closed paths

`data/closures.json` lists closed paths. Every run that uses one gets a warning, with the miles it's on, and so does a new run while it's being drawn. Nothing has to be added to the run itself.

| Field | Meaning |
| --- | --- |
| `name` | What's closed, written to go before "is closed" |
| `back` | About when it reopens, such as "spring 2027" |
| `until` | The last day of the warning, such as `2027-06-21`. After that it's gone by itself. |
| `line` | The closed part, as an encoded polyline with 5 decimals |
| `near` | How close to the line a run has to be to count, in meters |
| `source` | A page about it |

If a path opens early, delete its entry. If it stays closed longer, change `back` and `until`.

## Where runs are kept

- `runs/*.json` has one file for each run.
- `runs/index.json` has these lists. `runs` is the names of those files. `confirmed` is the routes someone has checked. `edits` is every run added or changed on the site. If a run is in `edits`, that copy is used and its own file is ignored. `removed` is the runs deleted on the site whose files are still in `runs/`.

| Field | Meaning |
| --- | --- |
| `name`, `area`, `start`, `finish` | Shown on the run's card |
| `notes` | The description |
| `pros`, `cons` | Tags. The words to pick from, and their pictures, are in `js/tags.js`. Every run should have at least one of each. |
| `done` | `true` once you've run it |
| `alert` | A yellow heads-up about something other than a closed path. Delete the line when it's over. |
| `check` | What to look at when checking the route |
| `points` | A rough route, not matched to trails yet |
| `line`, `kinds`, `levels`, `miles`, `natureness`, `onTrail`, `inGreen`, `trees`, `highway`, `paved`, `lights`, `rules` | The matched route and its numbers. The site writes these. |

## Where the numbers come from

**Length** is measured along paths and streets in OpenStreetMap.

**Trails** are paths, bike paths and park roads without cars. A sidewalk isn't one, even when it has a trail's name. A paved footpath right beside a street, within 14 meters of its middle (8 in a park), counts as its sidewalk too.

**Colors** come from what's around each few meters of the route, in two steps:

1. A stretch starts from the kind of street it's on. Trees, parks and water beside it make it better. Highways above ground, parking lots, warehouses, shopping plazas and industry make it worse. A bridge over water counts as better than its road. Small streets stay yellow unless a highway is right there.
2. Then each stretch gets the closest color, without changing more often than it has to. A street keeps one color until something really changes, like a highway overhead, and nothing shorter than 100 meters gets its own color. A street that's between two colors gets just one of them.

**Natureness** is the average of the colors, by distance:

| Color | Points |
| --- | --- |
| Green | 88 to 100 |
| Yellow | 60 to 75 |
| Orange | 30 to 42 |
| Red | 0 |

Trees, parks and water decide where a stretch lands in its range. So 100 feet of red hardly matters on a long green trail, but a run that's mostly orange scores low.

OpenStreetMap doesn't have every tree, so tree cover is on the low side. The rules and numbers are at the top of `js/nature.js` and in `feel` just below. While someone draws a route, the colors are a first guess. They follow the same rules, but the map tiles don't show trees, parks or parking lots.

When the rules change, raise `RULES` in `js/nature.js`. Runs that only exist in someone's browser are then scored again the next time they open the site. Published runs aren't: open **Edit** on each and click **Save**, then publish.

**Elevation** is from Terrain Tiles, in steps of about 14 meters, so small ups and downs are smoothed out and bridges can look like dips.

**Run time** has two parts:

- Pace. The pace at the bottom of the list is for 3 miles, and longer runs are slower. At 9:30 for 3 miles, 6 miles is 9:54 and 13 miles is 10:22.
- Delays. Each traffic light adds 24 seconds, each mile on streets 24 seconds, and each mile of a run tagged "Crowded" 18 seconds.

**Travel time** comes from the MBTA's usual schedule: walking, waiting and riding. The trip shown isn't always the quickest. One that comes often is worth a few extra minutes, because missing it doesn't matter, and so is a cheaper one. It doesn't know about delays or late nights, so check live directions before you go. The schedule in `data/transit.json` was collected in December 2026 and needs a refresh when service changes. The weights are at the top of `js/transit.js`.

**Loops** start and finish at the spot that's easiest to get to from home, so the start moves when home does. **Flip** runs a loop the other way around.

**Neighborhoods** are circles around each name on the map, not real borders.

**Transit lines** on the map are in `data/metro.json`, collected from the MBTA in December 2026.

A home that someone picks on the map stays in their own browser. This repository is public, so don't put a home address in a run's file.

## Moving to its own website

Copy this folder to the new repository, then change `repo`, `branch` and `folder` at the top of `config.js`. To let search engines find it, delete the `robots` line in `index.html`.

## Credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the ODbL. This covers the routes in `runs/` and `data/trails.json`.
- Background map by [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://www.openmaptiles.org/), drawn with [MapLibre GL JS](https://maplibre.org) (license in `vendor/`).
- Trail matching uses the public [Overpass API](https://overpass-api.de).
- Elevation from [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), which are made from public data by the USGS and others.
- Schedules from the [MBTA](https://www.mbta.com/developers).
- [Overpass](https://github.com/RedHatOfficial/Overpass) typeface (license in `vendor/`).
