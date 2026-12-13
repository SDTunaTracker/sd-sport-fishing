"""California races added from PaddleGuru's 2025 race list (owner's request 2026-12-13).

Only races with a prone or paddleboard division. Each course is drawn from the race's
PaddleGuru course page (written description and/or course map image) and local geography:
approximate, status "draft — confirm" until the owner checks it. Leg miles are scaled to
the published distance with lengthMi.

    python -m src.paddle.sources.pg_ca_2025
"""
from __future__ import annotations

import json

from .. import course as CO
from .. import races as RA
from .pg_courses import PG, W

DRAWN = "Tunatracker, from the PaddleGuru course page; waypoints approximate"
R10 = (33.7716, -118.4382)   # same mark as the R10 race and the Catalina Classic


def back(ws, finish_name):
    """Out-and-back: start, outbound marks, the turn, the outbound marks again in reverse, finish at the start.
    Each return leg takes the leg text of the mark it heads away from on the way out, reversed in order."""
    turn = dict(ws[-1], role="mark")
    ret = []
    for w in reversed(ws[1:-1]):
        ret.append(dict(w, role="via", leg=turn["leg"]))
    fin = {"lat": ws[0]["lat"], "lon": ws[0]["lon"], "name": finish_name, "role": "finish"}
    return ws[:-1] + [turn] + ret + [fin]


C: dict[str, dict] = {}


def add(cid, name, slug, ws, miles, summary):
    C[cid] = {"name": name, "slug": slug, "ws": ws, "miles": miles, "summary": summary}


# ── Return to the Pier, Santa Barbara ────────────────────────────────────────────
add("return-to-the-pier-short", "Return to the Pier short course (~5 mi)", "ReturntothePier2025", back([
    W(34.4085, -119.6900, "Start, West Beach", "start", "along the waterfront"),
    W(34.4048, -119.6860, "Off Stearns Wharf", "via", "west to Leadbetter"),
    W(34.3985, -119.7075, "Turn, off Leadbetter / Santa Barbara Point", "mark", "back to the wharf"),
], "Finish, West Beach"), 5.0, "Stearns Wharf west to Leadbetter Beach and back. Prone and SUP race this course only.")

add("return-to-the-pier-long", "Return to the Pier long course (~9 mi)", "ReturntothePier2025", back([
    W(34.4085, -119.6900, "Start, West Beach", "start", "along the waterfront"),
    W(34.4048, -119.6860, "Off Stearns Wharf", "via", "west along the coast"),
    W(34.3985, -119.7080, "Off Santa Barbara Point", "via", "west to Hendry's"),
    W(34.3990, -119.7420, "Turn, off Hendry's Beach", "mark", "back to the wharf"),
], "Finish, West Beach"), 9.0, "Stearns Wharf to Hendry's Beach and back (no SUP or prone on this course).")

# ── USA Surfing SUP + Prone Nationals, Oceanside ────────────────────────────────
add("usa-surfing-nationals-10k", "USA Surfing Nationals 10K", "USASurfingSUPProneNationalChampionshipsTeamTrials2025", [
    W(33.2045, -117.3945, "Start, Oceanside Harbor Beach", "start", "out past the north jetty"),
    W(33.2008, -117.3990, "Buoy off the harbor entrance", "mark", "south toward the pier"),
    W(33.1912, -117.3905, "Buoy off the pier", "mark", "back north"),
    W(33.2008, -117.3990, "Buoy off the harbor entrance", "mark", "south toward the pier"),
    W(33.1912, -117.3905, "Buoy off the pier", "mark", "back north"),
    W(33.2008, -117.3990, "Buoy off the harbor entrance", "mark", "in to the beach"),
    W(33.2045, -117.3945, "Finish, Oceanside Harbor Beach", "finish"),
], 6.2, "Laps between a buoy off the harbor entrance and a buoy off the pier, beach finish at Harbor Beach.")

# ── The South Bay Paddle, Hermosa Beach ─────────────────────────────────────────
add("south-bay-paddle-long", "South Bay Paddle long course (~15 mi)", "TheSouthBayPaddle2025", [
    W(33.8605, -118.4000, "Start, Hermosa Beach Pier (south side)", "start", "south along Hermosa and Redondo"),
    W(33.8430, -118.4010, "Off the Redondo breakwater", "via", "south to Torrance Beach"),
    W(33.8000, -118.3990, "Off Torrance Beach / PV Beach Club", "via", "west along the Palos Verdes cliffs"),
    W(33.7880, -118.4160, "Off Malaga Cove", "via", "west to the R10 buoy"),
    W(R10[0], R10[1], "R10 buoy", "mark", "north on the Catalina Classic line"),
    W(33.8300, -118.4210, "Off Redondo", "via", "in to Hermosa"),
    W(33.8605, -118.4000, "Finish, Hermosa Beach Pier", "finish"),
], 15.0, "Hermosa Pier south to Torrance Beach, west along Palos Verdes to the R10 buoy, then north on the last stretch of the Catalina Classic course back to Hermosa.")

add("south-bay-paddle-short", "South Bay Paddle short course (~2 mi)", "TheSouthBayPaddle2025", back([
    W(33.8605, -118.4000, "Start, Hermosa Beach Pier (south side)", "start", "south along Hermosa"),
    W(33.8478, -118.4008, "Turn, yellow buoy at the Redondo breakwater", "mark", "back to the pier"),
], "Finish, Hermosa Beach Pier"), 2.0, "Hermosa Pier south to the yellow buoy at the Redondo breakwater and back.")

# ── Santa Monica Pier 360 ───────────────────────────────────────────────────────
_SM_LAP = [
    W(34.0062, -118.5030, "Buoy off the pier end", "mark", "north outside the pier"),
    W(34.0150, -118.5060, "North buoy", "mark", "in toward the beach"),
    W(34.0165, -118.5000, "Inside buoy", "mark", "back south past the pier"),
]
add("pier-360-distance", "Santa Monica Pier 360 distance race (5 mi, 2 laps)", "SantaMonicaPier360BeachFestival2025", [
    W(34.0093, -118.4950, "Start, beach south of the pier", "start", "out past the pier"),
    *_SM_LAP, *_SM_LAP,
    W(34.0093, -118.4950, "Finish, beach south of the pier", "finish"),
], 5.0, "Mike Vaughan Memorial 5-mile race: two loops right in front of the Santa Monica Pier.")

add("pier-360-short", "Santa Monica Pier 360 short course (1 mi)", "SantaMonicaPier360BeachFestival2025", back([
    W(34.0093, -118.4950, "Start, beach south of the pier", "start", "out to the buoy"),
    W(34.0055, -118.5005, "Turn buoy", "mark", "back to the beach"),
], "Finish, beach south of the pier"), 1.0, "Ocean start, out to a buoy and back.")

# ── Oceans 7, Torrance Beach ────────────────────────────────────────────────────
add("oceans-7", "Oceans 7 (~7 mi)", "Oceans7PaddleboardRace2025", back([
    W(33.8050, -118.3935, "Start, Torrance Beach", "start", "north to Hermosa"),
    W(33.8350, -118.4040, "Off Redondo", "via", "north to Hermosa"),
    W(33.8612, -118.4060, "Turn, buoy off the Hermosa Beach Pier", "mark", "back to Torrance Beach"),
], "Finish, Torrance Beach"), 7.0, "Water start at Torrance Beach, north to a buoy at the end of the Hermosa Beach Pier, back to a beach finish.")

# ── Catalina Cup, Manhattan Beach ───────────────────────────────────────────────
add("catalina-cup", "Catalina Cup (2 mi)", "CatalinaCupPaddleboardRace2025", [
    W(33.8838, -118.4108, "Start, Manhattan Beach Pier (south side)", "start", "south along the beach"),
    W(33.8705, -118.4082, "Buoy 1", "mark", "out to buoy 2"),
    W(33.8700, -118.4135, "Buoy 2", "mark", "back to the pier"),
    W(33.8835, -118.4140, "Off the pier", "via", "in to the beach"),
    W(33.8838, -118.4108, "Finish, Manhattan Beach Pier", "finish"),
], 2.0, "Short prone race from the Manhattan Beach Pier, round two buoys to the south and back.")

# ── Tahoe Cup lake crossing ─────────────────────────────────────────────────────
add("tahoe-cup", "Tahoe Cup lake crossing (~22 mi)", "TAHOECUPLakeCrossingTahoeWatermanPaddleRacing2025", [
    W(38.9425, -120.0420, "Start, South Shore", "start", "north up the lake", "lake"),
    W(39.0800, -120.0650, "Mid-lake", "via", "north up the lake", "lake"),
    W(39.2235, -120.0800, "Finish, Waterman's Landing, Carnelian Bay", "finish"),
], 22.0, "Lake Tahoe end to end, finishing at Waterman's Landing in Carnelian Bay.")

# ── Battle of the Bay, Sausalito ────────────────────────────────────────────────
add("battle-of-the-bay-long", "Battle of the Bay long course (~10 mi)", "BattleOfTheBayPaddleRaceSausalito2025", [
    W(37.8612, -122.4888, "Start, Dunphy Park", "start", "along the Sausalito waterfront", "bay"),
    W(37.8505, -122.4770, "Off Sausalito", "via", "south to Yellow Bluff", "bay"),
    W(37.8362, -122.4705, "Yellow Bluff", "mark", "under the Golden Gate", "bay"),
    W(37.8175, -122.4785, "Under the Golden Gate Bridge", "via", "out the Gate", "channel"),
    W(37.8135, -122.4890, "Turn, outside the Gate", "mark", "back under the bridge", "ocean"),
    W(37.8190, -122.4760, "Under the Golden Gate Bridge", "via", "back up the bay", "channel"),
    W(37.8380, -122.4690, "Off Yellow Bluff", "via", "back to Sausalito", "bay"),
    W(37.8612, -122.4888, "Finish, Dunphy Park", "finish"),
], 10.0, "Dunphy Park down the Sausalito shore, under the Golden Gate Bridge and out into the ocean, then back (tide permitting).")

add("battle-of-the-bay-short", "Battle of the Bay short course (3.75 mi)", "BattleOfTheBayPaddleRaceSausalito2025", back([
    W(37.8612, -122.4888, "Start, Dunphy Park", "start", "out onto the bay", "bay"),
    W(37.8530, -122.4700, "Turn, off Sausalito", "mark", "back to Dunphy Park", "bay"),
], "Finish, Dunphy Park"), 3.75, "Stays on the bay: out from Dunphy Park and back.")

# ── Capitola Beach Festival, Battle on the Bay ──────────────────────────────────
add("capitola-long", "Capitola Battle on the Bay long course (~6.75 mi)", "2025CAPITOLABEACHFESTIVALBATTLEONTHEBAY", back([
    W(36.9712, -121.9512, "Start, Capitola Beach", "start", "out from the beach"),
    W(36.9655, -121.9495, "Outside the beach", "via", "west along the cliffs"),
    W(36.9520, -122.0040, "Turn, off Pleasure Point", "mark", "back to Capitola"),
], "Finish, Capitola Beach"), 6.75, "Capitola Beach west along the cliffs to a turn off Pleasure Point and back. Prone, SUP, OC1 and surfski.")

add("capitola-short", "Capitola Battle on the Bay short course (2 mi, 2 laps)", "2025CAPITOLABEACHFESTIVALBATTLEONTHEBAY", [
    W(36.9718, -121.9530, "Start, beach by Capitola Wharf", "start", "out past the wharf"),
    W(36.9660, -121.9585, "Buoy off the wharf", "mark", "east across the bay"),
    W(36.9655, -121.9480, "East buoy", "mark", "back to the beach"),
    W(36.9718, -121.9530, "Beach turn", "mark", "second lap"),
    W(36.9660, -121.9585, "Buoy off the wharf", "mark", "east across the bay"),
    W(36.9655, -121.9480, "East buoy", "mark", "in to the finish"),
    W(36.9718, -121.9530, "Finish, beach by Capitola Wharf", "finish"),
], 2.0, "Two laps of a short course off Capitola Wharf, start and finish on the sand. Stock prone and 12'6\" SUP.")

# ── Green Buoy Battle, Dana Point ───────────────────────────────────────────────
add("green-buoy-battle", "Green Buoy Battle single run (~3 mi)", "GreenBuoyBattle2026", back([
    W(33.4613, -117.7060, "Start, Baby Beach", "start", "out of the cove", "bay"),
    W(33.4588, -117.7048, "West end of the outer channel", "via", "east along the outer channel", "bay"),
    W(33.4566, -117.6990, "Outer channel", "via", "east along the outer channel", "bay"),
    W(33.4553, -117.6935, "Harbor entrance", "via", "out to the green buoy", "ocean"),
    W(33.4528, -117.6905, "Turn, the Green Buoy", "mark", "back into the harbor", "ocean"),
], "Finish, Baby Beach"), 3.25, "Baby Beach out through Dana Point Harbor, round the green buoy outside the entrance and back. The double run does it twice.")

# ── Marina Park Fall Nationals, Newport Beach ───────────────────────────────────
add("marina-park-fall-nationals", "Marina Park Fall Nationals (~6.5 mi)", "MarinaParkFallNationalsPronePaddleboardRace", [
    W(33.6030, -117.9335, "Start, off the end of Newport Pier", "start", "south along the peninsula"),
    W(33.5960, -117.9050, "Off Balboa Pier", "via", "south to the harbor entrance"),
    W(33.5918, -117.8812, "Newport Harbor entrance", "via", "into the bay", "channel"),
    W(33.5985, -117.8820, "Inside the jetties", "via", "up the main channel", "bay"),
    W(33.6035, -117.8960, "Main channel, Balboa", "via", "up the main channel", "bay"),
    W(33.6070, -117.9110, "Off Lido Isle", "via", "to Marina Park", "bay"),
    W(33.6082, -117.9205, "Finish, Marina Park", "finish"),
], 6.5, "Usually from off the end of Newport Pier south to the harbor entrance, into the bay and back to Marina Park (direction set by conditions). Half ocean, half flat water.")


# Race series: id → (name, location, organiser/website notes, [(year, date, slug)], {courseId: (dist id, label)})
SERIES = {
    "return-to-the-pier": ("Return to the Pier", ("West Beach, Santa Barbara", 34.4085, -119.6900),
                           [(2025, "2025-01-11", "ReturntothePier2025"), (2027, "2027-01-23", "ReturntothePier2027")],
                           [("short", "Short course (prone and SUP)", "return-to-the-pier-short"),
                            ("long", "Long course (no prone or SUP)", "return-to-the-pier-long")]),
    "usa-surfing-nationals": ("USA Surfing SUP + Prone Nationals", ("Oceanside Harbor Beach", 33.2045, -117.3945),
                              [(2025, "2025-06-14", "USASurfingSUPProneNationalChampionshipsTeamTrials2025")],
                              [("10k", "10K", "usa-surfing-nationals-10k")]),
    "south-bay-paddle": ("The South Bay Paddle", ("Hermosa Beach Pier", 33.8605, -118.4000),
                         [(2025, "2025-06-21", "TheSouthBayPaddle2025"), (2027, "2027-06-19", None)],
                         [("long", "Long course (R10 buoy)", "south-bay-paddle-long"),
                          ("short", "Short course", "south-bay-paddle-short")]),
    "pier-360": ("Santa Monica Pier 360", ("Santa Monica Pier", 34.0093, -118.4950),
                 [(2025, "2025-06-28", "SantaMonicaPier360BeachFestival2025")],
                 [("distance", "Mike Vaughan 5-mile distance race", "pier-360-distance"),
                  ("short", "1-mile short course", "pier-360-short")]),
    "oceans-7": ("Oceans 7", ("Torrance Beach", 33.8050, -118.3935),
                 [(2025, "2025-08-02", "Oceans7PaddleboardRace2025")], [("main", "Torrance to Hermosa Pier and back", "oceans-7")]),
    "catalina-cup": ("Catalina Cup", ("Manhattan Beach Pier", 33.8838, -118.4108),
                     [(2025, "2025-08-24", "CatalinaCupPaddleboardRace2025")], [("main", "2-mile course", "catalina-cup")]),
    "tahoe-cup": ("Tahoe Cup Lake Crossing", ("Carnelian Bay, Lake Tahoe", 39.2235, -120.0800),
                  [(2025, "2025-09-13", "TAHOECUPLakeCrossingTahoeWatermanPaddleRacing2025")], [("main", "Lake crossing", "tahoe-cup")]),
    "battle-of-the-bay": ("Battle of the Bay", ("Dunphy Park, Sausalito", 37.8612, -122.4888),
                          [(2025, "2025-09-27", "BattleOfTheBayPaddleRaceSausalito2025"),
                           (2026, "2026-09-26", "BattleOfTheBayPaddleRaceSausalito2026")],
                          [("long", "Long course", "battle-of-the-bay-long"), ("short", "Short course", "battle-of-the-bay-short")]),
    "capitola-battle": ("Capitola Battle on the Bay", ("Capitola Beach", 36.9712, -121.9512),
                        [(2025, "2025-09-28", "2025CAPITOLABEACHFESTIVALBATTLEONTHEBAY")],
                        [("long", "Long course", "capitola-long"), ("short", "Short course (stock prone)", "capitola-short")]),
    "green-buoy-battle": ("Green Buoy Battle", ("Baby Beach, Dana Point", 33.4613, -117.7060),
                          [(2026, "2026-11-14", "GreenBuoyBattle2026"), (2027, "2027-11-13", "GreenBuoyBattle2027")],
                          [("single", "Single run", "green-buoy-battle")]),
    "marina-park-fall-nationals": ("Marina Park Fall Nationals", ("Marina Park, Newport Beach", 33.6082, -117.9205),
                                   [(2026, "2026-11-07", "MarinaParkFallNationalsPronePaddleboardRace")],
                                   [("main", "Newport Pier to Marina Park", "marina-park-fall-nationals")]),
}


def build_courses() -> dict[str, dict]:
    out = {}
    for cid, c in C.items():
        out[cid] = CO.build(cid, c["name"], c["summary"], [PG + c["slug"] + "/course"], c["ws"],
                            drawnBy=DRAWN, lengthMi=c["miles"])
    return out


def add_races(doc: dict) -> list[str]:
    have = {r["id"] for r in doc["races"]}
    added = []
    for sid, (name, (lname, lat, lon), years, dists) in SERIES.items():
        for year, day, slug in years:
            rid = f"{sid}-{year}"
            if rid in have:
                continue
            doc["races"].append({
                "id": rid, "series": sid, "name": name, "year": year, "date": day,
                "startLocal": None, "startNote": None, "startFlexible": False,
                "location": {"name": lname, "lat": lat, "lon": lon},
                "organiser": None, "website": None,
                "paddleguru": PG + slug if slug else None, "registration": None,
                "distances": [{"id": d, "label": lab, "miles": C[cid]["miles"], "courseId": cid, "paceMph": 4.5,
                               "startLocal": None} for d, lab, cid in dists],
                "divisions": [], "course": None, "notes": None,
                "sources": ["PaddleGuru race page and course map"] if slug else [], "status": RA.DRAFT,
            })
            added.append(rid)
    return added


def main() -> int:
    for fc in build_courses().values():
        CO.write(fc)
        print(f"{fc['properties']['id']:30} {CO.total_mi(fc):5.1f} mi traced")
    doc = RA.load()
    added = add_races(doc)
    added += RA.new_season(doc, 2027)
    errs = RA.check(doc)
    if errs:
        print("\n".join(errs))
        return 1
    RA.save(doc)
    print("races added:", ", ".join(added))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
