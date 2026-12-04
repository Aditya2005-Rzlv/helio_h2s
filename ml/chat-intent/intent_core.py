"""The classic baseline's predictor, in plain Python with no dependencies.

It reads the exported model file (web/data/next/intent_baseline.json) and is mirrored
line for line by web/lib/next/intentBaseline.ts, so the two give the same calls.

How an instruction is read:
  1. split into clauses ("then", ";", "and" + a verb);
  2. each clause -> TF-IDF features (word 1-2 grams, character 2-4 grams, a few plan features)
     -> linear models choose the tool, and for the tools that need it the change kind and event;
  3. rules fill the remaining arguments (places, target, year, length, factor) from the words.
"""
from __future__ import annotations

import math
import re

# ---- Word lists used by the rules. Exported inside the model file so TypeScript shares them. ----
RULES = {
    "lead": ["please", "pls", "plz", "can you", "could you", "can help me", "help me", "eh", "hey", "ok now", "ok", "okay", "can", "let's", "lets", "boss", "now", "actually", "hmm", "oops"],
    "trail": ["please", "pls", "plz", "lah", "leh", "lor", "thanks", "thank you", "tq", "ah", "hor", "sia", "can or not", "can", "ok", "okay"],
    "units": "km|kilometres?|kilometers?|metres?|meters?|m",
    "wherePreps": ["in front of", "on top of", "next to", "close to", "near", "at", "beside", "outside", "by", "around", "along", "behind", "opposite", "on", "over", "in"],
    "selected": ["here", "on this building", "on that building", "on the selected building", "at the selected building", "on the roof"],
    "yearLead": ["opening in", "opens in", "built in", "starting in", "start in", "opening", "starting", "built", "in", "by", "from", "for", "year"],
    "movePreps": ["over to", "closer to", "next to", "towards", "outside", "beside", "near", "to", "by"],
    "removeVerbs": ["get rid of", "take out", "take away", "remove", "delete", "drop", "scrap", "erase", "ditch", "bin", "cancel"],
    "moveVerbs": ["relocate", "move", "shift", "nudge", "bring", "push", "put"],
    "resizeVerbs": ["lengthen", "shorten", "stretch", "enlarge", "extend", "expand", "shrink", "resize", "double", "triple", "reduce", "halve", "make", "grow", "cut"],
    "shrinkVerbs": ["shorten", "shrink", "cut", "reduce"],
    "growBare": ["extend", "lengthen", "stretch", "grow", "enlarge", "expand"],
    "shrinkBare": ["shorten", "shrink"],
    "renameVerbs": ["change the name of", "rename", "relabel"],
    "timingVerbs": ["bring forward", "push back", "reschedule", "postpone", "schedule", "complete", "delay", "defer", "start", "build", "open", "move", "push"],
    "timingPreps": ["forward to", "back to", "until", "till", "to", "in", "by", "for"],
    "viewVerbs": ["set the clock to", "set the year to", "move the clock to", "fast forward to", "zoom in on", "take me to", "what about", "where is", "focus on", "show me", "look at", "zoom to", "jump to", "skip to", "fly to", "pan to", "go to", "show", "find"],
    "splitVerbs": ["add", "put", "build", "plant", "install", "create", "draw", "place", "construct", "set", "lay", "introduce", "make", "remove", "delete", "get", "drop", "scrap", "take", "erase", "ditch", "bin",
                   "move", "shift", "relocate", "nudge", "bring", "push", "rename", "relabel", "change", "delay", "postpone", "reschedule", "defer", "open", "start", "schedule", "complete", "extend", "lengthen",
                   "shorten", "stretch", "shrink", "grow", "resize", "double", "halve", "cut", "reduce", "undo", "redo", "clear", "reset", "wipe", "go", "jump", "show", "skip", "fast", "look", "fly", "zoom",
                   "find", "focus", "pan", "test", "simulate", "throw", "model", "try", "run", "stress", "turn", "cancel", "stop", "switch", "revert"],
    "zoneWords": "zone|area|district|neighbourhood|neighborhood|precinct",
    "determiners": "the|my|that|this",
    "notExisting": ["a", "an", "some", "more", "new", "another"],
}

YEAR_SRC = r"(?<![0-9a-z])(20[2-4]\d)(?![0-9a-z])"


def _alt(words) -> str:
    return "|".join(re.escape(w).replace(r"\ ", " ") for w in words)


def _num(x: float):
    x = round(x, 6)
    return int(x) if float(x).is_integer() else x


def norm_alnum(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", s.lower())).strip()


def feature_text(low: str) -> list[str]:
    """Tokens the features are built from: years and numbers become placeholders."""
    t = re.sub(YEAR_SRC, " yearnum ", low)
    t = re.sub(r"\d+(?:\.\d+)?", " num ", t)
    t = t.replace("%", " pct ")
    t = re.sub(r"[^a-z]+", " ", t).strip()
    return t.split(" ") if t else []


def ngrams(tokens: list[str], extra: list[str]) -> dict[str, int]:
    """Feature counts: word unigrams and bigrams, character 2-4 grams within padded words, and
    the plan features."""
    c: dict[str, int] = {}

    def add(k: str) -> None:
        c[k] = c.get(k, 0) + 1

    for i, w in enumerate(tokens):
        add(w)
        if i + 1 < len(tokens):
            add(w + " " + tokens[i + 1])
        p = " " + w + " "
        for n in (2, 3, 4):
            for j in range(0, len(p) - n + 1):
                add("#" + p[j:j + n])
    for e in extra:
        add(e)
    return c


class Predictor:
    def __init__(self, model: dict):
        self.m = model
        r = model["rules"]
        self.r = r
        u = r["units"]
        self.models = {}
        for name, md in model["models"].items():
            self.models[name] = {"classes": md["classes"], "index": {f: i for i, f in enumerate(md["features"])}, "idf": md["idf"], "w": md["weights"], "b": md["bias"], "scale": md["scale"]}
        self.kind_res = [(k, [re.compile(r"(?<![a-z])" + re.sub(r"[-\s]", r"[-\\s]?", w) + r"s?(?![a-z])") for w in words]) for k, words in model["kindWords"]]
        self.caps = set(model["kindCaps"])
        self.shape = model["defaultShape"]
        self.re_year = re.compile(YEAR_SRC)
        self.re_split = re.compile(r"\s*(?:;|\.\s+|,?\s*\band then\b|,?\s*\bthen\b|,?\s*\bafter that\b|,?\s+and\s+(?=(?:also\s+)?(?:" + _alt(r["splitVerbs"]) + r")\b))\s*", re.I)
        self.re_lead = re.compile(r"^(?:(?:" + _alt(r["lead"]) + r")[\s,]+)+")
        self.re_trail_p = re.compile(r"[\s,.!?]+$")
        self.re_trail_w = re.compile(r"(?:^|[\s,]+)(?:" + _alt(r["trail"]) + r")$")
        self.re_year_phrase = re.compile(r"(?:^|\s+)(?:(?:" + _alt(r["yearLead"]) + r")\s+)?20[2-4]\d(?![0-9a-z])\s*,?")
        self.re_len = re.compile(r"(\d+(?:\.\d+)?)\s*(" + u + r")(?![a-z0-9])")
        self.re_len_phrase = re.compile(r"(?:\s+(?:that is|about|around|of))?\s*\d+(?:\.\d+)?\s*(?:" + u + r")(?![a-z0-9])(?:\s+(?:long|in length|of)(?![a-z]))?")
        self.re_fromto = re.compile(r"(?:^|\s)(?:from|between)\s+(.+?)\s+(?:to|and)\s+(.+?)(?:\s*,|$)")
        self.re_selected = re.compile(r"(?:^|\s)(?:" + _alt(r["selected"]) + r")(?=\s|,|$)")
        self.re_where = re.compile(r"(?:^|\s)(?:" + _alt(r["wherePreps"]) + r")\s+(.+?)(?:\s*,|$)")
        self.re_zone = re.compile(r"(?<![a-z])(?:" + r["zoneWords"] + r")(?![a-z])")
        self.re_det = re.compile(r"(?<![a-z])(?:" + r["determiners"] + r")(?![a-z])")
        verb = lambda key: re.compile(r"(?:^|\s)(" + _alt(r[key]) + r")\s+(.+)$")
        self.re_remove, self.re_move, self.re_resize, self.re_timing, self.re_view = verb("removeVerbs"), verb("moveVerbs"), verb("resizeVerbs"), verb("timingVerbs"), verb("viewVerbs")
        self.re_view_bare = re.compile(r"(?:^|\s)(" + _alt(r["viewVerbs"]) + r")$")
        self.re_rename = re.compile(r"(?:^|\s)(?:" + _alt(r["renameVerbs"]) + r")\s+(.+?)\s+(?:to|as)\s+(.+)$")
        self.re_move_dist = re.compile(r"^(.+?)\s+(\d+(?:\.\d+)?)\s*(" + u + r")\s+(?:to the |further |more )?(north|south|east|west)$")
        self.re_move_dist2 = re.compile(r"^(.+?)\s+(north|south|east|west)\s+by\s+(\d+(?:\.\d+)?)\s*(" + u + r")$")
        self.re_move_to = re.compile(r"^(.+?)\s+(?:" + _alt(r["movePreps"]) + r")\s+(.+)$")
        self.re_resize_cut = re.compile(r"\s+(?:to|by|in half|twice|double|half|as|a bit|slightly|much|longer|shorter|bigger|smaller|larger|long)(?![a-z])|\s+\d")
        self.re_timing_cut = re.compile(r"\s+(?:" + _alt(r["timingPreps"]) + r")\s+20[2-4]\d(?![0-9a-z])")
        self.re_times = re.compile(r"(\d+(?:\.\d+)?)\s*(?:times|x)(?![a-z])")
        self.re_pct = re.compile(r"(\d+(?:\.\d+)?)\s*%\s*(longer|bigger|larger|shorter|smaller)")
        self.re_view_year = re.compile(r"(?:^|\s+)(?:(?:in|at)\s+)?20[2-4]\d(?![0-9a-z])")

    # ---- gazetteer ----
    def kinds_in_text(self, text: str) -> list[str]:
        """Port of kindsInText in chat.ts: most specific phrase first; matched words are consumed."""
        t = " " + norm_alnum(text) + " "
        out: list[str] = []
        for kind, res in self.kind_res:
            for rx in res:
                if rx.search(t):
                    if kind not in out:
                        out.append(kind)
                    t = rx.sub(" ", t, count=1)
        return out

    # ---- linear models ----
    def classify(self, name: str, counts: dict[str, int]) -> tuple[str, float]:
        """Best class and its probability (softmax over the linear scores)."""
        md = self.models[name]
        idx, idf = md["index"], md["idf"]
        vals: list[tuple[int, float]] = []
        for f in sorted(counts):  # fixed order so the sums are reproducible
            i = idx.get(f)
            if i is not None:
                vals.append((i, (1.0 + math.log(counts[f])) * idf[i]))
        norm = math.sqrt(sum(v * v for _, v in vals)) or 1.0
        best, best_s = 0, -math.inf
        scores = []
        for c in range(len(md["classes"])):
            w = md["w"][c]
            s = 0.0
            for i, v in vals:
                s += w[i] * v
            s = md["b"][c] + s / (norm * md["scale"])
            scores.append(s)
            if s > best_s:
                best, best_s = c, s
        return md["classes"][best], 1.0 / sum(math.exp(x - best_s) for x in scores)

    def plan_features(self, s: str, tokens: list[str], changes: list[dict]) -> list[str]:
        """Does the clause point at something already in the plan ("the bus stop")?"""
        det = bool(self.re_det.search(s))
        hit = False
        if changes:
            padded = " " + norm_alnum(s) + " "
            for c in changes:
                lab = norm_alnum(str(c.get("label", "")))
                i = padded.find(" " + lab + " ") if lab else -1
                if i >= 0:
                    before = padded[:i].split(" ")
                    if not before or before[-1] not in self.r["notExisting"]:
                        hit = True
            if not hit and det:
                kinds = self.kinds_in_text(s)
                plan_kinds = {str(c.get("kind", "")) for c in changes}
                hit = any(k in plan_kinds for k in kinds)
        tag = "zzplanhit" if hit else "zzplanmiss" if det else "zzplannone"
        first = tokens[0] if tokens else ""
        return [tag, tag + "|" + first, tag + "|" + ("year" if "yearnum" in tokens else "noyear")]

    # ---- clause handling ----
    def split(self, text: str) -> list[str]:
        text = re.sub(r"\s+", " ", re.sub(r"[“”\"]", "", text)).strip()
        return [c for c in (p.strip() for p in self.re_split.split(text)) if c]

    def strip(self, raw: str) -> tuple[str, str]:
        """Drop polite openers and closers. Returns (lower-case text, same span in typed case)."""
        low = raw.lower()
        if len(low) != len(raw):
            raw = low
        a, b = 0, len(low)
        while True:
            seg = low[a:b]
            m = self.re_trail_p.search(seg)
            if m:
                b = a + m.start()
                continue
            m = self.re_trail_w.search(seg)
            if m and m.start() > 0:
                b = a + m.start()
                continue
            m = self.re_lead.match(seg)
            if m and m.end() < len(seg):
                a += m.end()
                continue
            break
        return low[a:b], raw[a:b]

    def features(self, clause: str, changes: list[dict]) -> dict[str, int]:
        low = clause.lower()
        tokens = feature_text(low)
        return ngrams(tokens, self.plan_features(low, tokens, changes))

    def predict_clause(self, clause: str, changes: list[dict]) -> tuple[dict | None, float]:
        counts = self.features(clause, changes)
        tool, conf = self.classify("tool", counts)
        if tool == "none":
            return None, conf
        s, raw = self.strip(clause)
        ym = self.re_year.search(s)
        year = int(ym.group(1)) if ym else None
        args: dict = {}

        if tool == "add_change":
            kind, kc = self.classify("kind", counts)
            conf = min(conf, kc)
            t = self.re_year_phrase.sub(" ", s, count=1).strip() if year is not None else s
            lm = self.re_len.search(t)
            length = None
            if lm:
                length = float(lm.group(1)) * (1000 if lm.group(2).startswith("k") else 1)
                t = re.sub(r"\s+", " ", self.re_len_phrase.sub(" ", t, count=1)).strip()
            place: dict = {}
            rest = t
            m = self.re_fromto.search(t)
            if m:
                place = {"from": m.group(1).strip(), "to": m.group(2).strip()}
                rest = t[:m.start()] + " " + t[m.end():]
            else:
                m = self.re_selected.search(t)
                if m:
                    place = {"where": "selected"}
                    rest = t[:m.start()] + " " + t[m.end():]
                else:
                    m = self.re_where.search(t)
                    if m and m.group(1).strip():
                        place = {"where": m.group(1).strip()}
                        rest = t[:m.start()] + " " + t[m.end():]
            found = [k for k in self.kinds_in_text(rest) if k in self.caps]
            also: list[str] = []
            if kind in self.caps and len(found) >= 2:
                kind, also = found[0], found[1:]
            args["kind"] = kind
            if also:
                args["also"] = also
            args.update({k: v for k, v in place.items() if k == "where"})
            args.update({k: v for k, v in place.items() if k != "where"})
            if self.re_zone.search(rest) and self.shape.get(kind, "point") != "point":
                args["shape"] = "zone"
            if length is not None and "from" not in place:
                args["lengthM"] = _num(length)
            if year is not None:
                args["builtYear"] = year

        elif tool == "remove_change":
            m = self.re_remove.search(s)
            args["target"] = (m.group(2) if m else self.after_first_word(s)).strip()

        elif tool == "move_change":
            m = self.re_move.search(s)
            rest = (m.group(2) if m else self.after_first_word(s)).strip()
            d = self.re_move_dist.match(rest)
            d2 = None if d else self.re_move_dist2.match(rest)
            if d or d2:
                target, n, unit, way = (d.group(1), d.group(2), d.group(3), d.group(4)) if d else (d2.group(1), d2.group(3), d2.group(4), d2.group(2))
                dist = float(n) * (1000 if unit.startswith("k") else 1)
                args["target"] = target.strip()
                if way in ("north", "south"):
                    args["northM"] = _num(dist if way == "north" else -dist)
                else:
                    args["eastM"] = _num(dist if way == "east" else -dist)
            else:
                mt = self.re_move_to.match(rest)
                if mt:
                    args["target"], args["to"] = mt.group(1).strip(), mt.group(2).strip()
                else:
                    args["target"] = rest

        elif tool == "resize_change":
            m = self.re_resize.search(s)
            verb = m.group(1) if m else ""
            rest = (m.group(2) if m else self.after_first_word(s)).strip()
            rest = re.sub(r"^(?:the length of|the size of)\s+", "", rest)
            cut = self.re_resize_cut.search(rest)
            args["target"] = (rest[:cut.start()] if cut else rest).strip() or "it"
            times, pct, lm = self.re_times.search(s), self.re_pct.search(s), self.re_len.search(s)
            has = lambda rx: bool(re.search(r"(?<![a-z])(?:" + rx + r")(?![a-z])", s))
            if times:
                args["factor"] = _num(float(times.group(1)))
            elif has("twice|double"):
                args["factor"] = 2
            elif has("triple"):
                args["factor"] = 3
            elif has("half|halve"):
                args["factor"] = 0.5
            elif pct:
                p = float(pct.group(1)) / 100
                args["factor"] = _num(1 + p if pct.group(2) in ("longer", "bigger", "larger") else 1 - p)
            elif lm and has("by"):
                dist = float(lm.group(1)) * (1000 if lm.group(2).startswith("k") else 1)
                args["extendByM"] = _num(-dist if verb in self.r["shrinkVerbs"] else dist)
            elif lm:
                args["lengthM"] = _num(float(lm.group(1)) * (1000 if lm.group(2).startswith("k") else 1))
            elif has("longer|bigger|larger"):
                args["factor"] = 1.5
            elif has("shorter|smaller"):
                args["factor"] = 0.67
            elif verb in self.r["growBare"]:
                args["factor"] = 1.5
            elif verb in self.r["shrinkBare"]:
                args["factor"] = 0.67

        elif tool == "update_change":
            m = self.re_rename.search(s)
            if m:
                args["target"] = m.group(1).strip()
                args["label"] = raw[len(raw) - len(m.group(2)):].strip()
            else:
                m = self.re_timing.search(s)
                rest = (m.group(2) if m else self.after_first_word(s)).strip()
                cut = self.re_timing_cut.search(rest)
                args["target"] = (rest[:cut.start()] if cut else self.re_view_year.sub("", rest, count=1)).strip() or "it"
                if year is not None:
                    args["builtYear"] = year

        elif tool in ("add_shock", "remove_shock"):
            args["type"], sc = self.classify("shock", counts)
            conf = min(conf, sc)
            if tool == "add_shock" and year is not None:
                args["startYear"] = year

        elif tool == "set_view":
            m = self.re_view.search(s)
            if m:
                rest = m.group(2)
            elif self.re_view_bare.search(s):
                rest = ""
            else:
                rest = self.after_first_word(s)
            rest = self.re_view_year.sub("", rest, count=1).strip()
            if year is not None:
                args["year"] = year
            if rest:
                args["lookAt"] = rest

        return {"name": tool, "args": args}, conf

    @staticmethod
    def after_first_word(s: str) -> str:
        i = s.find(" ")
        return s[i + 1:] if i >= 0 else ""

    def predict_with_confidence(self, text: str, changes: list[dict] | None = None) -> tuple[list[dict], float]:
        """Calls plus the lowest model probability over the clauses (1.0 for empty text)."""
        out, conf = [], 1.0
        for clause in self.split(text)[:8]:
            call, c = self.predict_clause(clause, changes or [])
            conf = min(conf, c)
            if call:
                out.append(call)
        return out, conf

    def predict(self, text: str, changes: list[dict] | None = None) -> list[dict]:
        return self.predict_with_confidence(text, changes)[0]
