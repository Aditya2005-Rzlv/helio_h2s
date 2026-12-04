"""Build the synthetic instruction -> tool-call training set for the plan chat.

Every tool, argument, change kind, event and synonym comes from vocab.json, which
tools/export_vocab.ts reads out of web/lib/next/chat.ts; place names are real stations,
bus stops and buildings from the repo's data files. Phrasing is varied by templates: word
order, casing, typos, light Singlish, several edits in one message, and messages that are not
edits at all.

The 72 labelled instructions in web/data/next/chat_eval.json are the held-out test set.
No test text, nor one differing from a test text only by case, punctuation or spacing, is
allowed into the training or validation files; this is enforced below and the check is printed.
The harder hand-written set in data_hard/hard_test.jsonl is held out more strictly: no training or
validation text may equal one of its instructions or contain one as a run of whole words.

Run:  .venv/bin/python build_dataset.py [--n 6600] [--val 600] [--seed 20261129]
"""
from __future__ import annotations

import argparse
import collections
import json
import random
import re

from common import DATA_DIR, HERE, TOOL_ARGS, completion, gemma_text, leak_key, load_eval, load_hard, load_vocab, prompt_header, user_turn

# ---- Phrase tables (all synonyms are ones chat.ts recognises for that kind) -------------------

ADD_PHRASES = {
    "trees": ["trees", "shade trees", "some trees", "more trees", "tree planting", "greenery", "a green corridor", "some shade", "a row of trees"],
    "cycle_lane": ["a cycle lane", "a cycling lane", "a cycle path", "a cycling path", "a bike lane", "a bike path", "a cycleway", "a PCN", "a bicycle lane", "a protected bike lane", "cycle lanes", "a new cycle lane"],
    "covered_walkway": ["a covered walkway", "a sheltered walkway", "a covered link", "a covered path", "a linkway", "a sheltered linkway"],
    "walk_link": ["a walking link", "a footpath", "a walkway", "a pavement", "a sidewalk", "a walking path"],
    "car_free": ["a car-free street", "a car free street", "a car-light street", "a car-free stretch", "a no cars street", "a new car-free street"],
    "bus_priority": ["a bus lane", "bus priority", "more buses", "better bus service", "a better bus service", "higher bus frequency", "bus lanes", "a new bus lane"],
    "link_bridge": ["a link bridge", "a footbridge", "a bridge", "an overpass", "an underpass", "a pedestrian bridge"],
    "solar": ["solar panels", "solar", "a solar farm", "a solar canopy", "solar PV", "PV panels", "photovoltaic panels", "some solar"],
    "ev_charging": ["ev charging", "an ev charger", "ev chargers", "an ev hub", "a charging hub", "charging points", "chargers", "an EV charging hub", "EV charging"],
    "battery": ["a battery", "batteries", "energy storage", "a BESS", "battery storage", "a big battery"],
    "bus_stop": ["a bus stop", "a new bus stop", "a bus shelter", "another bus stop", "a sheltered bus stop"],
    "mobility_hub": ["a mobility hub", "a bike share", "a bike-share point", "a bikeshare dock", "a bike hub"],
    "road_to_green": ["a green street", "a road diet", "a greenway", "a road to green conversion", "a new green street", "a new greenway"],
    "congestion_zone": ["congestion pricing", "a congestion charge", "a congestion zone", "ERP", "road pricing", "a cordon", "a toll zone", "an ERP gantry"],
    "mrt_station": ["an MRT station", "a train station", "a metro station", "a rail station", "a new station", "a new MRT station"],
    "rooftop_farm": ["a rooftop farm", "a roof farm", "a rooftop garden", "a roof garden", "an urban farm", "a vegetable farm", "a vegetable garden", "a food garden"],
    # Only phrases that say the road is new; a bare "road" or "street" names an existing one.
    "new_road": ["a new road", "a new road", "a new street", "a new link road", "a link road", "an access road", "a new access road", "a road link", "a bypass", "a new bypass", "a bypass road"],
}
# "zone" phrasings for kinds that are not single sites (chat.ts sets shape "zone" for these words).
ZONE_STEMS = {
    "trees": ["a tree", "a shade tree", "a greenery"],
    "car_free": ["a car-free", "a car-light", "a car free"],
    "congestion_zone": ["a congestion pricing", "a congestion charge", "an ERP", "a road pricing"],
    "road_to_green": ["a green street"],
    "rooftop_farm": ["a rooftop farm", "an urban farm"],
    "cycle_lane": ["a cycling", "a bike lane"],
    "walk_link": ["a footpath"],
}
ZONE_WORDS = ["zone", "zone", "area", "district", "precinct", "neighbourhood"]
ZONE_RE = re.compile(r"\b(zone|area|district|neighbourhood|neighborhood|precinct)\b")

# How people refer to a change that is already in the plan.
TARGET_NOUNS = {
    "trees": ["trees", "shade trees", "tree planting"],
    "cycle_lane": ["cycle lane", "bike lane", "bike path", "cycling path", "cycleway"],
    "covered_walkway": ["covered walkway", "sheltered walkway", "linkway"],
    "walk_link": ["footpath", "walkway", "walking link"],
    "car_free": ["car-free street", "car-light street"],
    "bus_priority": ["bus lane", "bus priority"],
    "link_bridge": ["link bridge", "footbridge", "bridge"],
    "solar": ["solar panels", "solar", "solar farm", "solar canopy"],
    "ev_charging": ["ev charger", "ev chargers", "charging hub", "ev hub"],
    "battery": ["battery", "battery storage"],
    "bus_stop": ["bus stop", "bus shelter", "new bus stop"],
    "mobility_hub": ["mobility hub", "bike share"],
    "road_to_green": ["green street", "greenway"],
    "congestion_zone": ["congestion zone", "erp", "congestion charge"],
    "mrt_station": ["mrt station", "new station"],
    "rooftop_farm": ["rooftop farm", "roof garden", "urban farm"],
    "new_road": ["new road", "new street", "link road", "access road", "bypass"],
}
PRONOUN_TARGETS = ["it", "it", "it", "that", "this", "that one", "this one", "the last one", "the last change", "the selected one", "the first one"]

SHOCK_PHRASES = {
    "heatwave": ["a heatwave", "a heat wave", "a bad heatwave", "a long heat wave"],
    "haze": ["haze", "a haze episode", "bad haze", "smoke haze"],
    "oil": ["an oil price spike", "an oil shock", "a fuel price jump", "a petrol price hike", "an oil spike", "higher oil prices"],
    "pandemic": ["a pandemic", "a lockdown", "another covid wave", "a new pandemic"],
    "rain": ["a monsoon", "heavy rain", "a rainstorm", "storms", "a monsoon surge"],
    "grid": ["a grid carbon spike", "a dirty grid", "a grid spike"],
    "mrt_loop": ["the circle line loop", "the mrt loop", "the circle line extension"],
}
SHOCK_NAMES = {
    "heatwave": ["heatwave", "heat wave"], "haze": ["haze", "haze episode"], "oil": ["oil price spike", "oil shock", "fuel price jump"],
    "pandemic": ["pandemic", "lockdown"], "rain": ["monsoon", "heavy rain", "rainstorm"], "grid": ["grid carbon spike", "dirty grid"], "mrt_loop": ["circle line loop", "mrt loop"],
}

IMPERATIVE_ADD = ["add", "add", "add", "put", "build", "install", "create", "draw", "place", "construct", "set up", "lay", "introduce", "make"]
DESIRE_ADD = ["i want", "we need", "give me", "can we have", "i would like", "we should have", "need", "i wan", "we want"]
WHERE_PREPS = ["near", "near", "at", "at", "next to", "beside", "outside", "by", "around", "along", "in front of", "behind", "opposite", "close to"]
SELECTED_PHRASES = ["here", "here", "on this building", "on that building", "on the selected building", "at the selected building", "on the roof"]
YEAR_PHRASES = ["in {y}", "in {y}", "by {y}", "opening in {y}", "opening {y}", "from {y}", "built in {y}", "starting {y}", "for {y}"]
PREFIXES = ["please", "pls", "can you", "could you", "can help me", "help me", "eh", "hey", "ok", "ok now", "can", "let's", "boss", "now", "actually", "hmm"]
SUFFIXES = ["please", "pls", "lah", "leh", "lor", "can?", "can or not?", "thanks", "ah", "hor", "sia", "ok?", "tq", "thank you"]
JOINERS = [" then ", " then ", "; ", "; ", ". ", " and then ", ", then ", " after that ", ", and then "]

REMOVE_VERBS = ["remove", "remove", "delete", "delete", "get rid of", "drop", "scrap", "take out", "take away", "erase", "ditch", "bin"]
MOVE_VERBS = ["move", "move", "move", "shift", "shift", "relocate", "nudge", "bring", "push"]
MOVE_PREPS = ["to", "to", "to", "near", "next to", "beside", "closer to", "towards", "outside", "over to"]
TIMING = [("delay", ["to", "until", "till"]), ("postpone", ["to", "until", "till"]), ("push back", ["to"]), ("bring forward", ["to"]), ("move", ["to"]), ("push", ["to", "back to"]),
          ("reschedule", ["to", "for"]), ("defer", ["to", "until"]), ("open", ["in"]), ("build", ["in", "by"]), ("start", ["in"]), ("schedule", ["for", "in"]), ("complete", ["in", "by"])]
LABEL_TAILS = ["Connector", "Loop", "Greenway", "Link", "Hub", "Canopy", "Walk", "Corridor", "Line", "Gateway"]
PROTECTED = {"from", "between", "then", "after", "that", "this", "here", "with", "plus", "near", "next", "beside", "outside", "around", "along", "behind", "opposite", "close", "front", "until", "till", "back", "forward",
             "north", "south", "east", "west", "twice", "double", "half", "halve", "triple", "times", "long", "longer", "shorter", "bigger", "smaller", "larger", "metres", "meters", "kilometres", "kilometers",
             "zone", "area", "district", "precinct", "neighbourhood", "selected", "building", "roof", "last", "first", "one", "change", "into", "onto", "towards", "closer", "over", "also", "further", "more",
             "opening", "starting", "built", "year", "length", "size"}

NONE_TEXTS = [
    "hello", "hi", "hi there", "hey there", "good morning", "good afternoon", "thanks", "thank you", "ok", "okay", "bye", "wah nice", "nice one", "cool", "great job", "looks good", "not bad", "hmm", "lol", "yo",
    "who are you", "what can you do", "what is this", "help", "how does this work", "what's the weather today", "tell me a joke", "what time is it", "translate this to malay", "order chicken rice for me",
    "book me a grab", "what is the capital of france", "write me a poem", "sing a song", "is it going to rain tomorrow", "how are you", "are you a robot", "what is your name", "can you speak chinese",
    "asdf", "???", "test test", "nothing", "never mind", "eh how ah", "aiyo", "alamak", "why like that", "so how", "what should i do next", "any suggestions", "is this plan good", "what do you think",
    "how much carbon does the plan save", "what does this cost", "how much is the total", "what is the payback", "which change saves the most carbon", "which one is the cheapest", "is it worth it",
    "how many trips are there", "who pays for this", "when does it break even", "what is the budget", "explain the result", "why did emissions go up", "summarise the plan", "how long does it take to build",
    "what assumptions are used", "where does the data come from", "how accurate is this", "can i trust these numbers", "what year is it showing now", "how many changes are in the plan",
    "is the road busy", "how wide is this road", "which road is this", "is this street one way", "how much traffic is on the road", "why is the road so jammed",
]
NONE_TEMPLATES = [
    "how much does {the_t} cost", "why is {the_t} so expensive", "how many people use {the_t}", "is {the_t} worth it", "what is {a_k}", "what does {a_k} do", "how much carbon does {the_t} save",
    "explain {the_t}", "who benefits from {the_t}", "how long is {the_t}", "does {the_t} help in the rain", "what is the payback on {the_t}", "tell me about {the_t}", "is {a_k} a good idea",
    "how does {shock} affect cycling", "why does {shock} matter", "what is {shock}", "how bad is {shock} for walking", "do people like {the_t}", "how much shade does {the_t} give",
    "what is near {place}", "how far is {place}", "is {place} crowded", "how many people live near {place}", "what bus goes to {place}",
]


def fmt_num(x: float):
    return int(x) if float(x).is_integer() else round(float(x), 4)


class Gen:
    def __init__(self, vocab: dict, seed: int):
        self.r = random.Random(seed)
        self.vocab = vocab
        self.kinds: list[str] = vocab["addableKinds"]
        self.kind_order = [k for k, _ in vocab["kindWords"]]
        self.caps = set(vocab["kindCaps"])
        self.shape = vocab["defaultShape"]
        self.labels = vocab["kindLabels"]
        self.shocks = [s for s, _ in vocab["shockWords"]]
        missing = [k for k in self.kinds if k not in ADD_PHRASES or k not in TARGET_NOUNS]
        if missing:
            raise SystemExit(f"chat.ts has kinds this generator has no phrases for: {missing}")
        bad_words = re.compile(r"\b(to|and|then|from|between|by|in|at|near|on|here|after|till|until|as)\b", re.I)
        ok = lambda n: bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 '&/@-]{1,38}[A-Za-z0-9)]", n)) and not bad_words.search(n) and not re.search(r"\b20[2-4]\d\b", n) and not re.search(r"\d\s*(km|m)\b", n, re.I)
        p = vocab["places"]
        self.stations = [n for n in p["stations"] if ok(n)]
        self.stops = [n for n in p["busStops"] if ok(n)]
        self.buildings = [n for n in p["buildings"] if ok(n)]
        self.place_counts = {"stations": len(self.stations), "busStops": len(self.stops), "buildings": len(self.buildings)}

    # -- small helpers --
    def pick(self, xs):
        return self.r.choice(xs)

    def chance(self, p: float) -> bool:
        return self.r.random() < p

    def year(self) -> int:
        return self.r.randint(2026, 2036)

    def place(self, roof: bool = False) -> str:
        """A real place name as a person would type it."""
        x = self.r.random()
        if roof and x < 0.6 or (not roof and x < 0.12):
            return self.pick(self.buildings)
        if x < 0.55:
            return self.pick(self.stations) + self.pick(["", "", " MRT", " MRT", " station", " MRT station", " stn", " mrt"])
        return self.pick(self.stops) + self.pick(["", "", "", " bus stop"])

    def length(self) -> tuple[str, float]:
        if self.chance(0.3):
            km = self.r.randint(3, 45) / 10
            unit = self.pick(["km", " km", " km", " kilometres", " kilometers"])
            return f"{fmt_num(km)}{unit}", round(km * 1000, 6)
        m = self.pick([20, 30, 40, 50, 60, 75, 80, 100, 120, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 750, 800, 900, 1000, 1200, 1500, 2000, 2500, 3000])
        unit = self.pick(["m", " m", " m", " m", " metres", " meters", " metre"])
        return f"{m}{unit}", float(m)

    def plan(self, need: bool = False) -> list[dict]:
        n = self.pick([0, 0, 1, 2, 3, 4, 5]) if not need else self.pick([1, 2, 3, 4, 5])
        out = []
        for k in self.r.sample(self.kinds, n):
            label = self.labels[k]
            if self.chance(0.15):
                label = f"{self.pick(self.stations)} {self.pick(LABEL_TAILS)}"
            out.append({"label": label, "kind": k})
        return out

    def target(self, plan: list[dict], allow_pronoun: bool = True) -> tuple[str, str | None]:
        """A reference to an existing change: (words, kind or None)."""
        if allow_pronoun and self.chance(0.22):
            return self.pick(PRONOUN_TARGETS), None
        if plan and self.chance(0.9):
            c = self.pick(plan)
            if c["label"] != self.labels[c["kind"]] and self.chance(0.7):
                return c["label"], c["kind"]
            kind = c["kind"]
        else:
            kind = self.pick(self.kinds)
        return f"{self.pick(['the', 'the', 'the', 'the', 'my', 'that'])} {self.pick(TARGET_NOUNS[kind])}", kind

    # -- clause generators: return (parts, calls, starts_with_verb) --
    # parts is a list of (text, protected); protected text is never given typos.

    def add(self, plan: list[dict]):
        r = self.r
        kind = self.pick(self.kinds)
        args: dict = {"kind": kind}
        phrase = self.pick(ADD_PHRASES[kind])
        if kind in ZONE_STEMS and self.chance(0.14):
            phrase = f"{self.pick(ZONE_STEMS[kind])} {self.pick(ZONE_WORDS)}"
        # A second function combined into the same object ("solar canopy with ev charging").
        if kind in self.caps and self.chance(0.07):
            other = self.pick([k for k in self.kinds if k in self.caps and k != kind])  # list order: a set would not repeat across runs
            first, second = sorted([kind, other], key=self.kind_order.index)
            args = {"kind": first, "also": [second]}
            phrase = f"{phrase} {self.pick(['with', 'with', 'plus', 'combined with', 'together with'])} {self.pick(ADD_PHRASES[other])}"
            kind = first
        line = self.shape[kind] != "point"
        roof = kind in ("solar", "rooftop_farm")
        # A count has no argument in the tool schema; it must not be read as a length.
        counted = "also" not in args and self.chance(0.05) and phrase.split()[0] in ("a", "an")
        if counted:
            noun = phrase.split(" ", 1)[1]
            phrase = f"{self.pick(['2', '3', '4', 'two', 'three', '5', '10'])} {noun if noun.endswith('s') else noun + 's'}"
        if ZONE_RE.search(phrase) and line:
            args["shape"] = "zone"

        place_parts: list[tuple[str, bool]] = []
        mode = r.random()
        if line and "also" not in args and mode < 0.3:
            a, b = self.place(), self.place()
            while leak_key(a) == leak_key(b):
                b = self.place()
            form = self.pick(["from {a} to {b}", "from {a} to {b}", "from {a} to {b}", "between {a} and {b}"])
            pre, mid = form.split("{a}")[0], form.split("{a}")[1].split("{b}")[0]
            place_parts = [(pre, True), (a, True), (mid, True), (b, True)]
            args["from"], args["to"] = a.lower(), b.lower()
        elif mode < 0.78:
            if self.chance(0.13):
                place_parts = [(self.pick(SELECTED_PHRASES), True)]
                args["where"] = "selected"
            else:
                p = self.place(roof)
                prep = self.pick(["on top of", "on", "at", "on the roof of"] if roof and self.chance(0.4) else WHERE_PREPS)
                if prep == "on the roof of":
                    prep = "on top of"
                place_parts = [(prep + " ", True), (p, True)]
                args["where"] = p.lower()

        len_mode = None
        if line and "from" not in args and not counted and self.chance(0.22):
            txt, metres = self.length()
            args["lengthM"] = fmt_num(metres)
            len_mode = self.pick(["pre", "post", "post", "of"]) if phrase.split()[0] in ("a", "an") else self.pick(["post", "of"])
            noun = phrase.split(" ", 1)[1] if phrase.split()[0] in ("a", "an") else phrase
            if len_mode == "pre":
                art = "an" if txt[0] == "8" else "a"
                phrase = f"{art} {txt} {noun}"
            elif len_mode == "of":
                phrase = f"{txt} of {noun}"
            else:
                phrase = f"{phrase} {self.pick(['{} long', '{} long', 'that is {} long', 'about {} long', 'of {}', '{} in length'])}".format(txt)

        year_txt = None
        if self.chance(0.3):
            y = self.year()
            args["builtYear"] = y
            year_txt = self.pick(YEAR_PHRASES).format(y=y)

        desire = self.chance(0.16)
        verb = self.pick(DESIRE_ADD) if desire else ("plant" if kind == "trees" and "also" not in args and self.chance(0.4) else self.pick(IMPERATIVE_ADD))
        order = r.random()
        starts_verb = not desire
        parts: list[tuple[str, bool]] = []
        if not place_parts and not year_txt and order < 0.08:  # bare noun phrase
            parts = [(phrase, False)]
            starts_verb = False
        elif order < 0.1 and place_parts and place_parts[0][0] != "here" and "from" not in args:  # place first
            parts = [*place_parts, (", ", True), (verb + " " + phrase, False)] + ([(" " + year_txt, True)] if year_txt else [])
            starts_verb = False
        elif order < 0.16 and year_txt:  # year first
            parts = [(year_txt + self.pick([", ", " "]), True), (verb + " " + phrase, False)] + ([(" ", True), *place_parts] if place_parts else [])
            starts_verb = False
        elif order < 0.22 and place_parts and "from" not in args:  # no verb
            parts = [(phrase, False), (" ", True), *place_parts] + ([(" " + year_txt, True)] if year_txt else [])
            starts_verb = False
        else:
            parts = [(verb + " " + phrase, False)]
            tail = ([[(" ", True), *place_parts]] if place_parts else []) + ([[(" " + year_txt, True)]] if year_txt else [])
            if len(tail) == 2 and self.chance(0.2):
                tail.reverse()
            for t in tail:
                parts += t
        # Phrases are written in lower case so the kind is read from the words, not the casing.
        return parts, [{"name": "add_change", "args": self.order_args("add_change", args)}], starts_verb

    def order_args(self, tool: str, args: dict) -> dict:
        return {k: args[k] for k in TOOL_ARGS[tool] if k in args}

    def remove(self, plan):
        t, _ = self.target(plan)
        return [(self.pick(REMOVE_VERBS) + " ", False), (t, True)], [{"name": "remove_change", "args": {"target": t.lower()}}], True

    def move(self, plan):
        t, _ = self.target(plan)
        verb = self.pick(MOVE_VERBS)
        if self.chance(0.45):
            txt, metres = self.length()
            d = self.pick(["north", "south", "east", "west"])
            form = self.pick(["{n} {d}", "{n} {d}", "{n} to the {d}", "{n} further {d}", "{d} by {n}", "{n} more {d}"])
            key, sign = ("northM", 1) if d == "north" else ("northM", -1) if d == "south" else ("eastM", 1) if d == "east" else ("eastM", -1)
            return [(verb + " ", False), (t, True), (" " + form.format(n=txt, d=d), True)], [{"name": "move_change", "args": {"target": t.lower(), key: fmt_num(sign * metres)}}], True
        p = self.place()
        return [(verb + " ", False), (t, True), (" " + self.pick(MOVE_PREPS) + " ", True), (p, True)], [{"name": "move_change", "args": {"target": t.lower(), "to": p.lower()}}], True

    def resize(self, plan):
        t, _ = self.target(plan)
        T = (t, True)
        a: dict = {"target": t.lower()}
        m = self.r.random()
        if m < 0.16:
            a["factor"] = 2
            parts = self.pick([[("make ", False), T, (" twice as long", True)], [("make ", False), T, (" twice as big", True)], [("double ", False), T], [("double the length of ", False), T], [("double the size of ", False), T], [("make ", False), T, (" double the size", True)]])
        elif m < 0.3:
            a["factor"] = 0.5
            parts = self.pick([[("halve ", False), T], [("make ", False), T, (" half as long", True)], [("make ", False), T, (" half the size", True)], [("halve the length of ", False), T], [("cut ", False), T, (" in half", True)], [("shrink ", False), T, (" by half", True)]])
        elif m < 0.46:
            pct = self.pick([5, 10, 15, 20, 25, 30, 40, 50, 60, 75])
            up = self.chance(0.55)
            a["factor"] = fmt_num(1 + pct / 100 if up else 1 - pct / 100)
            word = self.pick(["longer", "bigger", "larger"]) if up else self.pick(["shorter", "smaller"])
            parts = [("make ", False), T, (f" {pct}{self.pick(['%', '%', ' %'])} {word}", True)]
        elif m < 0.6:
            txt, metres = self.length()
            a["lengthM"] = fmt_num(metres)
            parts = self.pick([[(self.pick(["extend", "lengthen", "stretch", "shorten", "resize", "grow"]) + " ", False), T, (f" to {txt}", True)], [("make ", False), T, (f" {txt} long", True)], [("resize ", False), T, (f" to {txt}", True)]])
        elif m < 0.76:
            txt, metres = self.length()
            up = self.chance(0.55)
            a["extendByM"] = fmt_num(metres if up else -metres)
            parts = [(self.pick(["extend", "lengthen", "stretch", "grow"] if up else ["shorten", "shrink", "cut", "reduce"]) + " ", False), T, (f" by {txt}", True)]
        elif m < 0.82:
            n = self.pick([3, 3, 4, 5])
            a["factor"] = n
            parts = self.pick([[("make ", False), T, (f" {n} times as long", True)], [("make ", False), T, (f" {n} times longer", True)], [("make ", False), T, (f" {n}x longer", True)]])
        elif m < 0.92:
            a["factor"] = 1.5
            parts = self.pick([[("make ", False), T, (" " + self.pick(["longer", "bigger", "larger", "a bit longer", "slightly bigger", "much longer"]), True)], [(self.pick(["extend", "lengthen", "stretch"]) + " ", False), T]])
        else:
            a["factor"] = 0.67
            parts = self.pick([[("make ", False), T, (" " + self.pick(["shorter", "smaller", "a bit shorter", "slightly smaller"]), True)], [(self.pick(["shorten", "shrink"]) + " ", False), T]])
        return parts, [{"name": "resize_change", "args": self.order_args("resize_change", a)}], True

    def update(self, plan):
        if self.chance(0.35):
            t, _ = self.target(plan)
            label = f"{self.pick(self.stations)} {self.pick(LABEL_TAILS)}" if self.chance(0.7) else f"{self.pick(['North', 'South', 'East', 'West', 'Central', 'Lakeside'])} {self.pick(LABEL_TAILS)} {self.pick(['', '2', 'A', 'Phase 1'])}".strip()
            form = self.pick([("rename ", " to "), ("rename ", " to "), ("rename ", " as "), ("change the name of ", " to "), ("relabel ", " as "), ("relabel ", " to ")])
            return [(form[0], False), (t, True), (form[1], True), (label, True)], [{"name": "update_change", "args": {"target": t.lower(), "label": label}}], True
        # Retiming always names a change that is in the plan: without one, the same words are a new change.
        c = self.pick(plan)
        t = c["label"] if c["label"] != self.labels[c["kind"]] and self.chance(0.6) else f"{self.pick(['the', 'the', 'the', 'my', 'that'])} {self.pick(TARGET_NOUNS[c['kind']])}"
        if self.chance(0.15):
            t = self.pick(["it", "it", "that", "this"])
        verb, preps = self.pick(TIMING)
        y = self.year()
        return [(verb + " ", False), (t, True), (f" {self.pick(preps)} {y}", True)], [{"name": "update_change", "args": {"target": t.lower(), "builtYear": y}}], True

    def add_definite_not_in_plan(self, plan):
        """'build the bus stop in 2028' with no bus stop in the plan is a new change."""
        kinds = [k for k in self.kinds if k not in {c["kind"] for c in plan}]
        kind = self.pick(kinds)
        y = self.year()
        verb = self.pick(["build", "open", "start", "complete"])
        return [(f"{verb} the {self.pick(TARGET_NOUNS[kind])}", False), (f" in {y}", True)], [{"name": "add_change", "args": {"kind": kind, "builtYear": y}}], True

    def add_shock(self, plan):
        s = self.pick(self.shocks)
        ph = self.pick(SHOCK_PHRASES[s])
        a: dict = {"type": s}
        yt = ""
        if self.chance(0.5):
            a["startYear"] = self.year()
            yt = " " + self.pick(["in {y}", "in {y}", "from {y}", "starting {y}", "by {y}"]).format(y=a["startYear"])
        lead = self.pick(["add", "add", "what if there is", "what if we get", "test", "simulate", "stress test with", "stress-test", "what happens with", "throw in", "model", "try", "suppose there is", "run"])
        return [(lead + " ", False), (ph, False), (yt, True)], [{"name": "add_shock", "args": a}], lead.split()[0] in ("add", "test", "simulate", "throw", "model", "try", "run", "stress")

    def remove_shock(self, plan):
        s = self.pick(self.shocks)
        lead = self.pick(["remove", "remove", "turn off", "cancel", "drop", "no more", "stop", "delete", "take away", "switch off", "get rid of"])
        return [(lead + " ", False), ("" if lead == "no more" else self.pick(["the ", "the ", "that ", ""]), True), (self.pick(SHOCK_NAMES[s]), False)], [{"name": "remove_shock", "args": {"type": s}}], lead != "no more"

    def view(self, plan):
        m = self.r.random()
        if m < 0.4:
            y = self.year()
            lead = self.pick(["go to", "jump to", "show", "show me", "skip to", "fast forward to", "set the year to", "what about", "move the clock to", "take me to", "set the clock to"])
            return [(lead + " ", False), (str(y), True)], [{"name": "set_view", "args": {"year": y}}], lead.split()[0] != "what"
        if self.chance(0.4):
            x, _ = self.target(plan, allow_pronoun=False)
        else:
            x = self.place()
        lead = self.pick(["show me", "show me", "look at", "fly to", "zoom to", "zoom in on", "take me to", "where is", "find", "focus on", "go to", "pan to"])
        a: dict = {}
        yt = ""
        if m > 0.88:
            a["year"] = self.year()
            yt = f" in {a['year']}"
        a["lookAt"] = x.lower()
        return [(lead + " ", False), (x, True), (yt, True)], [{"name": "set_view", "args": self.order_args("set_view", a)}], lead.split()[0] != "where"

    def simple(self, tool: str):
        texts = {
            "undo": ["undo", "undo that", "undo it", "undo the last change", "undo the last edit", "undo the last one", "go back", "go back one step", "revert", "revert that", "take that back", "undo undo", "oops undo"],
            "redo": ["redo", "redo that", "redo it", "redo the last change", "redo the edit", "redo what i undid", "redo again", "ok redo"],
            "clear_plan": ["clear the plan", "reset the plan", "wipe the plan", "start over", "start again", "clear everything", "reset everything", "remove everything", "remove all changes", "wipe everything", "clear all",
                           "start from scratch", "delete everything", "reset all", "clear my plan", "wipe my plan", "clear the whole plan"],
        }[tool]
        t = self.pick(texts)
        return [(t, False)], [{"name": tool, "args": {}}], not t.startswith(("oops", "ok"))

    def none(self, plan):
        if self.chance(0.45):
            return [(self.pick(NONE_TEXTS), False)], [], False
        kind = self.pick(self.kinds)
        the_t = f"the {self.pick(TARGET_NOUNS[kind])}"
        txt = self.pick(NONE_TEMPLATES).format(the_t=the_t, a_k=self.pick(ADD_PHRASES[kind]), shock=self.pick(SHOCK_NAMES[self.pick(self.shocks)]), place=self.place())
        return [(txt + self.pick(["?", "?", ""]), True)], [], False

    # -- surface noise --
    def typo(self, word: str) -> str:
        i = self.r.randrange(1, len(word) - 1)
        op = self.r.random()
        if op < 0.35:
            return word[:i] + word[i + 1] + word[i] + word[i + 2:]
        if op < 0.65:
            return word[:i] + word[i + 1:]
        if op < 0.85:
            return word[:i] + word[i] + word[i:]
        return word[:i] + self.pick("aeiou") + word[i + 1:]

    def render(self, parts, typos: bool) -> str:
        out = []
        for text, protected in parts:
            if typos and not protected:
                words = text.split(" ")
                idx = [i for i, w in enumerate(words) if len(w) >= 4 and w.isalpha() and w.lower() not in PROTECTED]
                if idx and self.chance(0.7):
                    i = self.pick(idx)
                    words[i] = self.typo(words[i])
                text = " ".join(words)
            out.append(text)
        return "".join(out)

    def clause(self, tool: str, plan: list[dict]):
        if tool in ("undo", "redo", "clear_plan"):
            return self.simple(tool)
        return {"add_change": self.add, "remove_change": self.remove, "move_change": self.move, "resize_change": self.resize, "update_change": self.update,
                "add_shock": self.add_shock, "remove_shock": self.remove_shock, "set_view": self.view, "none": self.none, "add_definite": self.add_definite_not_in_plan}[tool](plan)

    def example(self) -> dict:
        r = self.r
        weights = {"add_change": 38, "add_definite": 1.5, "move_change": 8, "resize_change": 9, "update_change": 8, "remove_change": 7, "add_shock": 6, "remove_shock": 4, "set_view": 7, "undo": 2, "redo": 1.5, "clear_plan": 2.5, "none": 8}
        tools, w = list(weights), list(weights.values())
        multi = self.chance(0.14)
        n = self.pick([2, 2, 2, 3]) if multi else 1
        chosen = r.choices([t for t in tools if not multi or t != "none"], [x for t, x in zip(tools, w) if not multi or t != "none"], k=n)
        needs_plan = any(t in ("update_change", "add_definite") for t in chosen)
        plan = self.plan(need=needs_plan or (any(t in ("move_change", "resize_change", "remove_change") for t in chosen) and self.chance(0.85)))
        if "add_definite" in chosen and len(plan) >= len(self.kinds):
            plan = plan[:3]
        typos = self.chance(0.2)
        texts, calls = [], []
        for i, t in enumerate(chosen):
            parts, c, starts_verb = self.clause(t, plan)
            text = self.render(parts, typos)
            if i == 0:
                texts.append(text)
            else:
                joiner = " and " if starts_verb and self.chance(0.25) else self.pick(JOINERS)
                texts.append(joiner + text)
            calls += c
            if i == 0 and not multi and starts_verb and self.chance(0.16):
                texts[0] = f"{self.pick(PREFIXES)}{self.pick([' ', ' ', ', '])}{texts[0]}"
        text = "".join(texts)
        if not multi and calls == [] and chosen[0] == "none":
            pass
        if self.chance(0.14) and not text.endswith("?"):
            text = f"{text}{self.pick([' ', ' ', ', '])}{self.pick(SUFFIXES)}"
        # Casing. Place and target arguments are lower case whatever the casing; a new name keeps
        # the casing it was typed in.
        mode = r.random()
        if mode < 0.3:
            text = text.lower()
        elif mode < 0.42:
            text = text[0].upper() + text[1:]
        elif mode < 0.46:
            text = text.upper()
        for c in calls:
            if "label" in c["args"]:
                lab = c["args"]["label"]
                c["args"]["label"] = lab.lower() if mode < 0.3 else lab.upper() if 0.42 <= mode < 0.46 else lab
        if self.chance(0.08) and text[-1].isalnum():
            text += self.pick([".", ".", "!"])
        if self.chance(0.03):
            text = text.replace(" ", "  ", 1)
        kind = "none" if not calls else "multi" if len(calls) > 1 else calls[0]["name"]
        return {"text": text, "changes": plan, "calls": calls, "type": kind, "typos": typos}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=6600, help="unique examples to keep (train + validation)")
    ap.add_argument("--val", type=int, default=600)
    ap.add_argument("--seed", type=int, default=20261129)
    a = ap.parse_args()

    vocab = load_vocab()
    header = prompt_header(vocab)
    test = load_eval()
    test_keys = {leak_key(c["text"]) for c in test}
    hard = load_hard()
    hard_keys = {leak_key(c["text"]) for c in hard} - {""}
    # A hard-test instruction must not appear inside a longer training text either ("double it then ...").
    holds_hard = lambda k: any(f" {h} " in f" {k} " for h in hard_keys)
    g = Gen(vocab, a.seed)

    seen: set[str] = set()
    rows, dropped_leak, dropped_hard, dropped_dup = [], 0, 0, 0
    while len(rows) < a.n:
        ex = g.example()
        k = leak_key(ex["text"])
        if k in test_keys:
            dropped_leak += 1
            continue
        if holds_hard(k):
            dropped_hard += 1
            continue
        if k in seen or not k:
            dropped_dup += 1
            continue
        seen.add(k)
        rows.append(ex)
    random.Random(a.seed + 1).shuffle(rows)
    val, train = rows[: a.val], rows[a.val:]

    def record(i: int, split: str, ex: dict) -> dict:
        user, model = user_turn(header, ex["text"], ex["changes"]), completion(ex["calls"])
        return {"id": f"{split}-{i:05d}", "type": ex["type"], "typos": ex.get("typos", False), "instruction": ex["text"], "changes": ex["changes"], "calls": ex["calls"],
                "messages": [{"role": "user", "content": user}, {"role": "assistant", "content": model}], "text": gemma_text(user, model)}

    DATA_DIR.mkdir(exist_ok=True)
    splits = {"train": train, "val": val, "test": [{"text": c["text"], "changes": c.get("changes", []), "calls": c["expect"], "type": "none" if not c["expect"] else "multi" if len(c["expect"]) > 1 else c["expect"][0]["name"]} for c in test]}
    for name, exs in splits.items():
        with open(DATA_DIR / f"{name}.jsonl", "w") as f:
            for i, ex in enumerate(exs):
                f.write(json.dumps(record(i, name, ex), ensure_ascii=False) + "\n")
    (HERE / "prompt_header.txt").write_text(header + "\n")

    # ---- Leak check, re-read from the files that were written ----
    read = lambda n: [json.loads(l) for l in open(DATA_DIR / f"{n}.jsonl")]
    tr, va = read("train"), read("val")
    tr_keys, va_keys = {leak_key(x["instruction"]) for x in tr}, {leak_key(x["instruction"]) for x in va}
    leaks = (tr_keys | va_keys) & test_keys
    overlap = tr_keys & va_keys
    hard_leaks = {h for h in hard_keys if any(f" {h} " in f" {k} " for k in tr_keys | va_keys)}
    print(f"train {len(tr)}  validation {len(va)}  test (held out) {len(test)}  hard test (held out) {len(hard)}")
    print(f"generation: {dropped_leak} candidates dropped for matching a test instruction, {dropped_hard} for holding a hard-test instruction, {dropped_dup} dropped as duplicates")
    print(f"LEAK CHECK: {len(leaks)} of {len(test_keys)} test instructions appear in train or validation (case, punctuation and spacing ignored)")
    print(f"LEAK CHECK: {len(hard_leaks)} of {len(hard_keys)} hard-test instructions appear in or inside a train or validation instruction")
    print(f"LEAK CHECK: {len(overlap)} validation instructions also appear in train")
    if leaks or hard_leaks or overlap:
        raise SystemExit("leak check failed")

    # ---- Dataset card ----
    def counts(exs, key):
        c = collections.Counter()
        for x in exs:
            if key == "type":
                c[x["type"]] += 1
            else:
                for call in x["calls"]:
                    c[call["name"]] += 1
        return c

    types = sorted(set(counts(tr, "type")) | set(counts(va, "type")) | {x["type"] for x in splits["test"]})
    tcount = lambda exs: collections.Counter(x["type"] for x in exs)
    callc = lambda exs: collections.Counter(c["name"] for x in exs for c in x["calls"])
    ttr, tva, tte = tcount(tr), tcount(va), tcount(splits["test"])
    ctr, cva, cte = callc(tr), callc(va), callc(splits["test"])
    kinds_tr = collections.Counter(c["args"]["kind"] for x in tr for c in x["calls"] if c["name"] == "add_change")
    argc = collections.Counter(f"{c['name']}.{k}" for x in tr for c in x["calls"] for k in c["args"])
    longest = max(len(x["text"]) for x in tr + va)
    card = f"""# Dataset card: plan-chat instruction to tool calls

Generated by `build_dataset.py` (seed {a.seed}). Regenerate with `.venv/bin/python build_dataset.py`; the same seed gives the same files.

## Files

| File | Rows | What it is |
|---|---|---|
| `data/train.jsonl` | {len(tr)} | Synthetic, for training |
| `data/val.jsonl` | {len(va)} | Synthetic, carved from the same generator, for model selection |
| `data/test.jsonl` | {len(test)} | The hand-labelled instructions in `web/data/next/chat_eval.json`, held out |

Each row has `instruction`, `changes` (the plan the instruction was typed against), `calls` (the expected tool calls), `messages` (user and assistant turns) and `text` (the same pair in Gemma chat-turn markup, without `<bos>`). The longest `text` is {longest} characters.

## Held-out rule

The {len(test)} instructions in `chat_eval.json` are the test set. No test instruction, nor a text that differs from one only by case, punctuation or spacing, may appear in train or validation. `build_dataset.py` drops such candidates while generating ({dropped_leak} were dropped in this run), then re-reads the written files and fails if any remain. Result of that check in this run: {len(leaks)} leaks; {len(overlap)} train/validation overlaps.

The test set was written to check the keyword reader, which reads all of it correctly, so it measures agreement with the existing conventions on plain phrasings. It does not measure robustness to typos or unusual wording; the validation split does, but validation is synthetic and shares the generator's conventions.

A second, harder held-out set of {len(hard)} hand-written instructions is in `data_hard/hard_test.jsonl` (see `data_hard/HARD_TEST_CARD.md`). It is never written into `data/`. No train or validation instruction may equal one of its texts or contain one as a run of whole words; {dropped_hard} candidates were dropped for that in this run, and the re-read check found {len(hard_leaks)}.

## How it was generated

- Tools and arguments: the {len(TOOL_ARGS)} tools declared in `web/lib/next/chat.ts`. `extendByM` on `resize_change` is not in the Gemini declarations, but `normaliseCall` accepts it and the labelled set expects it, so it is kept.
- Change kinds, their synonyms and the event words: exported from `chat.ts` by `tools/export_vocab.ts` into `vocab.json`. Template phrases use those synonyms.
- Place names: real station, bus stop and building names from `web/data` ({g.place_counts['stations']} stations, {g.place_counts['busStops']} bus stops, {g.place_counts['buildings']} buildings after dropping names with characters or words that would make the label ambiguous, such as "to", "and" or a full stop).
- Variation: verb and noun synonyms; place first, year first or no verb; lower, sentence and upper case; typos in verbs and kind words (about one instruction in five; never inside a place name, a target or a new name); polite and Singlish openers and closers (please, can help me, lah, leh, can or not?); two or three edits joined by "then", ";", "and"; counts that are not lengths ("3 bus stops").
- Not an edit: greetings, questions about cost and results (including ones that name a change, an event or a place), and unrelated requests. These have an empty call list.

## Label conventions (the same ones the labelled set uses)

- `where`, `from`, `to`, `target`, `lookAt` are the words from the instruction in lower case, without the preposition, the year or the length. Code resolves them to real places and changes.
- "here", "on this building", "on the roof" give `where: "selected"`.
- A new name (`label`) keeps the casing it was typed in.
- Two kinds in one object ("solar canopy with ev charging"): `kind` is the one listed first in `chat.ts`, the other goes in `also`.
- `shape: "zone"` when the instruction says zone, area, district, precinct or neighbourhood and the kind is not a single site.
- Lengths are metres. "twice" is `factor: 2`, "half" 0.5, "20% longer" 1.2, plain "longer" 1.5, plain "shorter" 0.67, "by 200 m" is `extendByM` (negative when shortening).
- Moving by a distance: north and east are positive `northM` / `eastM`; south and west negative.
- "build the bus stop in 2028" is `update_change` when the plan has a bus stop and `add_change` when it does not.
- A count has no argument in the tool schema, so "add 3 bus stops" is one `add_change`.

## Sizes

Instructions by type (one call of that tool, several calls, or none):

| Type | Train | Validation | Test |
|---|---|---|---|
""" + "".join(f"| {t} | {ttr[t]} | {tva[t]} | {tte[t]} |\n" for t in types) + f"""
Tool calls (an instruction with several edits counts once per call):

| Tool | Train | Validation | Test |
|---|---|---|---|
""" + "".join(f"| {t} | {ctr[t]} | {cva[t]} | {cte[t]} |\n" for t in TOOL_ARGS) + f"""
`add_change` calls in train by kind: {", ".join(f"{k} {kinds_tr[k]}" for k in vocab['addableKinds'])}.

Arguments in train: {", ".join(f"{k} {v}" for k, v in sorted(argc.items()))}.

Train instructions with typos: {sum(x['typos'] for x in tr)}. Validation: {sum(x['typos'] for x in va)}.

## Prompt

Every user turn is the fixed header in `prompt_header.txt`, then `Plan: ...` (the changes in the plan, or `empty`), then `Instruction: ...`. The model turn is a compact JSON list of calls and nothing else. Inference must send the same header.

## Limits

- Synthetic text is narrower than what people type. Expect a fine-tuned model to need real instructions added later.
- Typos never touch place names, so the model is not taught to correct a misspelt place; the app's place finder reports those.
- English with light Singlish only.
"""
    (HERE / "DATASET_CARD.md").write_text(card)
    print("by type (train):", dict(sorted(ttr.items())))
    print("wrote data/train.jsonl, data/val.jsonl, data/test.jsonl, prompt_header.txt, DATASET_CARD.md")


if __name__ == "__main__":
    main()
