"""Race courses traced from each race's PaddleGuru course page (/races/<slug>/course).

The pages give a written description and a course map image (Catalina Classic is not on
PaddleGuru, and Malibu links a Google Earth project only, so those two keep their earlier
drawings). Waypoints below were traced by eye from those maps: approximate, status
"draft — confirm" until the owner checks them.

    python -m src.paddle.sources.pg_courses        # write the .geojson files and link distances

Owner's decision 2026-11-28: PaddleGuru pages may be read for personal use, slowly and cached.
"""
from __future__ import annotations

import json
import sys

from .. import course as CO

PG = "https://paddleguru.com/races/"
DRAWN = "Tunatracker, traced from the PaddleGuru course map; waypoints approximate"


def W(lat, lon, name, role="via", leg=None, water="ocean", **kw):
    w = {"lat": lat, "lon": lon, "name": name, "role": role}
    if role != "finish":
        w.update(leg=leg or "on the course", water=water)
    w.update(kw)
    return w


COURSES: dict[str, dict] = {}


def add(cid, name, slug, ws, **props):
    COURSES[cid] = {"name": name, "slug": slug, "ws": ws, "props": props}


# ── Hanohano, Mission Bay ──────────────────────────────────────────────────────────────
HANO_SHORT = [
    W(32.7650, -117.2476, "Start, Bonita Cove", "start", "out of Bonita Cove", "bay"),
    W(32.7645, -117.2436, "Bonita Cove mouth", "mark", "to Sea World", "bay"),
    W(32.7673, -117.2393, "Toward Sea World", "via", "to Sea World", "bay"),
    W(32.7698, -117.2331, "Buoy, Sea World channel", "mark", "round Vacation Isle", "bay"),
    W(32.7728, -117.2307, "Vacation Isle, south-east", "via", "round Vacation Isle", "bay"),
    W(32.7780, -117.2308, "Vacation Isle, east", "via", "round Vacation Isle", "bay"),
    W(32.7805, -117.2362, "Vacation Isle, north", "via", "round Vacation Isle", "bay"),
    W(32.7788, -117.2424, "Vacation Isle, north-west", "via", "round Vacation Isle", "bay"),
    W(32.7748, -117.2437, "Vacation Isle, west", "via", "back to Bonita Cove", "bay"),
    W(32.7707, -117.2430, "Vacation Isle, south-west", "via", "back to Bonita Cove", "bay"),
    W(32.7657, -117.2436, "Bonita Cove mouth", "via", "into Bonita Cove", "bay"),
    W(32.7650, -117.2476, "Finish, Bonita Cove", "finish"),
]

HANO_SHORT_MI = 4.5      # published; the trace measures ~3.5
add("hanohano-short", "Hanohano short course (~4.5 mi)", "HanohanoOceanChallenge2026", HANO_SHORT,
    summary="Bonita Cove, Sea World buoy, round Vacation Isle anticlockwise, back to Bonita Cove.",
    lengthMi=HANO_SHORT_MI)

# Owner 2026-11-30: the long course is the short-course loop, lapped. PaddleGuru gives no lap
# count; long ~9 mi / short 4.5 mi = 2 laps.
HANO_LAPS = 2


def _hano_long() -> list[dict]:
    """Start, then the loop (cove mouth → Sea World buoy → round Vacation Isle) N times, then finish."""
    loop = HANO_SHORT[1:-2]               # cove mouth … Vacation Isle south-west
    ws = [HANO_SHORT[0]]
    for i in range(HANO_LAPS):
        lap = [dict(w) for w in loop]
        if i:
            lap[0].update(name=f"Bonita Cove mouth, lap {i + 1}")
        if i < HANO_LAPS - 1:
            lap[-1].update(leg=f"to lap {i + 2}")
        ws += lap
    return ws + HANO_SHORT[-2:]


add("hanohano-long", f"Hanohano long course, {HANO_LAPS} laps (~9 mi)", "HanohanoOceanChallenge2026", _hano_long(),
    lengthMi=HANO_LAPS * HANO_SHORT_MI,
    summary=f"Short-course loop × {HANO_LAPS}: Bonita Cove, Sea World buoy, round Vacation Isle anticlockwise.")

# ── Newport Aquatic Center ─────────────────────────────────────────────────────────────
# NAC to the harbor mouth, checked against satellite imagery: (lat, lon, name, water)
NAC_PTS = [
    (33.6247, -117.8931, "NAC", "bay"),
    (33.6200, -117.8992, "Lower Castaways", "bay"),
    (33.6166, -117.9039, "PCH bridge", "bay"),
    (33.6098, -117.9020, "West of Harbor Island", "bay"),
    (33.6092, -117.8932, "North of Balboa Island", "bay"),
    (33.6078, -117.8853, "Balboa Island, east", "bay"),
    (33.6042, -117.8846, "Off Collins Island", "channel"),
    (33.6016, -117.8822, "Off Bayside", "channel"),
    (33.5888, -117.8787, "Harbor entrance", "channel"),
]
OUT_LEGS = ["down the channel", "under PCH", "past Harbor Island", "along Balboa Island", "along Balboa Island",
            "to the harbor mouth", "to the harbor mouth", "out the harbor mouth"]
IN_LEGS = ["up the harbor", "up the harbor", "up the harbor", "past Balboa Island", "past Balboa Island",
           "past Harbor Island", "under PCH", "up the channel"]


def nac_out(last_leg: str, last_water: str = "ocean") -> list[dict]:
    """NAC → harbor entrance; the entrance vertex starts `last_leg`."""
    out = []
    for i, (lat, lon, name, water) in enumerate(NAC_PTS):
        if i == 0:
            out.append(W(lat, lon, "Start, NAC", "start", OUT_LEGS[0], water))
        elif i == len(NAC_PTS) - 1:
            out.append(W(lat, lon, name, "via", last_leg, last_water))
        else:
            out.append(W(lat, lon, name, "via", OUT_LEGS[i], NAC_PTS[i][3]))
    return out


def nac_back() -> list[dict]:
    """Harbor entrance → NAC finish (the entrance vertex itself is not included)."""
    pts = NAC_PTS[::-1]
    out = [W(lat, lon, "Harbor entrance", "via", IN_LEGS[0], "channel") for lat, lon, _, _ in pts[:1]]
    for i, (lat, lon, name, water) in enumerate(pts[1:-1], start=1):
        out.append(W(lat, lon, name, "via", IN_LEGS[i], water))
    out.append(W(pts[-1][0], pts[-1][1], "Finish, NAC", "finish"))
    return out


add("hal-rosoff-long", "Hal Rosoff long course (~11 mi)", "NACHalRosoffClassic2026",
    nac_out("out to sea", "channel") + [
        W(33.5874, -117.8785, "Outside the jetties", "via", "to the turn buoy"),
        W(33.5937, -117.8978, "Turn buoy, off Balboa Pier", "mark", "back to the jetties"),
    ] + nac_back(),
    summary="NAC, down the bay, out the harbor mouth, turn buoy off Balboa Pier, back to NAC.")

add("hal-rosoff-short", "Hal Rosoff short course (~4 mi)", "NACHalRosoffClassic2026", [
    W(33.6247, -117.8932, "Start, NAC", "start", "up the back bay", "bay"),
    W(33.6292, -117.8894, "Upper Newport Bay", "via", "up the back bay", "bay"),
    W(33.6343, -117.8901, "Upper Newport Bay", "via", "up the back bay", "bay"),
    W(33.6395, -117.8896, "Upper Newport Bay", "via", "up the back bay", "bay"),
    W(33.6472, -117.8884, "Square turn buoy", "mark", "down the back bay", "bay"),
    W(33.6395, -117.8896, "Upper Newport Bay", "via", "down the back bay", "bay"),
    W(33.6343, -117.8901, "Upper Newport Bay", "via", "down the back bay", "bay"),
    W(33.6292, -117.8894, "Upper Newport Bay", "via", "to the finish", "bay"),
    W(33.6258, -117.8921, "Finish, NAC", "finish"),
], summary="NAC, up Upper Newport Bay to the square buoy, back to NAC.")

add("el-morro", "El Morro Classic", "NACElMorroClassic2026",
    nac_out("down the coast", "channel") + [
        W(33.5860, -117.8720, "Off Corona del Mar", "via", "down the coast"),
        W(33.5570, -117.8270, "Turn, off El Morro", "mark", "up the coast"),
        W(33.5860, -117.8725, "Off Corona del Mar", "via", "to the harbor mouth"),
    ] + nac_back(),
    summary="NAC, out the harbor mouth, down the coast to El Morro, back to NAC.")

# ── Dana Point ─────────────────────────────────────────────────────────────────────────
DP_IN = [   # inside Dana Point Harbor, entrance to Baby Beach (checked against satellite imagery)
    W(33.4562, -117.6912, "Harbor entrance", "via", "into the harbor", "channel"),
    W(33.4567, -117.6951, "Inside the breakwater", "via", "through the harbor", "bay"),
    W(33.4577, -117.6993, "Inside the breakwater", "via", "through the harbor", "bay"),
    W(33.4587, -117.7032, "Inside the breakwater", "via", "to Baby Beach", "bay"),
    W(33.4599, -117.7053, "West basin", "via", "to Baby Beach", "bay"),
    W(33.4618, -117.7060, "Finish, Baby Beach", "finish"),
]

add("tom-davis-short", "Tom Davis short course (~5 mi)", "TomDavisOceanChallenge2026", [
    W(33.4534, -117.6929, "Start, outside the harbor", "start", "along the breakwater"),
    W(33.4555, -117.7227, "Red buoy, Capo Rocks", "mark", "back along the breakwater"),
    W(33.4538, -117.6904, "Breakwater, east end", "via", "into the harbor", "channel"),
] + DP_IN, summary="Outside the harbor, red buoy off Capo Rocks, back into the harbor to Baby Beach.")

add("tom-davis-long", "Tom Davis long course (~10 mi)", "TomDavisOceanChallenge2026", [
    W(33.4562, -117.6912, "Start, harbor mouth", "start", "out of the harbor", "channel"),
    W(33.4538, -117.6904, "Breakwater, east end", "via", "past the headland"),
    W(33.4555, -117.7200, "Red buoy, Capo Rocks", "mark", "up the coast"),
    W(33.4790, -117.7330, "Off Salt Creek", "mark", "out to sea"),
    W(33.4700, -117.7500, "One mile out", "mark", "back to the headland"),
    W(33.4555, -117.7200, "Red buoy, Capo Rocks", "via", "to the harbor"),
    W(33.4538, -117.6904, "Breakwater, east end", "via", "into the harbor", "channel"),
] + DP_IN, summary="Harbor mouth, Capo Rocks, Salt Creek, a mile out, back to Baby Beach.")

# ── Long Beach ─────────────────────────────────────────────────────────────────────────
add("adler-paddler", "Adler Paddler loop", "AdlerPaddler2026", [
    W(33.7526, -118.13, "Start, Bayshore", "start", "up Bayshore", "bay"),
    W(33.7548, -118.1309, "Bayshore", "via", "up Bayshore", "bay"),
    W(33.7573, -118.1306, "Bayshore, north", "via", "up Bayshore", "bay"),
    W(33.7593, -118.1292, "Naples, north-west", "via", "up Bayshore", "bay"),
    W(33.7601, -118.1259, "Naples, north", "via", "along Naples", "bay"),
    W(33.7601, -118.1228, "Naples, north", "via", "along Naples", "bay"),
    W(33.759, -118.1213, "Second Street bridge", "via", "along Naples", "bay"),
    W(33.7573, -118.1182, "Under the bridge", "via", "along Naples", "bay"),
    W(33.7563, -118.1163, "Alamitos Bay, east", "via", "down the east channel", "bay"),
    W(33.7545, -118.1153, "Alamitos Bay, east", "via", "down the east channel", "bay"),
    W(33.7517, -118.1155, "Naples, south-east", "via", "along Naples", "bay"),
    W(33.7512, -118.1194, "Naples, south", "via", "along Naples", "bay"),
    W(33.7512, -118.1248, "Naples, south", "via", "along Naples", "bay"),
    W(33.7521, -118.1294, "Bayshore", "via", "along Naples", "bay"),
    W(33.7526, -118.13, "Finish, Bayshore", "finish"),
], summary="One loop round Naples Island from Bayshore.")

# ── Avila Beach ────────────────────────────────────────────────────────────────────────
LAP = [
    W(35.1775, -120.7445, "Start, Olde Port Beach", "start", "past Harford Pier"),
    W(35.1690, -120.7545, "Harford Pier", "via", "to Smith Rock"),
    W(35.1613, -120.7551, "Smith Rock", "mark", "across the bay"),
    W(35.1720, -120.7175, "Fossil Point", "mark", "back across the bay"),
    W(35.1739, -120.7344, "Avila Beach Pier", "via", "to Cal Poly Pier"),
    W(35.1760, -120.7405, "Cal Poly Pier", "mark", "along the beach"),
]
add("lifeguard-lap-short", "Lifeguard Lap, one lap (~4 mi)", "TheLifeguardLap2026",
    LAP + [W(35.1775, -120.7445, "Finish, Olde Port Beach", "finish")],
    summary="Harford Pier, Smith Rock, Fossil Point, Avila and Cal Poly piers.")
add("lifeguard-lap-long", "Lifeguard Lap, two laps (~8 mi)", "TheLifeguardLap2026",
    LAP + [dict(LAP[0], role="via", name="Olde Port Beach, lap 2")] + LAP[1:]
    + [W(35.1780, -120.7425, "Finish, Dog Beach", "finish")],
    summary="Two laps: Harford Pier, Smith Rock, Fossil Point, Avila and Cal Poly piers.")

# ── Crystal Cove ───────────────────────────────────────────────────────────────────────
add("ocean-rodeo", "Ocean Rodeo paddle leg", "SouthCoastOceanRodeo", [
    W(33.55809, -117.81968, "Start, Crystal Cove", "start", "out to the first buoy"),
    W(33.55236, -117.82221, "Buoy", "mark", "up the coast"),
    W(33.56373, -117.83530, "Buoy", "mark", "back to the beach"),
    W(33.55992, -117.82182, "Finish, El Moro beach", "finish"),
], summary="Paddle loop off Crystal Cove (legs 1 and 3).",
    map="https://www.google.com/maps/d/viewer?mid=1CkzarikWQGczwTg6sB1zGnEDnM2yCZM")

add("paddle-laguna", "Paddle Laguna Beach (~12.5 mi)", "PaddleLagunaBeach20264thAnnual", [
    W(33.5595, -117.8225, "Start, El Moro beach", "start", "down the coast"),
    W(33.5425, -117.7870, "Bird Rock, Main Beach", "mark", "down the coast"),
    W(33.5080, -117.7550, "Off Aliso Beach", "via", "to Three Arch Bay"),
    W(33.4840, -117.7360, "Three Arch Bay (run across)", "mark", "round the headland"),
    W(33.4580, -117.7150, "Off Dana Point", "via", "past the harbor"),
    W(33.4545, -117.6950, "Off the harbor breakwater", "via", "to Doheny"),
    W(33.4612, -117.6822, "Finish, Doheny / Capo Beach", "finish"),
], summary="El Moro, inside Bird Rock, Three Arch Bay run-through, Doheny.")

# ── Cardiff ────────────────────────────────────────────────────────────────────────────
add("seaside-slide", "Seaside Slide (~8 mi)", "19thAnnualSeasideSlide", [
    W(33.0005, -117.2825, "Start, outside Seaside Reef", "start", "up the coast"),
    W(33.0330, -117.2981, "Off Swami's", "via", "up the coast"),
    W(33.0481, -117.3008, "Stick buoys, Moonlight Beach", "mark", "out to sea"),
    W(33.0481, -117.3095, "Salmon buoy, ½ mi out", "mark", "down the coast"),
    W(33.0330, -117.3020, "Off Swami's", "via", "down the coast"),
    W(33.0151, -117.2950, "Off Cardiff Reef", "via", "to Seaside"),
    W(33.0005, -117.2830, "Finish, outside Seaside Reef", "finish"),
], summary="Seaside Reef, north to Moonlight Beach, out to the salmon buoy, back to Seaside.")

# ── Torrance ───────────────────────────────────────────────────────────────────────────
R10_OUT = [
    W(33.8035, -118.3954, "Start, Torrance Beach", "start", "to Flat Rock"),
    W(33.7973, -118.4088, "Off Flat Rock", "mark", "along Palos Verdes"),
    W(33.7716, -118.4382, "Turn, off Rocky Point", "mark", "back along Palos Verdes"),
    W(33.7973, -118.4088, "Off Flat Rock", "via", "to Torrance Beach"),
    W(33.8035, -118.3954, "Finish, Torrance Beach", "finish"),
]
add("r10-long", "R10 long course", "TheR10PaddleboardRace2026", R10_OUT,
    summary="Torrance Beach, along Palos Verdes to Rocky Point and back.")
add("r10-short", "R10 short course (~2 mi)", "TheR10PaddleboardRace2026", [
    W(33.8060, -118.3955, "Start, Torrance Beach", "start", "up the beach"),
    W(33.8225, -118.3930, "Turn, Avenue C", "mark", "down the beach"),
    W(33.8058, -118.3945, "Finish, Torrance Beach", "finish"),
], summary="Torrance Beach to Avenue C and back.")

# ── Lake Tahoe ─────────────────────────────────────────────────────────────────────────
add("tahoe-downwind", "Tahoe Downwind (~9 mi)", "TAHOEDOWNWINDChampionshipsTahoeWatermanPaddleRacing2025", [
    W(39.1000, -120.1540, "Start, Tahoe Pines", "start", "up the lake", "lake"),
    W(39.1840, -120.0960, "Dollar Point", "via", "to Carnelian Bay", "lake"),
    W(39.2255, -120.0800, "Finish, Carnelian Bay", "finish"),
], summary="Tahoe Pines to Carnelian Bay, past Dollar Point.")
add("tahoe-downwind-short", "Tahoe Downwind short course (~3 mi)",
    "TAHOEDOWNWINDChampionshipsTahoeWatermanPaddleRacing2025", [
        W(39.1985, -120.0930, "Start, south Carnelian Bay", "start", "across Carnelian Bay", "lake"),
        W(39.2255, -120.0800, "Finish, Carnelian Bay", "finish"),
    ], summary="Across Carnelian Bay to Waterman's Landing.")

# ── San Diego Bay: The Loop's backup ───────────────────────────────────────────────────
LAP_OUT = [
    W(32.6802, -117.1712, "Start, Glorietta Bay", "start", "out of Glorietta Bay", "bay"),
    W(32.6800, -117.1650, "Glorietta Bay mouth", "via", "to the bridge", "bay"),
    W(32.6840, -117.1600, "Golf course", "via", "to the bridge", "bay"),
    W(32.6878, -117.1580, "Under the Coronado Bridge", "via", "up the bay", "bay"),
    W(32.6945, -117.1610, "Off Tidelands Park", "via", "up the bay", "bay"),
    W(32.7010, -117.1700, "Off the Ferry Landing", "via", "along North Island", "bay"),
    W(32.7135, -117.1900, "North Island piers", "via", "along North Island", "bay"),
    W(32.7160, -117.2120, "Turn, North Island", "mark", "down the bay", "bay"),
]
_lap_back = [W(p["lat"], p["lon"], p["name"], "via", lg, "bay")
             for p, lg in zip(LAP_OUT[-2:0:-1], ["down the bay", "down the bay", "to the bridge",
                                                  "along the golf course", "into Glorietta Bay", "into Glorietta Bay"])]
add("the-lap", "The Lap, The Loop's backup (~10.25 mi)", "THELOOP2026",
    LAP_OUT + _lap_back + [W(32.6802, -117.1712, "Finish, Glorietta Bay", "finish")],
    summary="Bay-only out and back from Glorietta Bay, used when The Loop can't run.")


# Which race distance uses which course (series, distance id) → course id.
LINKS = {
    ("hanohano", "long"): "hanohano-long",
    ("hanohano", "short"): "hanohano-short",
    ("nac-hal-rosoff", "long"): "hal-rosoff-long",
    ("nac-hal-rosoff", "main"): "hal-rosoff-long",
    ("nac-hal-rosoff", "short"): "hal-rosoff-short",
    ("nac-el-morro", "main"): "el-morro",
    ("tom-davis", "short"): "tom-davis-short",
    ("tom-davis", "long"): "tom-davis-long",
    ("adler-paddler", "long"): "adler-paddler",
    ("adler-paddler", "short"): "adler-paddler",
    ("lifeguard-lap", "long"): "lifeguard-lap-long",
    ("lifeguard-lap", "short"): "lifeguard-lap-short",
    ("ocean-rodeo", "paddle"): "ocean-rodeo",
    ("paddle-laguna", "main"): "paddle-laguna",
    ("seaside-slide", "main"): "seaside-slide",
    ("r10", "main"): "r10-long",
    ("r10", "2-mile-adult-paddle-race-18"): "r10-short",
    ("tahoe-downwind", "main"): "tahoe-downwind",
    ("tahoe-downwind", "short"): "tahoe-downwind-short",
    ("the-loop", "lap"): "the-lap",
}

# Distances PaddleGuru lists that the race file did not have yet (added to every year of the series).
NEW_DISTANCES = {
    "ocean-rodeo": {"id": "paddle", "label": "Paddle legs", "miles": None},
    "paddle-laguna": {"id": "main", "label": "El Moro to Doheny", "miles": 12.5},
    "tom-davis": {"id": "long", "label": "Long course", "miles": 10.0},
}
# The Loop's backup goes on upcoming seasons only (past years ran The Loop).
LAP_DIST = {"id": "lap", "label": "The Lap (backup)", "miles": 10.25}

SEASIDE = {"name": "Seaside Reef, Cardiff", "lat": 33.0005, "lon": -117.2825}

# Hand-drawn courses PaddleGuru now confirms: keep the geometry, add the PaddleGuru source.
CONFIRMED_BY_PG = {
    "the-loop": "THELOOP2026",
    "waterman-challenge": "WatermanChallengePaddleboardRaceSwamistoWindansea2026",
    "rock-2-rock": "Rock2Rock2026",
}


def build_all() -> dict[str, dict]:
    out = {}
    for cid, c in COURSES.items():
        props = {"drawnBy": DRAWN, **c["props"]}
        out[cid] = CO.build(cid, c["name"], props.pop("summary", ""), [PG + c["slug"] + "/course"], c["ws"], **props)
    return out


def link(doc: dict, today_year: int) -> dict:
    """Course ids on race distances, new distances, Seaside Slide's location. Returns counts."""
    n = {"linked": 0, "added": 0}
    for r in doc["races"]:
        s = r["series"]
        ds = r.setdefault("distances", [])
        nd = NEW_DISTANCES.get(s)
        if nd and not any(d["id"] == nd["id"] for d in ds):
            ds.append({**nd, "courseId": None})
            n["added"] += 1
        if s == "the-loop" and (r.get("year") or 0) > today_year and not any(d["id"] == "lap" for d in ds):
            ds.append({**LAP_DIST, "courseId": None})
            n["added"] += 1
        for d in ds:
            cid = LINKS.get((s, d["id"]))
            if cid and d.get("courseId") != cid:
                d["courseId"] = cid
                n["linked"] += 1
            if cid and d.get("miles") is None and cid in COURSES and sum(1 for x in ds if LINKS.get((s, x["id"])) == cid) == 1:
                d["miles"] = round(CO.total_mi(CO.build(cid, "x", "", [], COURSES[cid]["ws"])), 1)
        if s == "seaside-slide":
            r["location"] = dict(SEASIDE)
    return n


def main(argv: list[str] | None = None) -> int:
    from datetime import date
    built = build_all()
    for fc in built.values():
        CO.write(fc)
    for cid, slug in CONFIRMED_BY_PG.items():
        p = CO.COURSES / f"{cid}.geojson"
        fc = json.loads(p.read_text(encoding="utf-8"))
        src = PG + slug + "/course"
        if src not in fc["properties"].get("sources", []):
            fc["properties"]["sources"] = [src] + fc["properties"].get("sources", [])
        if cid == "the-loop":
            fc["properties"].pop("backup", None)
            fc["properties"]["backupCourse"] = "the-lap"
        CO.write(fc)
    doc = json.loads(CO.RACES.read_text(encoding="utf-8"))
    n = link(doc, date.today().year)
    CO.RACES.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    for cid, fc in built.items():
        print(f"{cid:22} {CO.total_mi(fc):5.1f} mi")
    print(n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
