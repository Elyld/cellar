# Cellar

A self-hosted tracker for things that take time: ferments, cures, cheese, koji, garum, starters.
Most trackers tell you how many days it's been. Cellar tells you **how much fermentation has actually
happened**, because days don't ferment anything — temperature does.

```
  ┌─ CELLAR ─────────────── ferment · cure · age ─┐
  │  5 active   1 ready now   Q10 2.5 @ 68°F      │
  └───────────────────────────────────────────────┘
```

## The one idea

Microbial activity roughly follows a Q10 rule: for every +10 °C (18 °F) the rate multiplies by about
2.5. So a kraut at 74 °F is not on the same clock as a kraut at 62 °F — it's running ~1.4× faster.

Cellar walks every day of a batch's life, takes the most recent logged temperature for that day
(falling back to the batch's expected temp), converts it into a rate multiplier, and accumulates
**kinetic days**. Target days are defined at 68 °F, so:

- `progress = kinetic_days / target_days`
- `ETA = today + (target_days − kinetic_days) / current_rate`

That's why a cheese aging at 54 °F shows a 15 % bar after nine calendar days, and a hot sauce at 74 °F
finishes early. The card always shows both numbers — real days elapsed and kinetic days — so the
model never hides the clock.

## What's in it

| Feature | Detail |
| --- | --- |
| Batches | 14 style presets (kraut, kimchi, hot sauce, pickles, kvass, kombucha, yogurt, cheese, cure, garum, starter, koji, vinegar, other) with target days, pH ceiling and salt % per style |
| Readings | date, temp, pH, 0–5 activity, free-text note — per batch |
| Readiness engine | Q10 temperature model, kinetic days, ETA, ahead/behind the 68 °F schedule |
| Timeline | 60 days back / 45 forward, one bar per active batch, clipped at the window edge |
| Safety checks | pH against the style ceiling, salt % against the style target, both flagged in red when off |
| Salt calculator | dry-salt % vs equilibrium-brine %, with cure #2 for meat |
| Jar labels | printable SVG-free HTML labels: name, style, start, salt, est. ready, progress bar |
| Stats | per-style counts, success tally, average days to finish |
| Data | JSON export / import, sample data that is flagged and clearable |

## Run it

```bash
docker compose up -d --build
# → http://localhost:4010
```

Data lives in `./data/cellar.db` (SQLite, one file). Back that up and you've backed up everything.

Under Dockge, the stack lives at `C:\Users\joshm\dockge\stacks\cellar\compose.yaml` and points its
build context at this repo with an absolute path — relative bind paths break when Dockge runs compose
from inside its own container.

## Optional: pull ambient temperature from Home Assistant

Uncomment in the compose file:

```yaml
- HA_URL=http://homeassistant:8123
- HA_TOKEN=<long-lived access token>
- HA_TEMP_ENTITY=sensor.kitchen_temperature
```

Without it the app is fully manual and needs no network at all.

## Env

| Var | Default | Meaning |
| --- | --- | --- |
| `CELLAR_DB` | `/data/cellar.db` | SQLite path |
| `PORT` | `4010` | listen port |
| `TZ` | `America/Chicago` | dates |

## API

`GET /api/batches` · `GET /api/batch/{id}` · `POST /api/batches` · `PATCH /api/batch/{id}` ·
`DELETE /api/batch/{id}` · `POST /api/batch/{id}/readings` · `DELETE /api/reading/{id}` ·
`GET /api/stats` · `GET /api/styles` · `GET /api/export` · `POST /api/import` ·
`POST /api/demo/seed` · `POST /api/demo/clear` · `GET /api/health` · docs at `/api/docs`

## Notes

- No authentication. Bind it to your LAN / tailnet only; don't port-forward it.
- The Q10 constant (2.5) and reference temp (20 °C) are the two knobs that tune the whole model.
  They live at the top of `app/main.py`.
- pH values are advisory ranges from common practice, not lab-grade thresholds. Your nose and a
  calibration buffer still outrank this app.
