# Trailmapper

A map and catalog of runs around Boston. It is plain HTML, CSS and JavaScript with no build step, so the folder works anywhere files can be served.

## Add a run on the site

1. Click **Add a run**.
2. Click points along the route, or open a GPX file (Strava, onthegomap and most watches can export one).
3. Click **Match to trails**. This finds the real paths and works out the length and natureness.
4. Fill in the rest and click **Save**. The run is now in your browser only.
5. Follow the steps on screen to put it on GitHub, so that everyone sees it.

## Add a run straight on GitHub

Create a file in `runs/`, such as `runs/castle-loop.json`. Only `name` and `points` matter. The points are latitude and longitude, in order, and a few dozen are plenty.

```json
{
  "name": "Castle Loop",
  "area": "South Boston",
  "start": "Broadway station",
  "finish": "Broadway station",
  "pros": ["Ocean the whole way"],
  "cons": ["Windy"],
  "notes": "Go at sunrise.",
  "points": [[42.3426, -71.0569], [42.3380, -71.0120], [42.3426, -71.0569]]
}
```

The run shows up as a dotted, approximate line. To make it exact, open it on the site, click **Fix the route**, **Change the route**, then **Match to trails**.

To remove a run, delete its file and take its name out of `runs/index.json`.

## Check a route

Routes that nobody has checked are under **To check** in the list. Open one, compare it with what you remember, and click **Looks right** or **Fix the route**. When you're done, click **Put them on the site** at the bottom of the list. All the routes marked as right go up together, in the `confirmed` list in `runs/index.json`.

## What's in a run's file

| Field | Meaning |
| --- | --- |
| `name`, `area`, `start`, `finish`, `pros`, `cons`, `notes` | Shown on the run's card |
| `done` | `true` once you've run it |
| `alert` | A yellow heads-up, such as a closed path. Delete the line when it's over. |
| `check` | What to look at when checking the route |
| `first` | The first estimates from the slides |
| `points` | A rough route, not matched to trails yet |
| `line`, `kinds`, `miles`, `natureness`, `onTrail`, `inGreen` | The matched route and its numbers. The site writes these. |

## Where the numbers come from

- **Length** is measured along paths and streets in OpenStreetMap.
- **Natureness** is the average of two percentages: how much of the run is on trails, and how much is in parks, in woods or beside water.
- **Run time** uses the pace at the bottom of the list for 3 miles, and gets a little slower as runs get longer.
- **Travel time** comes from the MBTA's usual schedule: walking, half the usual wait for each line, and the ride. It doesn't know about delays, late nights or a particular departure, so check live directions before you go. The schedule in `data/transit.json` was collected in December 2026 and needs a refresh when service changes.

A home that someone picks on the map stays in their own browser. This repository is public, so don't put a home address in a run's file.

## Moving to its own website

Copy this folder to the new repository, then change `repo`, `branch` and `folder` at the top of `config.js`. To let search engines find it, delete the `robots` line in `index.html`.

## Credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the ODbL. This covers the routes in `runs/` and `data/trails.json`.
- Background map by [OpenFreeMap](https://openfreemap.org) and [OpenMapTiles](https://www.openmaptiles.org/), drawn with [MapLibre GL JS](https://maplibre.org) (license in `vendor/`).
- Trail matching uses the public [Overpass API](https://overpass-api.de).
- Schedules from the [MBTA](https://www.mbta.com/developers).
- [Overpass](https://github.com/RedHatOfficial/Overpass) typeface (license in `vendor/`).
