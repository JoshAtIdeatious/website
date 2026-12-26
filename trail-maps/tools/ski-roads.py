"""Finds the access roads to ski fields that OpenStreetMap tags as service roads, like driveways.

    python3 ski-roads.py nz.osm.pbf ski-roads.geojsonl

Drawing every service road would bring in all of New Zealand's driveways and car parks, so this
follows the shortest way from each ski field's lifts to the nearest ordinary road, and keeps the
service roads on it. Spurs, car park lanes and tracks are left out.
"""
import collections, heapq, json, math, sys
import osmium

ROADS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street'}
LIFTS = {'chair_lift', 't-bar', 'j-bar', 'drag_lift', 'platter', 'rope_tow', 'magic_carpet', 'mixed_lift'}
KEEP = ('name', 'ref', 'highway', 'surface', 'access')
FIELD_KM = 0.6     # lifts this close together share a road
WALK_KM = 0.8      # furthest a lift can be from the road that serves it
LEAST_KM = 1       # shorter ones are driveways, not mountain roads


def km(a, b):
    return math.hypot((a[0] - b[0]) * math.cos(math.radians(a[1])), a[1] - b[1]) * 111.195


def closed(t):
    """Closed to the public, unless it's named as a ski road (club fields' roads can be tagged private)."""
    return t.get('access') in ('private', 'no') and 'ski' not in t.get('name', '').lower()


src, out = sys.argv[1:3]
lifts, public, graph, ways, cells = [], set(), collections.defaultdict(list), {}, collections.defaultdict(list)
places = {}
for w in osmium.FileProcessor(src, osmium.osm.NODE | osmium.osm.WAY).with_locations().with_filter(osmium.filter.KeyFilter('highway', 'aerialway')):
    if not w.is_way():
        continue
    t = dict(w.tags)
    nodes = [(n.ref, (n.location.lon, n.location.lat)) for n in w.nodes if n.location.valid()]
    if t.get('aerialway') in LIFTS:
        lifts += [p for _, p in nodes]
    elif t.get('highway', '').removesuffix('_link') in ROADS:
        public.update(n for n, _ in nodes)
    elif t.get('highway') in ('service', 'track') and not closed(t):
        ways[w.id] = t
        # Tracks can carry the way on, but a service road is preferred.
        dear = 1 if t['highway'] == 'service' else 3
        for (a, p), (b, q) in zip(nodes, nodes[1:]):
            places[a], places[b] = p, q
            graph[a].append((b, km(p, q) * dear, w.id))
            graph[b].append((a, km(p, q) * dear, w.id))
for n, p in places.items():
    cells[int(p[0] * 50), int(p[1] * 50)].append(n)

fields = []
for p in lifts:
    near = [f for f in fields if any(km(p, q) < FIELD_KM for q in f[::5])]
    if near:
        near[0].append(p)
        for f in near[1:]:
            near[0].extend(f)
            fields.remove(f)
    else:
        fields.append([p])

found, drawn = [], set()
for field in fields:
    best = {}
    for p in field:
        x, y = int(p[0] * 50), int(p[1] * 50)
        for n in (n for i in (-1, 0, 1) for j in (-1, 0, 1) for n in cells.get((x + i, y + j), ())):
            d = km(p, places[n])
            if d < WALK_KM and d * 3 < best.get(n, (9e9,))[0]:
                best[n] = (d * 3, None, None)
    queue, done = [(c[0], n) for n, c in best.items()], set()
    heapq.heapify(queue)
    end = None
    while queue:
        cost, n = heapq.heappop(queue)
        if n in done:
            continue
        done.add(n)
        if n in public:
            end = n
            break
        for m, d, way in graph[n]:
            if m not in done and cost + d < best.get(m, (9e9,))[0]:
                best[m] = (cost + d, n, way)
                heapq.heappush(queue, (cost + d, m))
    # Walk back up the hill, one piece per OpenStreetMap way.
    pieces = []
    while end is not None and best[end][1] is not None:
        _, before, way = best[end]
        if not pieces or pieces[-1][0] != way:
            pieces.append((way, [end]))
        pieces[-1][1].append(before)
        end = before
    pieces = [(w, ns) for w, ns in pieces if ways[w]['highway'] == 'service']
    length = sum(km(places[a], places[b]) for _, ns in pieces for a, b in zip(ns, ns[1:]))
    if length < LEAST_KM:
        continue
    names = sorted({ways[w].get('name', '') for w, _ in pieces} - {''})
    print(f"{length:5.1f} km  {places[pieces[-1][1][-1]][0]:.3f},{places[pieces[-1][1][-1]][1]:.3f}  {', '.join(names) or '(no name)'}")
    for w, ns in pieces:
        if not {(a, b) for a, b in zip(ns, ns[1:])} <= drawn:       # two groups of lifts can share a road
            drawn.update(zip(ns, ns[1:]))
            found.append({'type': 'Feature', 'geometry': {'type': 'LineString', 'coordinates': [places[n] for n in ns]},
                          'properties': {**{k: ways[w][k] for k in KEEP if k in ways[w]}, '_id': f'w{w}'}})
if not found:
    sys.exit('No ski field roads found: has the data changed?')
with open(out, 'w') as f:
    f.writelines(json.dumps(x, ensure_ascii=False) + '\n' for x in found)
print(f'{len(found)} pieces')
