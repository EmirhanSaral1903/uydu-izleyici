"""Test icin bagimsiz referans uretir (Skyfield).

Skyfield, SGP4 disindaki her seyi (UT1, presesyon/nutasyon, elipsoit, olay arama)
kendi koduyla hesaplar; bu yuzden uygulamanin koordinat zincirini gercekten sinar.

    .venv/Scripts/python scripts/reference.py
"""
import json
from datetime import timedelta
from pathlib import Path

from skyfield.api import EarthSatellite, load, wgs84

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / ".cache" / "celestrak"
WANTED = {"ISS (ZARYA)": "stations", "SENTINEL-2A": "resource", "STARLINK-1008": "starlink", "GOKTURK 2": "resource"}
STATIONS = [
    {"id": "ist", "name": "Istanbul", "lat": 41.0082, "lon": 28.9784, "alt": 40},
    {"id": "syd", "name": "Sidney", "lat": -33.8688, "lon": 151.2093, "alt": 20},
    {"id": "tro", "name": "Tromso", "lat": 69.6492, "lon": 18.9553, "alt": 10},
]

ts = load.timescale(builtin=True)
out = {"stations": STATIONS, "satellites": []}
for name, group in WANTED.items():
    omms = json.loads((CACHE / f"{group}.json").read_text())
    omm = next(o for o in omms if o["OBJECT_NAME"] == name)
    sat = EarthSatellite.from_omm(ts, omm)
    start = sat.epoch.utc_datetime().replace(minute=0, second=0, microsecond=0)
    t0, t1 = ts.from_datetime(start), ts.from_datetime(start + timedelta(hours=48))
    entry = {"omm": omm, "start": start.timestamp() * 1000, "hours": 48, "stations": {}}
    for s in STATIONS:
        site = wgs84.latlon(s["lat"], s["lon"], elevation_m=s["alt"])
        looks = []
        for m in range(0, 48 * 60, 97):
            t = ts.from_datetime(start + timedelta(minutes=m))
            alt, az, dist, _, _, rate = (sat - site).at(t).frame_latlon_and_rates(site)
            looks.append([m, az.degrees, alt.degrees, dist.km, rate.km_per_s])
        times, events = sat.find_events(site, t0, t1, altitude_degrees=0.0)
        ev = [[t.utc_datetime().timestamp() * 1000, int(e)] for t, e in zip(times, events)]
        entry["stations"][s["id"]] = {"looks": looks, "events": ev}
    out["satellites"].append(entry)

path = ROOT / "tests" / "reference.json"
path.write_text(json.dumps(out))
print("yazildi", path, sum(len(v["events"]) for e in out["satellites"] for v in e["stations"].values()), "olay")
