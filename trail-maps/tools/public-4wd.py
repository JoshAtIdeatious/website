#!/usr/bin/env python3
"""Works out which 4WD tracks are public, for the solid lines (all other 4WD tracks are dotted).

Usage: public-4wd.py <trails.geojsonl from build-data.mjs> [public-4wd.json]
Needs shapely, pyproj, numpy and requests. Run it by hand now and then: tracks that
are new since the last run are simply unproven, so they come out dotted.

A track counts as public when most of it lies on a legal road, or it is on the checked
list (public-4wd-checked.json, which wins either way). Legal roads come from the Outdoor
Access Commission's Public Access Areas (CC BY 4.0). Conservation land is not enough: it
gives a right to walk, not to drive. Public does not mean open today, and a council can
still ban vehicles from a legal road.
"""
import json
import re
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

import numpy as np
import pyproj
import requests
import shapely
from shapely.geometry import shape

HERE = Path(__file__).parent
ROADS = 'https://services2.arcgis.com/b5ADKIcWivL5vNaV/ArcGIS/rest/services/Public_Access_Areas/FeatureServer/1/query'
SLACK = 10        # metres a drawn track may sit off its legal road
MOSTLY = 0.8      # share of a track that must be on legal road
TAGGED = 0.5      # the same, where OpenStreetMap also says vehicles are allowed
SHORT = 250       # metres: bridges and other scraps follow the tracks they join
# On a walking or cycling route, a legal road may well be shut to vehicles: needs checking by hand.
NOT_FOR_CARS = re.compile(r'walk|cycle|trail|mtb|te araroa|bridle', re.I)


def fetch(start):
    for _ in range(5):
        try:
            r = requests.post(ROADS, timeout=90, data={
                'where': f'OBJECTID>{start} AND OBJECTID<={start + 2000}', 'outFields': 'id',
                'outSR': 2193, 'geometryPrecision': 1, 'f': 'geojson'}).json()
            if 'features' in r:
                return [shape(f['geometry']) for f in r['features'] if f['geometry']]
        except (requests.RequestException, ValueError):
            pass
        time.sleep(3)
    sys.exit(f'Could not download legal roads after {start}')


def legal_roads():
    total = requests.get(ROADS, timeout=60, params={'where': '1=1', 'returnCountOnly': 'true', 'f': 'json'}).json()['count']
    top = requests.get(ROADS, timeout=60, params={'where': '1=1', 'f': 'json', 'outStatistics': json.dumps(
        [{'statisticType': 'max', 'onStatisticField': 'OBJECTID', 'outStatisticFieldName': 'm'}])}).json()['features'][0]['attributes']['m']
    with ThreadPoolExecutor(6) as pool:
        out = [g for part in pool.map(fetch, range(0, top, 2000)) for g in part]
    if len(out) < total * 0.99:
        sys.exit(f'Only {len(out)} of {total} legal roads arrived')
    return np.array(out, object)


def share_on(lines, roads):
    """How much of each line lies on legal road, 0 to 1."""
    i, j = shapely.STRtree(roads).query(lines, predicate='dwithin', distance=SLACK)
    near = np.unique(j)
    wide = np.empty(len(roads), object)
    wide[near] = shapely.buffer(shapely.make_valid(roads[near]), SLACK, quad_segs=3)
    touching = defaultdict(list)
    for a, b in zip(i, j):
        touching[a].append(b)
    out = np.zeros(len(lines))
    for a, bs in touching.items():
        out[a] = lines[a].intersection(shapely.union_all(wide[bs])).length / lines[a].length
    return out


def main(trails, out):
    metres = pyproj.Transformer.from_crs(4326, 2193, always_xy=True)
    tracks = []
    for line in open(trails, encoding='utf-8'):
        if '"_4wd"' in line:
            f = json.loads(line)
            g = shapely.transform(shape(f['geometry']), lambda c: np.column_stack(metres.transform(c[:, 0], c[:, 1])))
            if g.length:
                tracks.append((f['properties'], g))
    share = share_on(np.array([g for _, g in tracks], object), legal_roads())
    checked = json.loads((HERE / 'public-4wd-checked.json').read_text())
    yes, no = ({i for c in checked[k] for i in c['ids']} for k in ('public', 'unproven'))
    missing = (yes | no) - {p['_id'] for p, _ in tracks}
    if missing:
        print('On the checked list but no longer a 4WD track:', sorted(missing))

    public = {}
    for (p, _), s in zip(tracks, share):
        car_road = not p.get('_rtypes') and not NOT_FOR_CARS.search(p.get('name') or '')
        public[p['_id']] = p['_id'] in yes or (p['_id'] not in no and car_road and (s >= MOSTLY or (p['_4wd'] == 'yes' and s >= TAGGED)))

    # A scrap follows its neighbours: public if tracks at both ends are, unproven if neither is.
    ends = {}
    at = defaultdict(set)
    for p, g in tracks:
        c = shapely.get_coordinates(g)
        ends[p['_id']] = [tuple(np.round(c[0])), tuple(np.round(c[-1]))]
        for e in ends[p['_id']]:
            at[e].add(p['_id'])
    before = dict(public)
    for p, g in tracks:
        i = p['_id']
        if g.length > SHORT or i in yes or i in no:
            continue
        near = [at[e] - {i} for e in ends[i]]
        joins = [any(before[n] for n in s) for s in near]
        if not before[i] and all(joins) and not p.get('_rtypes'):
            public[i] = True
        elif before[i] and any(near) and not any(joins):
            public[i] = False

    ids = sorted((i for i, v in public.items() if v), key=lambda i: int(i[1:]))
    Path(out).write_text(json.dumps({'made': date.today().isoformat(), 'ids': ids}, separators=(',', ':')).replace(',"w', ',\n"w') + '\n')
    km = Counter()
    for p, g in tracks:
        km[public[p['_id']]] += g.length / 1000
    print(f'{len(ids)} of {len(tracks)} 4WD tracks are public ({km[True]:.0f} of {sum(km.values()):.0f} km)')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else HERE / 'public-4wd.json')
