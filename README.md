# CHRONOSPHERE — An Atlas of Time

An interactive 3D historical globe. Scrub a timeline from **3000 BCE → 2010 CE** and watch the world's borders bloom and dissolve — empires rising and falling, colored by their ruling power so conquest spreads before your eyes. Click any territory for a dossier; click an ancient people for who they were and what set them apart.

![theme: neon / earth / parchment](assets/earth-blue-marble.jpg)

## Features

- **Living borders** across 20 landmark years, rendered on a Three.js globe with an **ink-bleed crossfade** between eras (colors dissolve into one another rather than snapping).
- **Three switchable themes** — *Earth* (real blue-marble terrain), *Neon* (dark glowing data-globe), and *Parchment* (aged map), each re-skinning the whole UI.
- **Fill-opacity slider** to reveal the real Earth beneath the political colors.
- **Click a country →** live area (computed from the borders on screen, so it changes by year), founding date, capital, government, population, military record, and "did you know" facts — for **~190 modern countries + ~50 historical empires**.
- **Click an ancient people →** a "who they were / what set them apart / what they valued" overview, with **121 curated peoples** and a smart geo-fallback that describes any other group from its location, era, and way of life.
- **Wars & conquests layer** — pulsing battle rings, conquest arcs, and per-era "wars & turning points," plus deep-dives for 24 great civilizations (values, beliefs, *architecture and why it looks that way*, legacy).
- **Oldest Nations mode** highlighting the oldest continuous states on Earth.

## Run it

No build step. Just serve the folder over HTTP (browsers block the data files over `file://`):

```bash
node server.js        # then open http://localhost:8131
# or: python3 -m http.server 8131
```

## How it's built

- Vanilla ES modules + [globe.gl](https://github.com/vasturiano/globe.gl) / [three.js](https://threejs.org) (loaded from CDN).
- `data/years/*.geojson` — simplified historical borders (see Credits).
- `data/history.json`, `data/countries.json`, `data/peoples.json` — the era, country, and peoples content, AI-researched and fact-checked.
- `scripts/build-data.sh` rebuilds the border snapshots from source (downloads + simplifies with mapshaper).

## Credits & data

- **Historical borders:** the [Historical Basemaps](https://github.com/aourednik/historical-basemaps) project by Andrei Ourednik et al. (CC-BY-SA 4.0).
- **Earth textures:** NASA Blue Marble / topography, via the three-globe example assets.
- **Globe rendering:** globe.gl and three-globe by Vasco Asturiano.
- Historical/era/country/peoples write-ups were generated with AI assistance and fact-checked.

Built with [Claude Code](https://claude.com/claude-code).
