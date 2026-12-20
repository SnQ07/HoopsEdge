import importlib
import io
import math
import re
import threading
import time
import unicodedata
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone, tzinfo
from email.utils import parsedate_to_datetime
from flask import Flask, jsonify, request, send_from_directory
import requests

from nba_api.stats.static import players, teams
from nba_api.stats.endpoints import (
    playergamelog,
    leaguedashteamstats,
    leaguedashplayerstats,
    leaguegamelog,
    leaguehustlestatsplayer,
    leaguehustlestatsteam,
    leaguedashptdefend,
)

try:
    from nba_api.stats.endpoints import leagueseasonmatchups
except ImportError:
    leagueseasonmatchups = None

app = Flask(__name__, static_folder=".")
PHT = timezone(timedelta(hours=8))


class USEasternFallbackTZ(tzinfo):
    """DST-aware US Eastern Time fallback when system tzdata is unavailable."""

    def _dst_bounds(self, year):
        mar1 = datetime(year, 3, 1)
        dst_start = datetime(year, 3, 1 + ((6 - mar1.weekday()) % 7) + 7, 2, 0)
        nov1 = datetime(year, 11, 1)
        dst_end = datetime(year, 11, 1 + ((6 - nov1.weekday()) % 7), 2, 0)
        return dst_start, dst_end

    def dst(self, dt):
        if dt is None:
            return timedelta(0)
        naive = dt.replace(tzinfo=None)
        start, end = self._dst_bounds(naive.year)
        return timedelta(hours=1) if start <= naive < end else timedelta(0)

    def utcoffset(self, dt):
        return timedelta(hours=-5) + self.dst(dt)

    def tzname(self, dt):
        return "EDT" if self.dst(dt) else "EST"


try:
    from zoneinfo import ZoneInfo

    US_ET = ZoneInfo("America/New_York")
    datetime.now(US_ET)
except Exception:
    US_ET = USEasternFallbackTZ()

_LOCKS = {
    k: threading.Lock()
    for k in (
        "team_stats", "player_stats", "injuries", "news", "official_inj",
        "espn", "matchups", "player_logs", "player_appearances", "hist_pdf", "espn_summary",
    )
}
CACHE = {
    "team_stats": {"time": 0, "ttl": 600, "data": None},
    "player_stats": {"time": 0, "ttl": 600, "data": None},
    "injuries": {"time": 0, "data": None},
    "news": {"time": 0, "data": None},
    "official_inj": {"time": 0, "data": None},
    "player_appearances": {"time": 0, "data": None},
    "hist_pdf": {},
    "espn_summary": {},
    "espn_by_date": {},
    "matchups": {},
    "player_logs": {},
}
CACHE_TTL, DEGRADED_TTL, NEWS_TTL, LIVE_TTL = 600, 60, 300, 90

TEAM_GEO = {
    "BOS": (-5, 0.0), "BKN": (-5, 0.0), "NYK": (-5, 0.0), "PHI": (-5, 0.0), "TOR": (-5, 0.0),
    "CLE": (-5, 0.0), "DET": (-5, 0.0), "IND": (-5, 0.0), "ATL": (-5, 0.0), "CHA": (-5, 0.0),
    "MIA": (-5, 0.0), "ORL": (-5, 0.0), "WAS": (-5, 0.0),
    "CHI": (-6, 0.0), "MIL": (-6, 0.0), "MIN": (-6, 0.0), "DAL": (-6, 0.0), "HOU": (-6, 0.0),
    "MEM": (-6, 0.0), "NOP": (-6, 0.0), "SAS": (-6, 0.0), "OKC": (-6, 0.0),
    "DEN": (-7, 1.1), "UTA": (-7, 0.65), "PHX": (-7, 0.0),
    "GSW": (-8, 0.0), "LAC": (-8, 0.0), "LAL": (-8, 0.0), "POR": (-8, 0.0), "SAC": (-8, 0.0),
}

ESPN_TO_NBA_ABBR = {
    "GS": "GSW",
    "NY": "NYK",
    "SA": "SAS",
    "NO": "NOP",
    "UTAH": "UTA",
    "WSH": "WAS",
}

PLAYER_ALIASES = {
    "lu dort": "luguentz dort",
    "nic claxton": "nicolas claxton", "herb jones": "herbert jones",
    "alex sarr": "alexandre sarr", "bub carrington": "carlton carrington",
    "ron holland": "ronald holland", "cam thomas": "cameron thomas",
    "gg jackson": "gregory jackson", "trey murphy": "trey murphy iii",
    "kelly oubre": "kelly oubre jr", "jaren jackson": "jaren jackson jr",
    "gary trent": "gary trent jr", "jabari smith": "jabari smith jr",
    "tim hardaway": "tim hardaway jr", "larry nance": "larry nance jr",
    "wendell carter": "wendell carter jr", "michael porter": "michael porter jr",
    "kevin porter": "kevin porter jr", "dereck lively": "dereck lively ii",
    "gary payton": "gary payton ii", "marcus morris": "marcus morris sr",
    "kenyon martin": "kenyon martin jr", "scotty pippen": "scotty pippen jr",
}
SUFFIX_TOKENS = {"jr", "sr", "ii", "iii", "iv", "v"}


def get_current_nba_season():
    now = datetime.now(US_ET)
    return f"{now.year}-{str(now.year + 1)[-2:]}" if now.month >= 10 else f"{now.year - 1}-{str(now.year)[-2:]}"


def get_prev_nba_season(season):
    start_yr = int(season.split("-")[0])
    return f"{start_yr - 1}-{str(start_yr)[-2:]}"


def parse_iso_utc(date_str):
    if not date_str:
        return None
    s = str(date_str).strip()
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    try:
        return datetime.strptime(s[:16], "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc)
    except Exception:
        pass
    try:
        dt = parsedate_to_datetime(s)
        if dt:
            return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    return None


def format_pht_time(iso_str):
    dt = parse_iso_utc(iso_str)
    if not dt:
        return ""
    pht_dt = dt.astimezone(PHT)
    hour = pht_dt.strftime("%I").lstrip("0") or "12"
    return pht_dt.strftime(f"%b %d, {hour}:%M %p PHT")


def normalize_name(name):
    if not name:
        return ""
    ascii_str = unicodedata.normalize("NFKD", str(name)).encode("ascii", "ignore").decode("ascii")
    return " ".join(ascii_str.lower().replace(".", "").replace("'", "").replace("-", " ").split())


def strip_suffix(norm_name):
    return " ".join(p for p in norm_name.split() if p not in SUFFIX_TOKENS)


def _canonical_norm(name):
    norm = normalize_name(name)
    return PLAYER_ALIASES.get(norm, norm)


def parse_game_date(date_str):
    if not date_str:
        return None
    for fmt in ("%b %d, %Y", "%Y-%m-%d", "%m/%d/%Y"):
        try:
            return datetime.strptime(str(date_str).strip().title(), fmt).date()
        except Exception:
            continue
    return None


def parse_minutes(val):
    if isinstance(val, (int, float)):
        return float(val)
    if isinstance(val, str) and ":" in val:
        try:
            p = val.split(":")
            return float(p[0]) + float(p[1]) / 60.0
        except Exception:
            return 0.0
    try:
        return float(val)
    except Exception:
        return 0.0


def parse_american_odds(val):
    if val is None or val == "":
        return None
    s = str(val).strip().upper()
    if s in ("EVEN", "EV", "PK", "PICK"):
        return 100
    try:
        num = int(round(float(s.replace("+", ""))))
        return None if num == 0 else num
    except Exception:
        return None


def is_valid_american_odds(val):
    return val is not None and (val <= -100 or val >= 100)


def prob_to_fair_odds(prob_pct):
    p = max(1.0, min(99.0, float(prob_pct)))
    return int(round(-((p / (100.0 - p)) * 100.0))) if p >= 50.0 else int(round(((100.0 - p) / p) * 100.0))


def normal_cdf(x, mean, std):
    if std <= 0:
        return 1.0 if x < mean else 0.0
    return 0.5 * (1.0 + math.erf((x - mean) / (std * math.sqrt(2.0))))


def poisson_cdf(k_max, lam):
    if lam <= 0 or k_max < 0:
        return 1.0 if k_max >= 0 else 0.0
    term = math.exp(-lam)
    cdf = term
    for k in range(1, k_max + 1):
        term *= lam / k
        cdf += term
    return min(max(cdf, 0.0), 1.0)


def poisson_over_prob(line, lam):
    if lam <= 0:
        return 0.0
    k_max = int(math.floor(line))
    if k_max < 0:
        return 100.0
    return max(0.0, min(100.0, (1.0 - poisson_cdf(k_max, lam)) * 100.0))


def poisson_under_prob(line, lam):
    if lam <= 0:
        return 100.0
    is_int = float(line).is_integer()
    k_max = int(round(line)) - 1 if is_int else int(math.floor(line))
    if k_max < 0:
        return 0.0
    return max(0.0, min(100.0, poisson_cdf(k_max, lam) * 100.0))


def calc_implied_prob(american_odds):
    o = float(american_odds)
    return ((-o) / (-o + 100.0)) * 100.0 if o < 0 else (100.0 / (o + 100.0)) * 100.0


def first_dataset(endpoint_obj):
    d = endpoint_obj.get_normalized_dict()
    return next(iter(d.values()), []) if d else []


def lookup_player_meta(name, bundle):
    if not name or not bundle:
        return {}
    by_norm, by_nosuf = bundle.get("by_norm", {}), bundle.get("by_nosuf", {})
    norm = normalize_name(name)
    alias = PLAYER_ALIASES.get(norm)
    for key, store in ((norm, by_norm), (alias, by_norm), (strip_suffix(norm), by_nosuf), (strip_suffix(alias) if alias else None, by_nosuf)):
        if key and key in store:
            return store[key]
    return {}


def fetch_all_player_stats():
    with _LOCKS["player_stats"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["player_stats"]["data"]
        cached_ttl = CACHE["player_stats"].get("ttl", CACHE_TTL)
        if cached and (now_ts - CACHE["player_stats"]["time"] < cached_ttl):
            return cached

        season = get_current_nba_season()
        try:
            rows = first_dataset(leaguedashplayerstats.LeagueDashPlayerStats(season=season, per_mode_detailed="PerGame", timeout=20))
        except Exception:
            if cached:
                return cached
            raise

        degraded = False

        def _safe_map(fn, key_fn):
            nonlocal degraded
            try:
                time.sleep(0.15)
                return {key_fn(r): r for r in first_dataset(fn()) if key_fn(r)}
            except Exception:
                degraded = True
                return {}

        l10_map = _safe_map(
            lambda: leaguedashplayerstats.LeagueDashPlayerStats(season=season, last_n_games=10, per_mode_detailed="PerGame", timeout=15),
            lambda r: r.get("PLAYER_ID"),
        )
        adv_map = _safe_map(
            lambda: leaguedashplayerstats.LeagueDashPlayerStats(season=season, measure_type_detailed_defense="Advanced", per_mode_detailed="PerGame", timeout=15),
            lambda r: r.get("PLAYER_ID"),
        )
        hustle_map = _safe_map(
            lambda: leaguehustlestatsplayer.LeagueHustleStatsPlayer(season=season, per_mode_time="PerGame", timeout=15),
            lambda r: r.get("PLAYER_ID"),
        )
        rim_def_map = _safe_map(
            lambda: leaguedashptdefend.LeagueDashPtDefend(season=season, defense_category="Less Than 6Ft", per_mode_simple="PerGame", timeout=15),
            lambda r: r.get("CLOSE_DEF_PERSON_ID") or r.get("PLAYER_ID"),
        )

        by_id, by_norm, by_nosuf = {}, {}, {}
        for r in rows:
            pid = r["PLAYER_ID"]
            l10, adv, hus, rim = l10_map.get(pid, {}), adv_map.get(pid, {}), hustle_map.get(pid, {}), rim_def_map.get(pid, {})

            gp = int(r.get("GP", 0) or 0)
            l10_gp = int(l10.get("GP", 0) or 0)
            l10_w = min(l10_gp / 10.0, 1.0) * 0.35

            def _blend(col):
                s_val = float(r.get(col, 0) or 0)
                l_val = float(l10.get(col, s_val) or s_val)
                return (s_val * (1.0 - l10_w)) + (l_val * l10_w)

            ppg, rpg, apg = _blend("PTS"), _blend("REB"), _blend("AST")
            stl, blk, fg3m = _blend("STL"), _blend("BLK"), _blend("FG3M")
            mpg = _blend("MIN")
            pm = float(r.get("PLUS_MINUS", 0) or 0)

            net_rtg = float(adv.get("NET_RATING", pm) or 0)
            usg = float(adv.get("USG_PCT", 0.18) or 0.18)
            pie = float(adv.get("PIE", 0.08) or 0.08)
            ts_pct = float(adv.get("TS_PCT", 0.56) or 0.56)

            deflections = float(hus.get("DEFLECTIONS", 0) or 0)
            contested = float(hus.get("CONTESTED_SHOTS", 0) or 0)
            charges = float(hus.get("CHARGES_DRAWN", 0) or 0)
            loose_balls = float(hus.get("LOOSE_BALLS_RECOVERED", 0) or 0)

            rim_d_fga = float(rim.get("D_FGA", 0) or 0)
            rim_pct_pm = float(rim.get("PCT_PLUSMINUS", 0) or 0)
            rim_deterrence = min((-rim_pct_pm * 100.0) * min(rim_d_fga / 5.0, 1.4) * 0.32, 4.5) if (rim_d_fga >= 2.0 and rim_pct_pm < 0) else 0.0

            def_score = (stl * 1.35) + (blk * 1.25) + (deflections * 0.70) + (contested * 0.25) + (charges * 1.0) + (loose_balls * 0.35) + rim_deterrence
            ts_bonus = max(min((ts_pct - 0.56) * 20.0, 2.5), -2.5) if ppg >= 8.0 else 0.0
            off_score = (ppg * 0.42) + (apg * 0.68) + (rpg * 0.18) + (max(pie, 0.0) * 42.0) + ts_bonus
            talent_score = round((off_score + def_score) * min(mpg / 28.0, 1.15), 2)

            gp_shrink = gp / (gp + 8.0)
            min_factor = (min(mpg / 32.0, 1.10)) ** 1.35
            capped_def = min(def_score, 1.5 + (ppg * 0.22))
            raw_inj_value = (ppg * 0.20) + (apg * 0.28) + (capped_def * 0.30) + (max(min(net_rtg, 10.0), -8.0) * 0.06 * gp_shrink)
            impact_pts = round(min(max(raw_inj_value * min_factor, 0.25), 7.5), 2)

            entry = {
                "player_id": pid, "name": r["PLAYER_NAME"], "team_id": r["TEAM_ID"],
                "team_abbr": r["TEAM_ABBREVIATION"], "gp": gp, "ppg": round(ppg, 2), "rpg": round(rpg, 2),
                "apg": round(apg, 2), "stl": round(stl, 2), "blk": round(blk, 2), "fg3m": round(fg3m, 2), "mpg": round(mpg, 2),
                "plus_minus": pm, "net_rating": net_rtg, "usg_pct": usg, "pie": pie,
                "deflections": round(deflections, 1), "contested_shots": round(contested, 1),
                "rim_deterrence": round(rim_deterrence, 2), "def_score": round(def_score, 2),
                "talent_score": talent_score, "impact_pts": impact_pts,
            }
            by_id[pid] = entry
            norm_k = normalize_name(r["PLAYER_NAME"])
            by_norm[norm_k] = entry
            by_nosuf[strip_suffix(norm_k)] = entry

        bundle = {"by_id": by_id, "by_norm": by_norm, "by_nosuf": by_nosuf}
        CACHE["player_stats"] = {"time": now_ts, "ttl": DEGRADED_TTL if degraded else CACHE_TTL, "data": bundle}
        return bundle


def fetch_player_game_appearances():
    """Single bulk NBA API call mapping (player_id, team_id) -> set/sorted list of game dates played."""
    with _LOCKS["player_appearances"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["player_appearances"]["data"]
        if cached and (now_ts - CACHE["player_appearances"]["time"] < CACHE_TTL):
            return cached

        season = get_current_nba_season()
        try:
            rows = first_dataset(leaguegamelog.LeagueGameLog(season=season, player_or_team_abbreviation="P", timeout=20))
        except Exception:
            if cached:
                return cached
            return {"by_pid_tid": {}, "first_by_pid_tid": {}}

        by_pid_tid = {}
        for r in rows:
            pid, tid = r.get("PLAYER_ID"), r.get("TEAM_ID")
            gd = parse_game_date(r.get("GAME_DATE"))
            if pid and tid and gd and parse_minutes(r.get("MIN")) > 0:
                by_pid_tid.setdefault((pid, tid), set()).add(gd)

        first_by_pid_tid = {k: min(v) for k, v in by_pid_tid.items() if v}
        payload = {"by_pid_tid": by_pid_tid, "first_by_pid_tid": first_by_pid_tid}
        if rows:
            CACHE["player_appearances"] = {"time": now_ts, "data": payload}
        return payload


def _load_optional_pypdf():
    for mod in ("pypdf", "PyPDF2"):
        try:
            return importlib.import_module(mod)
        except ImportError:
            continue
    return None


def _parse_injury_pdf_bytes(pdf_bytes, pypdf_mod):
    reader = pypdf_mod.PdfReader(io.BytesIO(pdf_bytes))
    full_text = "\n".join((p.extract_text() or "") for p in reader.pages)
    all_t = teams.get_teams()
    not_submitted = set()
    player_statuses = {}
    name_tok = r"(?:[^\W\d_]|['\.-])+"

    for line in full_text.splitlines():
        low = line.lower()
        if "not yet submitted" in low:
            for t in all_t:
                if t["full_name"].lower() in low or t["nickname"].lower() in low:
                    not_submitted.add(t["id"])
        for st_label in ("Probable", "Questionable", "Doubtful", "Out", "Available"):
            pat = rf"({name_tok}(?:\s+(?:Jr\.|Sr\.|II|III|IV|V))?,\s*{name_tok}(?:\s+{name_tok})?(?:\s+(?:Jr\.|Sr\.|II|III|IV|V))?)\s+{st_label}\b"
            for pm in re.finditer(pat, line):
                raw_n = pm.group(1)
                full_n = f"{raw_n.split(',', 1)[1].strip()} {raw_n.split(',', 1)[0].strip()}" if "," in raw_n else raw_n
                player_statuses[_canonical_norm(full_n)] = st_label
    return not_submitted, player_statuses


def fetch_official_nba_injury_status():
    with _LOCKS["official_inj"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["official_inj"]["data"]
        if cached and (now_ts - CACHE["official_inj"]["time"] < CACHE_TTL):
            return cached

        season = get_current_nba_season()
        page_url = f"https://official.nba.com/nba-injury-report-{season}-season/"
        result = {"report_url": None, "report_time": None, "not_submitted_teams": set(), "player_statuses": {}}

        try:
            resp = requests.get(page_url, timeout=5, headers={"User-Agent": "Mozilla/5.0"})
            if resp.ok:
                pdf_links = re.findall(r"https://ak-static\.cms\.nba\.com/referee/injury/Injury-Report_[^\"'\s<>]+\.pdf", resp.text)
                if pdf_links:
                    latest_pdf = pdf_links[-1]
                    result["report_url"] = latest_pdf
                    m = re.search(r"Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2}(?:_\d{2})?[AP]M)\.pdf", latest_pdf)
                    if m:
                        result["report_time"] = f"{m.group(1)} {m.group(2).replace('_', ':')} ET"

                    pypdf_mod = _load_optional_pypdf()
                    if pypdf_mod:
                        pdf_resp = requests.get(latest_pdf, timeout=6, headers={"User-Agent": "Mozilla/5.0"})
                        if pdf_resp.ok:
                            not_sub, p_statuses = _parse_injury_pdf_bytes(pdf_resp.content, pypdf_mod)
                            result["not_submitted_teams"] = not_sub
                            result["player_statuses"] = p_statuses
        except Exception:
            pass

        CACHE["official_inj"] = {"time": now_ts, "data": result}
        return result


def fetch_historical_nba_injury_pdf(us_date):
    """Probe Official NBA Injury Report archive PDF for a past US ET date; cached permanently."""
    date_str = us_date.strftime("%Y-%m-%d")
    with _LOCKS["hist_pdf"]:
        if date_str in CACHE["hist_pdf"]:
            return CACHE["hist_pdf"][date_str]

    pypdf_mod = _load_optional_pypdf()
    if not pypdf_mod:
        return None

    parsed_statuses = None
    for ts in ("05_30PM", "05_00PM", "06_30PM", "01_30PM", "05PM"):
        url = f"https://ak-static.cms.nba.com/referee/injury/Injury-Report_{date_str}_{ts}.pdf"
        try:
            resp = requests.get(url, timeout=4, headers={"User-Agent": "Mozilla/5.0"})
            if resp.ok and resp.content.startswith(b"%PDF"):
                _, p_statuses = _parse_injury_pdf_bytes(resp.content, pypdf_mod)
                if p_statuses:
                    parsed_statuses = p_statuses
                    break
        except Exception:
            continue

    with _LOCKS["hist_pdf"]:
        CACHE["hist_pdf"][date_str] = parsed_statuses
        if len(CACHE["hist_pdf"]) > 60:
            CACHE["hist_pdf"].pop(next(iter(CACHE["hist_pdf"])), None)
    return parsed_statuses


def fetch_espn_game_summary_injuries(game_id):
    """Fetch injury/non-coach DNP data for a completed ESPN event; cached permanently by game_id."""
    if not game_id:
        return {}
    with _LOCKS["espn_summary"]:
        if game_id in CACHE["espn_summary"]:
            return CACHE["espn_summary"][game_id]

    out_by_abbr = {}
    try:
        resp = requests.get(
            f"https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event={game_id}",
            timeout=5,
            headers={"User-Agent": "Mozilla/5.0"},
        )
        if resp.ok:
            raw = resp.json()
            for t_blk in ((raw.get("boxscore") or {}).get("players") or []):
                t_info = t_blk.get("team") or {}
                raw_abbr = (t_info.get("abbreviation") or "").upper()
                nba_abbr = ESPN_TO_NBA_ABBR.get(raw_abbr, raw_abbr)
                dnp_map = out_by_abbr.setdefault(nba_abbr, {})
                for stat_grp in (t_blk.get("statistics") or []):
                    for ath in (stat_grp.get("athletes") or []):
                        if not ath.get("didNotPlay"):
                            continue
                        reason = (ath.get("reason") or "").strip()
                        r_low = reason.lower()
                        if "coach" in r_low or r_low in ("dnp - cd", "cd"):
                            continue
                        p_name = ((ath.get("athlete") or {}).get("displayName") or "").strip()
                        if p_name:
                            canon_p = _canonical_norm(p_name)
                            dnp_map[canon_p] = reason or "Did Not Play (ESPN Boxscore)"
                            dnp_map[strip_suffix(canon_p)] = reason or "Did Not Play (ESPN Boxscore)"
    except Exception:
        pass

    with _LOCKS["espn_summary"]:
        if out_by_abbr:
            CACHE["espn_summary"][game_id] = out_by_abbr
            if len(CACHE["espn_summary"]) > 300:
                CACHE["espn_summary"].pop(next(iter(CACHE["espn_summary"])), None)
    return out_by_abbr


def _resolve_team_meta_from_name(team_name):
    if not team_name:
        return None, ""
    low = team_name.lower().strip()
    all_t = teams.get_teams()
    for t in all_t:
        if t["full_name"].lower() == low or t["nickname"].lower() == low:
            return t["id"], t["nickname"].lower()
    if "clippers" in low:
        t = next((x for x in all_t if x["abbreviation"] == "LAC"), None)
        if t:
            return t["id"], t["nickname"].lower()
    if "blazers" in low:
        t = next((x for x in all_t if x["abbreviation"] == "POR"), None)
        if t:
            return t["id"], t["nickname"].lower()
    last_tok = low.split()[-1]
    for t in all_t:
        if t["nickname"].lower() == last_tok or last_tok in t["nickname"].lower():
            return t["id"], t["nickname"].lower()
    return None, last_tok


def fetch_injuries():
    with _LOCKS["injuries"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["injuries"]["data"]
        if cached and (now_ts - CACHE["injuries"]["time"] < CACHE_TTL):
            return cached

        try:
            player_bundle = fetch_all_player_stats()
        except Exception:
            if cached:
                return cached
            player_bundle = None

        official_info = fetch_official_nba_injury_status()
        injuries_list = []

        try:
            resp = requests.get("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries", timeout=10, headers={"User-Agent": "Mozilla/5.0"})
            resp.raise_for_status()
            raw = resp.json()
            seen_players = set()
            seen_pids = set()
            off_statuses = official_info.get("player_statuses", {})

            for team_entry in raw.get("injuries", []) or []:
                team_name = (team_entry.get("displayName") or "Unknown").strip()
                resolved_tid, resolved_nick = _resolve_team_meta_from_name(team_name)

                for item in team_entry.get("injuries", []) or []:
                    athlete = item.get("athlete") or {}
                    p_name = (athlete.get("displayName") or "Unknown").strip()
                    p_info = lookup_player_meta(p_name, player_bundle) if player_bundle else {}
                    canon_p = _canonical_norm(p_info.get("name") or p_name)
                    nosuf_p = strip_suffix(canon_p)

                    off_st = off_statuses.get(canon_p) or off_statuses.get(nosuf_p)
                    final_status = off_st or item.get("status") or "Questionable"
                    seen_players.add(canon_p)
                    seen_players.add(nosuf_p)
                    if p_info.get("player_id"):
                        seen_pids.add(p_info["player_id"])

                    injuries_list.append({
                        "player_id": p_info.get("player_id"),
                        "team": team_name,
                        "team_nickname": resolved_nick,
                        "player": p_name,
                        "norm_player": canon_p,
                        "position": (athlete.get("position") or {}).get("abbreviation", ""),
                        "status": final_status,
                        "source": "NBA Official + ESPN" if off_st else "ESPN",
                        "ppg": p_info.get("ppg", 0.0),
                        "rpg": p_info.get("rpg", 0.0),
                        "apg": p_info.get("apg", 0.0),
                        "fg3m": p_info.get("fg3m", 0.0),
                        "gp": p_info.get("gp", 0),
                        "impact_pts": p_info.get("impact_pts", 0.4),
                        "def_score": p_info.get("def_score", 0.0),
                        "team_id": p_info.get("team_id") or resolved_tid,
                        "details": item.get("shortComment") or item.get("longComment") or "",
                    })

            nba_team_map = {t["id"]: t for t in teams.get_teams()}
            for norm_p, off_st in off_statuses.items():
                canon_p = _canonical_norm(norm_p)
                nosuf_p = strip_suffix(canon_p)
                if canon_p in seen_players or nosuf_p in seen_players:
                    continue
                p_info = lookup_player_meta(canon_p, player_bundle) if player_bundle else {}
                if not p_info:
                    continue
                if p_info.get("player_id") in seen_pids:
                    continue
                seen_players.add(canon_p)
                seen_players.add(nosuf_p)
                seen_pids.add(p_info["player_id"])
                tmeta = nba_team_map.get(p_info.get("team_id"), {})
                injuries_list.append({
                    "player_id": p_info.get("player_id"),
                    "team": tmeta.get("full_name", p_info.get("team_abbr", "Unknown")),
                    "team_nickname": (tmeta.get("nickname") or "").lower(),
                    "player": p_info["name"],
                    "norm_player": _canonical_norm(p_info["name"]),
                    "position": "",
                    "status": off_st,
                    "source": "NBA Official",
                    "ppg": p_info.get("ppg", 0.0),
                    "rpg": p_info.get("rpg", 0.0),
                    "apg": p_info.get("apg", 0.0),
                    "fg3m": p_info.get("fg3m", 0.0),
                    "gp": p_info.get("gp", 0),
                    "impact_pts": p_info.get("impact_pts", 0.4),
                    "def_score": p_info.get("def_score", 0.0),
                    "team_id": p_info.get("team_id"),
                    "details": "Listed on Official NBA Injury Report",
                })
        except Exception as e:
            if cached:
                return cached
            return {"error": str(e), "injuries": [], "official_meta": {}}

        result = {
            "error": None,
            "injuries": injuries_list,
            "official_meta": {
                "report_url": official_info.get("report_url"),
                "report_time": official_info.get("report_time"),
                "not_submitted_team_ids": list(official_info.get("not_submitted_teams", set())),
            },
        }
        if player_bundle:
            CACHE["injuries"] = {"time": now_ts, "data": result}
        return result


def _build_historical_injuries_for_game(ev_id, h_id, a_id, h_abbr, a_abbr, h_nick, a_nick, cutoff_us_date, player_bundle, appearances, team_stats_map):
    """Build point-in-time injury list for ended games using NBA PDF archive + ESPN boxscore summary + LeagueGameLog('P')."""
    pdf_statuses = fetch_historical_nba_injury_pdf(cutoff_us_date) or {}
    espn_dnp = fetch_espn_game_summary_injuries(ev_id)
    by_pid_tid = appearances.get("by_pid_tid", {})
    first_by_pid_tid = appearances.get("first_by_pid_tid", {})
    all_p = (player_bundle or {}).get("by_id", {})
    nba_team_map = {t["id"]: t for t in teams.get_teams()}

    hist_injuries = []
    excluded_pids_by_tid = {}

    for tid, abbr, nick in ((h_id, h_abbr, h_nick), (a_id, a_abbr, a_nick)):
        if not tid:
            continue
        ts = team_stats_map.get(tid, {})
        team_dates = sorted(
            {g["date"] for g in ts.get("raw_logs", []) if g.get("date") and g["date"] < cutoff_us_date},
            reverse=True,
        )
        l5_dates = set(team_dates[:5])
        espn_team_dnp = espn_dnp.get(abbr, {})
        excl_set = excluded_pids_by_tid.setdefault(tid, set())
        tmeta = nba_team_map.get(tid, {})
        team_full = tmeta.get("full_name", abbr)

        for pid, p in all_p.items():
            if p.get("team_id") != tid:
                continue
            first_d = first_by_pid_tid.get((pid, tid))
            if first_d and first_d > cutoff_us_date:
                excl_set.add(pid)
                continue

            canon_p = _canonical_norm(p["name"])
            nosuf_p = strip_suffix(canon_p)

            pdf_st = pdf_statuses.get(canon_p) or pdf_statuses.get(nosuf_p)
            espn_reason = espn_team_dnp.get(canon_p) or espn_team_dnp.get(nosuf_p)

            if pdf_st == "Available":
                pdf_st = None

            final_st = pdf_st or ("Out" if espn_reason else None)
            if not final_st:
                continue

            played_dates = by_pid_tid.get((pid, tid), set())
            hist_gp = sum(1 for d in played_dates if d < cutoff_us_date)
            recent_missed_l5 = sum(1 for d in l5_dates if d not in played_dates) if l5_dates else None

            hist_injuries.append({
                "player_id": pid,
                "team": team_full,
                "team_nickname": nick.lower() if nick else (tmeta.get("nickname") or "").lower(),
                "player": p["name"],
                "norm_player": canon_p,
                "position": "",
                "status": final_st,
                "source": "NBA Archive PDF" if pdf_st else "ESPN Boxscore DNP",
                "ppg": p.get("ppg", 0.0),
                "rpg": p.get("rpg", 0.0),
                "apg": p.get("apg", 0.0),
                "fg3m": p.get("fg3m", 0.0),
                "gp": hist_gp,
                "recent_missed_l5": recent_missed_l5,
                "impact_pts": p.get("impact_pts", 0.4),
                "def_score": p.get("def_score", 0.0),
                "team_id": tid,
                "details": espn_reason or "Historical NBA Injury Report",
            })

    return hist_injuries, excluded_pids_by_tid


def _tag_news_text(text):
    low = text.lower()
    rules = [
        ("OUT / INJURY", (r"\bruled out\b", r"\bwill not play\b", r"\bout for\b", r"\bout indefinitely\b", r"\bsidelined\b", r"\bsurgery\b", r"\btorn\b", r"\bfracture\b", r"\bknock him out\b", r"\bmiss the next\b")),
        ("MINUTES LIMIT", (r"\bminutes restriction\b", r"\bminute limit\b", r"\bminutes limit\b", r"\blimited minutes\b", r"\bramp up\b")),
        ("STATUS WATCH", (r"\bquestionable\b", r"\bdoubtful\b", r"\bgame-time decision\b", r"\bgtd\b")),
        ("RETURNING / AVAILABLE", (r"\bwill play\b", r"\bexpected to play\b", r"\bexpected back\b", r"\bback vs\b", r"\bback against\b", r"\bcleared to play\b", r"\breturns\b", r"\breturn tonight\b", r"\blikely to play\b", r"\bupgraded to\b")),
        ("LINEUP", (r"\bwill start\b", r"\bstarting lineup\b", r"\bmove to the bench\b", r"\binserted into\b")),
        ("REST", (r"\brest\b", r"\bresting\b", r"\bload management\b", r"\binjury management\b")),
        ("TRANSACTION", (r"\btraded\b", r"\bacquires\b", r"\bacquiring\b", r"\btrade for\b", r"\bwaived\b", r"\bsigned\b", r"\b10-day\b", r"\bassigned\b", r"\brecalled\b")),
    ]
    tags = [tag for tag, pats in rules if any(re.search(p, low) for p in pats)]
    if "RETURNING / AVAILABLE" not in tags:
        if (re.search(r"\bavailable\b", low) and "unavailable" not in low) or ("expect " in low and " back" in low):
            tags.append("RETURNING / AVAILABLE")
    return tags or ["NEWS"]


def fetch_nba_news():
    with _LOCKS["news"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["news"]["data"]
        if cached and (now_ts - CACHE["news"]["time"] < NEWS_TTL):
            return cached

        all_teams = teams.get_teams()
        notable_players = []
        try:
            pb = fetch_all_player_stats()
            by_norm = pb.get("by_norm", {})
            for p in pb["by_id"].values():
                if p["mpg"] >= 15.0 or p["ppg"] >= 8.0:
                    np = normalize_name(p["name"])
                    notable_players.append((re.compile(rf"\b{re.escape(np)}\b"), p["name"], p["team_id"], p["team_abbr"]))
            for alias_k, target_k in PLAYER_ALIASES.items():
                p = by_norm.get(target_k)
                if p:
                    ak = normalize_name(alias_k)
                    notable_players.append((re.compile(rf"\b{re.escape(ak)}\b"), p["name"], p["team_id"], p["team_abbr"]))
        except Exception:
            pass

        articles, seen_titles = [], set()
        alert_tags = {"OUT / INJURY", "MINUTES LIMIT", "STATUS WATCH", "RETURNING / AVAILABLE", "LINEUP", "REST"}

        def add_article(title, summary, source, url, published):
            t_clean = (title or "").strip()
            key = normalize_name(t_clean)[:80]
            if not t_clean or key in seen_titles:
                return
            seen_titles.add(key)
            blob = f"{t_clean} {summary or ''}"
            blob_low = blob.lower()
            blob_norm = normalize_name(blob)

            matched_tids, matched_abbrs = set(), set()
            for t in all_teams:
                if (
                    t["full_name"].lower() in blob_low
                    or re.search(rf"\b{re.escape(t['nickname'])}\b", blob)
                    or re.search(rf"\b{re.escape(t['abbreviation'])}\b", blob)
                ):
                    matched_tids.add(t["id"])
                    matched_abbrs.add(t["abbreviation"])

            matched_players, seen_p = [], set()
            for p_pat, p_disp, p_tid, p_abbr in notable_players:
                if p_disp not in seen_p and p_pat.search(blob_norm):
                    seen_p.add(p_disp)
                    matched_players.append(p_disp)
                    matched_tids.add(p_tid)
                    matched_abbrs.add(p_abbr)

            tags = _tag_news_text(blob)
            articles.append({
                "title": t_clean,
                "summary": (summary or "").strip()[:260],
                "source": source,
                "url": url or "",
                "published": published or "",
                "pht_time": format_pht_time(published) if published else "",
                "tags": tags,
                "team_ids": list(matched_tids),
                "team_abbrs": sorted(matched_abbrs),
                "players": matched_players[:4],
                "is_alert": any(tag in alert_tags for tag in tags),
            })

        try:
            r = requests.get("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/news?limit=35", timeout=8, headers={"User-Agent": "Mozilla/5.0"})
            if r.ok:
                for item in r.json().get("articles", []) or []:
                    add_article(item.get("headline"), item.get("description"), "ESPN NBA", ((item.get("links") or {}).get("web") or {}).get("href", ""), item.get("published"))
        except Exception:
            pass

        rss_sources = (
            ("ESPN RSS", "https://www.espn.com/espn/rss/nba/news"),
            ("Yahoo Sports NBA", "https://sports.yahoo.com/nba/rss/"),
            ("CBS Sports NBA", "https://www.cbssports.com/rss/headlines/nba/"),
        )
        for src_name, rss_url in rss_sources:
            try:
                r = requests.get(rss_url, timeout=7, headers={"User-Agent": "Mozilla/5.0"})
                if r.ok and r.content:
                    root = ET.fromstring(r.content)
                    for item in root.findall(".//item")[:20]:
                        desc = re.sub(r"<[^>]+>", " ", item.findtext("description") or "")
                        add_article(item.findtext("title"), desc, src_name, item.findtext("link"), item.findtext("pubDate"))
            except Exception:
                pass

        transactions = []
        try:
            r = requests.get("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/transactions?limit=25", timeout=7, headers={"User-Agent": "Mozilla/5.0"})
            if r.ok:
                for tx in r.json().get("transactions", []) or []:
                    t_obj = tx.get("team") or {}
                    desc = tx.get("description") or ""
                    if desc:
                        transactions.append({
                            "team": t_obj.get("displayName", ""),
                            "abbr": t_obj.get("abbreviation", ""),
                            "description": desc,
                            "date": format_pht_time(tx.get("date")) or tx.get("date", ""),
                        })
        except Exception:
            pass

        payload = {"articles": articles[:55], "transactions": transactions[:20], "error": None}
        CACHE["news"] = {"time": now_ts, "data": payload}
        return payload


def extract_news_signals(news_data):
    min_limit, returning = set(), set()
    now_utc = datetime.now(timezone.utc)
    for art in news_data.get("articles", []):
        pub_dt = parse_iso_utc(art.get("published"))
        if pub_dt and (now_utc - pub_dt).total_seconds() > 172800:
            continue
        art_players = art.get("players", [])
        if not art_players or len(art_players) > 2:
            continue
        tags = set(art.get("tags", []))
        for p_name in art_players:
            np = _canonical_norm(p_name)
            if "MINUTES LIMIT" in tags:
                min_limit.add(np)
            if "RETURNING / AVAILABLE" in tags and "OUT / INJURY" not in tags:
                returning.add(np)
    return min_limit, returning


def _build_status_avail_map(injuries_list, min_limit_players=None, returning_players=None):
    min_limit_players = min_limit_players or set()
    returning_players = returning_players or set()
    status_by_norm = {}
    for inj in injuries_list:
        st = (inj.get("status") or "").lower()
        np = _canonical_norm(inj.get("norm_player") or inj.get("player", ""))
        if "out" in st:
            status_by_norm[np] = 0.0
        elif "doubtful" in st:
            status_by_norm[np] = 0.25
        elif "questionable" in st or "day-to-day" in st:
            status_by_norm[np] = 0.70
        elif "probable" in st:
            status_by_norm[np] = 0.92
    for np in returning_players:
        cn = _canonical_norm(np)
        if status_by_norm.get(cn, 1.0) <= 0.25:
            status_by_norm[cn] = 0.78
    for np in min_limit_players:
        cn = _canonical_norm(np)
        status_by_norm[cn] = min(status_by_norm.get(cn, 1.0), 0.80)
    return status_by_norm


def _compute_single_team_raw_profile(tid, team_players, t_gp, status_by_norm, excluded_pids=None):
    excluded_pids = excluded_pids or set()
    full_list, active_list = [], []
    min_gp_req = max(2, int(t_gp * 0.22)) if t_gp >= 8 else 1

    for p in team_players:
        if p["player_id"] in excluded_pids:
            continue
        if p["mpg"] < 10.0 or p["gp"] < min_gp_req:
            continue
        full_list.append(p)
        np = _canonical_norm(p["name"])
        avail = status_by_norm.get(np, status_by_norm.get(strip_suffix(np), 1.0))
        if avail > 0.0:
            p_copy = dict(p)
            p_copy["adj_talent"] = p["talent_score"] * avail
            p_copy["adj_def"] = p["def_score"] * avail
            active_list.append(p_copy)

    full_top8 = sorted(full_list, key=lambda x: x["talent_score"], reverse=True)[:8]
    active_top8 = sorted(active_list, key=lambda x: x["adj_talent"], reverse=True)[:8]
    full_sum = sum(x["talent_score"] for x in full_top8)
    active_sum = sum(x["adj_talent"] * (1.0 if i < 5 else 0.65) for i, x in enumerate(active_top8))
    retention = sum(x["adj_talent"] for x in active_top8) / max(full_sum, 1.0)

    if active_top8:
        star, support = active_top8[0], active_top8[1:]
        star_share = star["adj_talent"] / max(sum(x["adj_talent"] for x in active_top8), 1.0)
        support_talent = sum(x["adj_talent"] * (1.0 if i < 4 else 0.65) for i, x in enumerate(support))
        active_def_sum = sum(x["adj_def"] for x in active_top8)
        sup_mins = sum(x["mpg"] for x in support)
        supporting_net = sum(x["net_rating"] * x["mpg"] for x in support) / max(sup_mins, 1.0) if support else 0.0
        best_defender = max(active_top8, key=lambda x: x["adj_def"])
    else:
        star, star_share, support_talent, active_def_sum, supporting_net = {"name": ""}, 0.25, 40.0, 20.0, 0.0
        best_defender = {"name": "", "adj_def": 0.0}

    return {
        "star_name": star["name"], "star_share": round(star_share, 3),
        "active_talent": round(active_sum, 1), "support_talent": round(support_talent, 1),
        "active_def_sum": round(active_def_sum, 1), "retention": round(min(retention, 1.0), 2),
        "supporting_net": round(supporting_net, 1),
        "best_defender": best_defender["name"], "best_def_score": round(best_defender.get("adj_def", 0.0), 1),
    }


def _finalize_team_profile_vs_avg(prof, avg_act, avg_sup, avg_def):
    sup_diff = prof["support_talent"] - avg_sup
    no_help_pen = 0.0
    if prof["star_share"] >= 0.24 and sup_diff < -3.0:
        no_help_pen = min(((prof["star_share"] - 0.22) * 12.0) + (abs(sup_diff) * 0.10), 2.6)
    elif sup_diff >= 6.0 and prof["star_share"] <= 0.23:
        no_help_pen = -min(sup_diff * 0.07, 1.3)
    prof["talent_vs_avg"] = round(prof["active_talent"] - avg_act, 1)
    prof["support_vs_avg"] = round(sup_diff, 1)
    prof["def_vs_avg"] = round(prof["active_def_sum"] - avg_def, 1)
    prof["fragility_pen"] = round(no_help_pen, 2)
    return prof


def compute_team_roster_profiles(team_gp_map, injuries_list, min_limit_players=None, returning_players=None):
    status_by_norm = _build_status_avail_map(injuries_list, min_limit_players, returning_players)
    all_p = fetch_all_player_stats().get("by_id", {})
    players_by_team = {}
    for p in all_p.values():
        players_by_team.setdefault(p["team_id"], []).append(p)

    raw_profiles = {}
    for tid, plist in players_by_team.items():
        t_gp = max(team_gp_map.get(tid, 10), 1)
        raw_profiles[tid] = _compute_single_team_raw_profile(tid, plist, t_gp, status_by_norm)

    if not raw_profiles:
        return {}

    avg_act = sum(v["active_talent"] for v in raw_profiles.values()) / len(raw_profiles)
    avg_sup = sum(v["support_talent"] for v in raw_profiles.values()) / len(raw_profiles)
    avg_def = sum(v["active_def_sum"] for v in raw_profiles.values()) / len(raw_profiles)

    for tid, prof in raw_profiles.items():
        _finalize_team_profile_vs_avg(prof, avg_act, avg_sup, avg_def)

    raw_profiles["_league_avgs"] = (avg_act, avg_sup, avg_def)
    return raw_profiles


def _compute_log_derived_metrics(tlogs, season_net, season_fg3_pct, opp_net_lookup=None, fallback_ppg=112.0):
    tlogs = sorted(tlogs, key=lambda x: x["date"] or datetime.min.date(), reverse=True)
    gp = max(len(tlogs), 1)
    wins = sum(1 for g in tlogs if g["wl"] == "W")
    losses = len(tlogs) - wins

    def _opp_net(g):
        if opp_net_lookup is not None:
            return opp_net_lookup.get(g.get("opp_id"), g.get("opp_net", 0.0))
        return g.get("opp_net", 0.0)

    sos = sum(_opp_net(g) for g in tlogs) / len(tlogs) if tlogs else 0.0
    sos_adj_net = (season_net + 0.85 * sos) * (gp / (gp + 5.0))

    tot_opp_3a = sum(g["opp_fg3a"] for g in tlogs)
    season_opp_3p = (sum(g["opp_fg3m"] for g in tlogs) / tot_opp_3a) if tot_opp_3a > 0 else 0.36
    opp_3p_base = 0.5 * season_opp_3p + 0.5 * 0.36

    def _sos_form(sub, decay, fallback):
        if not sub:
            return fallback
        ws = [decay ** i for i in range(len(sub))]
        ms = [max(min(g["pm"], 14.0), -14.0) + 0.75 * _opp_net(g) for g in sub]
        return sum(m * w for m, w in zip(ms, ws)) / sum(ws)

    l8_sos_form = _sos_form(tlogs[:8], 0.83, sos_adj_net)
    l5_sos_form = _sos_form(tlogs[:5], 0.85, l8_sos_form)
    l5, l10, l6 = tlogs[:5], tlogs[:10], tlogs[:6]
    l5_w = sum(1 for g in l5 if g["wl"] == "W")
    l10_w = sum(1 for g in l10 if g["wl"] == "W")

    shooting_luck_adj = 0.0
    if l6:
        t3a, o3a = sum(g["fg3a"] for g in l6), sum(g["opp_fg3a"] for g in l6)
        l6_3p = (sum(g["fg3m"] for g in l6) / t3a) if t3a > 0 else season_fg3_pct
        l6_o3p = (sum(g["opp_fg3m"] for g in l6) / o3a) if o3a > 0 else opp_3p_base
        off_luck = (l6_3p - season_fg3_pct) * (t3a / len(l6)) * 3.0
        def_luck = (l6_o3p - opp_3p_base) * (o3a / len(l6)) * 3.0
        shooting_luck_adj = max(min((def_luck - off_luck) * 0.22, 1.5), -1.5)

    home_games = [g for g in tlogs if g["is_home"]]
    road_games = [g for g in tlogs if not g["is_home"]]
    home_pm = sum(max(min(g["pm"], 15.0), -15.0) + 0.65 * _opp_net(g) for g in home_games) / len(home_games) if home_games else sos_adj_net + 1.5
    road_pm = sum(max(min(g["pm"], 15.0), -15.0) + 0.65 * _opp_net(g) for g in road_games) / len(road_games) if road_games else sos_adj_net - 1.5

    clutch_games = [g for g in tlogs if abs(g["pm"]) <= 5.0]
    clutch_win_pct = sum(1 for g in clutch_games if g["wl"] == "W") / len(clutch_games) if len(clutch_games) >= 3 else 0.5

    h2h_map = {}
    for g in tlogs:
        oid = g.get("opp_id")
        if oid and g.get("date"):
            h2h_map.setdefault(oid, []).append({
                "date": g["date"].strftime("%b %d"),
                "wl": g["wl"],
                "pm": g["pm"],
                "is_home": g["is_home"],
                "my_pts": int(round(g["pts"])),
                "opp_pts": int(round(g["opp_pts"])),
            })

    return {
        "gp": gp,
        "wins": wins,
        "losses": losses,
        "sos": round(sos, 1),
        "sos_adj_net": round(sos_adj_net, 2),
        "l8_sos_form": round(l8_sos_form, 2),
        "l5_sos_form": round(l5_sos_form, 2),
        "shooting_luck_adj": round(shooting_luck_adj, 2),
        "opp_fg3_pct": round(season_opp_3p, 4),
        "l5_net": round(sum(g["pm"] for g in l5) / len(l5), 1) if l5 else round(season_net, 1),
        "l5_record": f"{l5_w}-{len(l5) - l5_w}" if l5 else "N/A",
        "l10_net": round(sum(g["pm"] for g in l10) / len(l10), 1) if l10 else round(season_net, 1),
        "l10_record": f"{l10_w}-{len(l10) - l10_w}" if l10 else "N/A",
        "l10_ppg": round(sum(g["pts"] for g in l10) / len(l10), 1) if l10 else round(fallback_ppg, 1),
        "home_net": round(home_pm, 1),
        "road_net": round(road_pm, 1),
        "clutch_win_pct": round(clutch_win_pct, 2),
        "h2h_by_opp": h2h_map,
        "recent_logs": [{"date": g["date"], "is_home": g["is_home"], "opp_abbr": g["opp_abbr"]} for g in tlogs[:20] if g["date"]],
    }


def _build_pit_team_stats(team_id, team_stats_map, cutoff_us_date, pit_net_lookup):
    base = team_stats_map.get(team_id)
    if not base:
        return {}
    raw_logs = [g for g in base.get("raw_logs", []) if g.get("date") and g["date"] < cutoff_us_date]
    if not raw_logs:
        out = dict(base)
        out.update({
            "gp": 1, "wins": 0, "losses": 0, "sos": 0.0, "sos_adj_net": 0.0,
            "l8_sos_form": 0.0, "l5_sos_form": 0.0, "shooting_luck_adj": 0.0,
            "l5_net": 0.0, "l5_record": "N/A", "l10_net": 0.0, "l10_record": "N/A",
            "home_net": 1.5, "road_net": -1.5, "clutch_win_pct": 0.5,
            "h2h_by_opp": {}, "recent_logs": [],
        })
        return out

    pit_net = pit_net_lookup.get(team_id, 0.0)
    tot_3a = sum(g["fg3a"] for g in raw_logs)
    pit_fg3_pct = (sum(g["fg3m"] for g in raw_logs) / tot_3a) if tot_3a > 0 else base.get("fg3_pct", 0.36)
    pit_ppg = sum(g["pts"] for g in raw_logs) / len(raw_logs)
    pit_opp_ppg = sum(g["opp_pts"] for g in raw_logs) / len(raw_logs)

    derived = _compute_log_derived_metrics(
        raw_logs, pit_net, pit_fg3_pct, opp_net_lookup=pit_net_lookup, fallback_ppg=pit_ppg
    )
    out = dict(base)
    out.update(derived)
    out["ppg"] = round(pit_ppg, 1)
    out["opp_ppg"] = round(pit_opp_ppg, 1)
    out["net_rating"] = round(pit_net, 1)
    out["fg3_pct"] = round(pit_fg3_pct, 4)
    return out


def fetch_team_stats():
    with _LOCKS["team_stats"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["team_stats"]["data"]
        cached_ttl = CACHE["team_stats"].get("ttl", CACHE_TTL)
        if cached and (now_ts - CACHE["team_stats"]["time"] < cached_ttl):
            return cached

        season = get_current_nba_season()
        try:
            base = first_dataset(leaguedashteamstats.LeagueDashTeamStats(season=season, measure_type_detailed_defense="Base", per_mode_detailed="PerGame", timeout=20))
            time.sleep(0.15)
            adv = first_dataset(leaguedashteamstats.LeagueDashTeamStats(season=season, measure_type_detailed_defense="Advanced", timeout=20))
        except Exception:
            if cached:
                return cached
            raise

        degraded = False

        def _opt_fetch(fn, retries=1):
            nonlocal degraded
            for attempt in range(retries + 1):
                try:
                    time.sleep(0.15 if attempt == 0 else 0.35)
                    return first_dataset(fn())
                except Exception:
                    if attempt == retries:
                        degraded = True
                        return []

        ff_map = {r["TEAM_ID"]: r for r in _opt_fetch(lambda: leaguedashteamstats.LeagueDashTeamStats(season=season, measure_type_detailed_defense="Four Factors", timeout=15))}
        team_hustle_map = {r["TEAM_ID"]: r for r in _opt_fetch(lambda: leaguehustlestatsteam.LeagueHustleStatsTeam(season=season, per_mode_time="PerGame", timeout=15))}
        gamelogs = _opt_fetch(lambda: leaguegamelog.LeagueGameLog(season=season, player_or_team_abbreviation="T", timeout=20), retries=1)

        if not gamelogs and cached and any(int(r.get("GP", 0) or 0) > 0 for r in base):
            return cached

        adv_map = {r["TEAM_ID"]: r for r in adv}
        base_map = {r["TEAM_ID"]: r for r in base}
        nba_teams = {t["id"]: t for t in teams.get_teams()}
        raw_season_net = {tid: float(adv_map.get(tid, {}).get("NET_RATING", 0.0)) for tid in base_map}

        games_by_id = {}
        for g in gamelogs:
            games_by_id.setdefault(g["GAME_ID"], []).append(g)

        logs_by_team = {tid: [] for tid in base_map}
        for pair in games_by_id.values():
            if len(pair) != 2:
                continue
            if pair[0].get("WL") not in ("W", "L") or pair[1].get("WL") not in ("W", "L"):
                continue
            for idx in (0, 1):
                me, opp = pair[idx], pair[1 - idx]
                tid = me["TEAM_ID"]
                if tid not in logs_by_team:
                    continue
                logs_by_team[tid].append({
                    "date": parse_game_date(me["GAME_DATE"]),
                    "wl": me["WL"],
                    "pm": float(me.get("PLUS_MINUS") or 0.0),
                    "pts": float(me.get("PTS") or 0.0),
                    "fg3m": float(me.get("FG3M") or 0.0),
                    "fg3a": float(me.get("FG3A") or 0.0),
                    "opp_abbr": nba_teams.get(opp["TEAM_ID"], {}).get("abbreviation", ""),
                    "opp_id": opp["TEAM_ID"],
                    "opp_pts": float(opp.get("PTS") or 0.0),
                    "opp_net": raw_season_net.get(opp["TEAM_ID"], 0.0),
                    "opp_fg3m": float(opp.get("FG3M") or 0.0),
                    "opp_fg3a": float(opp.get("FG3A") or 0.0),
                    "is_home": "vs." in me.get("MATCHUP", ""),
                })

        hustle_scores = {
            tid: float(th.get("DEFLECTIONS", 14.0) or 14.0) * 0.45 + float(th.get("CONTESTED_SHOTS", 42.0) or 42.0) * 0.14 + float(th.get("LOOSE_BALLS_RECOVERED", 5.0) or 5.0) * 0.35
            for tid, th in team_hustle_map.items()
        }
        avg_team_hustle = (sum(hustle_scores.values()) / len(hustle_scores)) if hustle_scores else 14.0

        combined = {}
        for tid, row in base_map.items():
            a, ff, meta = adv_map.get(tid, {}), ff_map.get(tid, {}), nba_teams.get(tid, {})
            season_net = float(a.get("NET_RATING", 0.0))
            season_fg3_pct = float(row.get("FG3_PCT", 0.36) or 0.36)
            fg3a_rate = float(row.get("FG3A", 35.0) or 35.0) / max(float(row.get("FGA", 88.0) or 88.0), 1.0)
            season_ppg = float(row.get("PTS", 112.0))

            tlogs = sorted(logs_by_team.get(tid, []), key=lambda x: x["date"] or datetime.min.date(), reverse=True)
            derived = _compute_log_derived_metrics(tlogs, season_net, season_fg3_pct, fallback_ppg=season_ppg)

            combined[tid] = {
                "team_id": tid, "name": row["TEAM_NAME"],
                "nickname": meta.get("nickname", row["TEAM_NAME"].split()[-1]),
                "abbr": meta.get("abbreviation", ""),
                "ppg": round(season_ppg, 1),
                "opp_ppg": round(season_ppg - float(row.get("PLUS_MINUS", 0.0)), 1),
                "off_rating": round(float(a.get("OFF_RATING", 112.0)), 1),
                "def_rating": round(float(a.get("DEF_RATING", 112.0)), 1),
                "net_rating": round(season_net, 1),
                "fg3_pct": round(season_fg3_pct, 4),
                "fg3a_rate": round(fg3a_rate, 3),
                "pace": round(float(a.get("PACE", 99.0)), 1),
                "efg_pct": float(ff.get("EFG_PCT", 0.54)), "opp_efg_pct": float(ff.get("OPP_EFG_PCT", 0.54)),
                "tov_pct": float(ff.get("TM_TOV_PCT", 0.135)), "opp_tov_pct": float(ff.get("OPP_TOV_PCT", 0.135)),
                "oreb_pct": float(ff.get("OREB_PCT", 0.25)), "opp_oreb_pct": float(ff.get("OPP_OREB_PCT", 0.25)),
                "fta_rate": float(ff.get("FTA_RATE", 0.24)), "opp_fta_rate": float(ff.get("OPP_FTA_RATE", 0.24)),
                "hustle_edge": round((hustle_scores.get(tid, avg_team_hustle) - avg_team_hustle) * 0.45, 2),
                "raw_logs": tlogs,
                **derived,
                "gp": max(int(row.get("GP", 0) or derived["gp"]), 1),
                "wins": int(row.get("W", derived["wins"])),
                "losses": int(row.get("L", derived["losses"])),
            }

        CACHE["team_stats"] = {"time": now_ts, "ttl": DEGRADED_TTL if degraded else CACHE_TTL, "data": combined}
        return combined


def fetch_espn_date(yyyymmdd):
    with _LOCKS["espn"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["espn_by_date"].get(yyyymmdd)
        if cached and (now_ts - cached["time"] < LIVE_TTL):
            return cached["events"]

    events = []
    try:
        resp = requests.get(f"https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates={yyyymmdd}", timeout=10, headers={"User-Agent": "Mozilla/5.0"})
        resp.raise_for_status()
        events = resp.json().get("events", []) or []
    except Exception:
        if cached:
            return cached["events"]

    with _LOCKS["espn"]:
        CACHE["espn_by_date"][yyyymmdd] = {"time": datetime.now().timestamp(), "events": events}
        if len(CACHE["espn_by_date"]) > 35:
            oldest_key = min(CACHE["espn_by_date"], key=lambda k: CACHE["espn_by_date"][k]["time"])
            CACHE["espn_by_date"].pop(oldest_key, None)
    return events


def fetch_espn_games_for_pht_date(target_pht_date):
    dates_to_pull = [(target_pht_date - timedelta(days=d)).strftime("%Y%m%d") for d in (2, 1, 0)]
    seen_ids, all_events = set(), []
    for d in dates_to_pull:
        for ev in fetch_espn_date(d):
            eid = ev.get("id")
            if eid and eid not in seen_ids:
                seen_ids.add(eid)
                all_events.append(ev)

    target_events, team_schedule = [], {}
    for ev in all_events:
        dt_utc = parse_iso_utc(ev.get("date"))
        if not dt_utc:
            continue
        comps = ((ev.get("competitions") or [{}])[0]).get("competitors") or []
        home_c = next((c for c in comps if c.get("homeAway") == "home"), {})
        away_c = next((c for c in comps if c.get("homeAway") == "away"), {})
        raw_h = ((home_c.get("team") or {}).get("abbreviation") or "").upper()
        raw_a = ((away_c.get("team") or {}).get("abbreviation") or "").upper()
        h_abbr = ESPN_TO_NBA_ABBR.get(raw_h, raw_h)
        a_abbr = ESPN_TO_NBA_ABBR.get(raw_a, raw_a)

        for c in comps:
            key = ((c.get("team") or {}).get("shortDisplayName") or "").lower()
            is_h = c.get("homeAway") == "home"
            if key:
                team_schedule.setdefault(key, []).append({
                    "dt_utc": dt_utc, "us_date": dt_utc.astimezone(US_ET).date(),
                    "is_home": is_h, "opp_abbr": a_abbr if is_h else h_abbr,
                })
        if dt_utc.astimezone(PHT).date() == target_pht_date:
            target_events.append(ev)

    target_events.sort(key=lambda e: e.get("date", ""))
    return target_events, team_schedule


def fetch_upcoming_espn_events(days_ahead=3):
    today_pht = datetime.now(PHT).date()
    seen, combined = set(), []
    for offset in range(days_ahead + 1):
        evs, _ = fetch_espn_games_for_pht_date(today_pht + timedelta(days=offset))
        for ev in evs:
            eid = ev.get("id")
            if eid and eid not in seen:
                seen.add(eid)
                combined.append(ev)
    return combined


def calc_team_injury_penalty(team_id, team_nickname, team_gp, injuries_list, is_slumping=False, returning_players=None, appearances=None, team_l5_dates=None, cutoff_us_date=None):
    returning_players = returning_players or set()
    by_pid_tid = (appearances or {}).get("by_pid_tid", {})
    fresh_items, baked_items = [], []
    for inj in injuries_list:
        inj_tid = inj.get("team_id")
        if team_id is not None and inj_tid is not None:
            if inj_tid != team_id:
                continue
        elif not (bool(team_nickname) and inj.get("team_nickname") == team_nickname.lower()):
            continue

        st = (inj.get("status") or "").lower()
        np = _canonical_norm(inj.get("norm_player") or inj.get("player", ""))
        is_ret = np in returning_players or strip_suffix(np) in returning_players
        if is_ret and ("out" in st or "doubtful" in st):
            w = 0.25
            disp_st = "Expected Back [news]"
        else:
            w = 1.0 if "out" in st else 0.70 if "doubtful" in st else 0.35 if ("questionable" in st or "day-to-day" in st) else 0.08 if "probable" in st else 0.0
            disp_st = inj.get("status")

        if w <= 0:
            continue

        base_imp = inj.get("impact_pts", 0.4)
        pid = inj.get("player_id")
        inj_gp = inj.get("gp", 0)
        if cutoff_us_date and pid and team_id and (pid, team_id) in by_pid_tid:
            inj_gp = sum(1 for d in by_pid_tid[(pid, team_id)] if d < cutoff_us_date)

        played_ratio = min(inj_gp / max(team_gp, 1), 1.0)
        missed_ratio = max(0.0, 1.0 - played_ratio)

        recent_missed_l5 = inj.get("recent_missed_l5")
        if recent_missed_l5 is None and team_l5_dates and pid and team_id and (pid, team_id) in by_pid_tid:
            p_dates = by_pid_tid[(pid, team_id)]
            recent_missed_l5 = sum(1 for d in team_l5_dates if d not in p_dates)

        if missed_ratio >= 0.20 or (recent_missed_l5 is not None and recent_missed_l5 >= 4 and len(team_l5_dates or []) >= 4):
            eff_ratio = played_ratio if missed_ratio >= 0.20 else min(played_ratio, 0.75)
            impact, tag, bucket = base_imp * w * (0.38 * eff_ratio), "baked-in", baked_items
        elif missed_ratio >= 0.10 or (recent_missed_l5 is not None and recent_missed_l5 == 3):
            impact, tag, bucket = base_imp * w * ((0.48 * played_ratio) + 0.16), "semi-baked", fresh_items
        else:
            impact, tag, bucket = base_imp * w, "fresh", fresh_items

        if impact >= 0.25:
            bucket.append((impact, f"{inj['player']} ({disp_st}, -{impact:.1f} [{tag}])"))

    dim_w = [1.0, 0.72, 0.48, 0.30, 0.20]
    fresh_items.sort(key=lambda x: x[0], reverse=True)
    baked_items.sort(key=lambda x: x[0], reverse=True)
    fresh_pen = sum(imp * (dim_w[i] if i < len(dim_w) else 0.15) for i, (imp, _) in enumerate(fresh_items))
    baked_pen = min(sum(imp * (dim_w[i] if i < len(dim_w) else 0.15) for i, (imp, _) in enumerate(baked_items)), 5.0 if is_slumping else 2.2)

    stale_shock_pen = round(min((fresh_pen + baked_pen) * 0.45, 4.5), 2)
    return stale_shock_pen, [note for _, note in (fresh_items + baked_items)]


def calc_four_factors_edge(h, a):
    efg = ((h.get("efg_pct", 0.54) - a.get("opp_efg_pct", 0.54)) - (a.get("efg_pct", 0.54) - h.get("opp_efg_pct", 0.54))) * 60.0
    tov = ((a.get("tov_pct", 0.135) - h.get("opp_tov_pct", 0.135)) - (h.get("tov_pct", 0.135) - a.get("opp_tov_pct", 0.135))) * 48.0
    reb = ((h.get("oreb_pct", 0.25) - a.get("opp_oreb_pct", 0.25)) - (a.get("oreb_pct", 0.25) - h.get("opp_oreb_pct", 0.25))) * 35.0
    fta = ((h.get("fta_rate", 0.24) + a.get("opp_fta_rate", 0.24)) - (a.get("fta_rate", 0.24) + h.get("opp_fta_rate", 0.24))) * 14.0
    h_3 = (h.get("fg3_pct", 0.36) - a.get("opp_fg3_pct", 0.36)) * (h.get("fg3a_rate", 0.40) * 28.0)
    a_3 = (a.get("fg3_pct", 0.36) - h.get("opp_fg3_pct", 0.36)) * (a.get("fg3a_rate", 0.40) * 28.0)
    return round(max(min(efg + tov + reb + fta + (h_3 - a_3), 7.0), -7.0), 2)


def calc_schedule_fatigue(team_stats, team_abbr, venue_abbr, short_name, is_home_tonight, ev_dt, team_schedule):
    default = {"is_b2b": False, "b2b_type": None, "three_in_four": False, "rest_days": 2, "road_trip_len": 0, "east_travel": False, "fatigue_pts": 0.0}
    if not ev_dt:
        return default

    ev_us_date = ev_dt.astimezone(US_ET).date()
    history = {}
    for g in team_stats.get("recent_logs", []):
        gd = g.get("date")
        if gd and gd < ev_us_date:
            history[gd] = {"us_date": gd, "is_home": g["is_home"], "opp_abbr": g.get("opp_abbr", ""), "dt_utc": None}
    for item in team_schedule.get(short_name.lower(), []):
        if (ev_dt - item["dt_utc"]).total_seconds() >= 28800 and item["us_date"] < ev_us_date:
            history[item["us_date"]] = item

    prior = sorted(history.values(), key=lambda x: x["us_date"], reverse=True)
    prev = prior[0] if prior else None

    is_b2b, b2b_type = False, None
    if prev:
        cal_diff = (ev_us_date - prev["us_date"]).days
        hrs_diff = ((ev_dt - prev["dt_utc"]).total_seconds() / 3600.0) if prev.get("dt_utc") else None
        if cal_diff == 1 or (hrs_diff is not None and 10.0 <= hrs_diff <= 38.0 and cal_diff <= 1):
            is_b2b = True
            b2b_type = f"{'Home' if prev['is_home'] else 'Away'}-{'Home' if is_home_tonight else 'Away'}"

    recent_3d = sum(1 for g in prior if 1 <= (ev_us_date - g["us_date"]).days <= 3)
    three_in_four = recent_3d >= 2 and is_b2b
    rest_days = 0 if is_b2b else max((min((ev_us_date - prev["us_date"]).days - 1, 4) if prev else 2), 0)

    road_trip_len = 0
    if not is_home_tonight:
        road_trip_len = 1
        for g in prior:
            if not g["is_home"]:
                road_trip_len += 1
            else:
                break

    east_travel = False
    if prev and rest_days <= 1:
        prev_host = team_abbr if prev["is_home"] else prev.get("opp_abbr", "")
        prev_tz = TEAM_GEO.get(prev_host, (-6, 0.0))[0]
        dest_tz = TEAM_GEO.get(venue_abbr, prev_tz)[0]
        if dest_tz - prev_tz >= 2:
            east_travel = True

    pts = 0.0
    if is_b2b:
        pts -= {"Away-Away": 3.1, "Home-Away": 2.9, "Away-Home": 1.6}.get(b2b_type, 1.5)
    if three_in_four:
        pts -= 1.1
    if road_trip_len >= 4:
        pts -= 1.1
    elif road_trip_len == 3:
        pts -= 0.6
    if east_travel:
        pts -= 0.7

    return {
        "is_b2b": is_b2b, "b2b_type": b2b_type, "three_in_four": three_in_four,
        "rest_days": rest_days, "road_trip_len": road_trip_len, "east_travel": east_travel, "fatigue_pts": round(pts, 2),
    }


def match_nba_team(espn_team_obj, team_stats_map):
    if not espn_team_obj:
        return None, {}
    short = (espn_team_obj.get("shortDisplayName") or "").lower()
    disp = (espn_team_obj.get("displayName") or "").lower()
    raw_abbr = (espn_team_obj.get("abbreviation") or "").upper()
    abbr = ESPN_TO_NBA_ABBR.get(raw_abbr, raw_abbr).lower()
    for tid, ts in team_stats_map.items():
        if ts["nickname"].lower() == short or ts["name"].lower() == disp or ts["abbr"].lower() == abbr:
            return tid, ts
    return None, {}


def extract_espn_odds(comp):
    odds_list = comp.get("odds") or []
    if not odds_list or not isinstance(odds_list[0], dict):
        return {"spread": None, "over_under": None, "home_ml": None, "away_ml": None}
    o = odds_list[0]
    ml = o.get("moneyline") or {}
    h_ml = parse_american_odds((o.get("homeTeamOdds") or {}).get("moneyLine")) or parse_american_odds(((ml.get("home") or {}).get("close") or {}).get("odds") or ((ml.get("home") or {}).get("open") or {}).get("odds"))
    a_ml = parse_american_odds((o.get("awayTeamOdds") or {}).get("moneyLine")) or parse_american_odds(((ml.get("away") or {}).get("close") or {}).get("odds") or ((ml.get("away") or {}).get("open") or {}).get("odds"))
    return {"spread": o.get("details"), "over_under": o.get("overUnder"), "home_ml": h_ml, "away_ml": a_ml}


def is_nba_cup_event(ev, comp):
    notes = " ".join((n.get("headline") or "") for n in (comp.get("notes") or []))
    season_slug = str(((ev.get("season") or {}).get("slug")) or "")
    blob = f"{notes} {season_slug}".lower()
    return ("nba cup" in blob) or ("in-season" in blob) or ("cup" in notes.lower())


def evaluate_event_prediction(
    ev, team_stats, roster_profiles, inj_data, not_submitted_ids, news_articles,
    team_schedule, returning_players=None, pit_net_cache=None, player_bundle=None, appearances=None,
):
    comp = (ev.get("competitions") or [{}])[0]
    status_obj = (comp.get("status") or {}).get("type") or {}
    raw_state = status_obj.get("state", "pre")
    state = "live" if raw_state == "in" else "ended" if raw_state == "post" else "upcoming"

    ev_dt = parse_iso_utc(ev.get("date"))
    pht_time = format_pht_time(ev.get("date"))
    status_text = (pht_time or status_obj.get("shortDetail") or "Scheduled") if state == "upcoming" else (f"Final · {pht_time}" if pht_time else "Final") if state == "ended" else (status_obj.get("shortDetail") or "In Progress")

    competitors = comp.get("competitors") or []
    home_c = next((c for c in competitors if c.get("homeAway") == "home"), {})
    away_c = next((c for c in competitors if c.get("homeAway") == "away"), {})
    h_team, a_team = home_c.get("team") or {}, away_c.get("team") or {}

    h_id, h_base = match_nba_team(h_team, team_stats)
    a_id, a_base = match_nba_team(a_team, team_stats)

    raw_h_abbr = (h_team.get("abbreviation") or "HOME").upper()
    raw_a_abbr = (a_team.get("abbreviation") or "AWAY").upper()
    h_abbr = h_base.get("abbr") or ESPN_TO_NBA_ABBR.get(raw_h_abbr, raw_h_abbr)
    a_abbr = a_base.get("abbr") or ESPN_TO_NBA_ABBR.get(raw_a_abbr, raw_a_abbr)
    h_nick = h_base.get("nickname", h_team.get("shortDisplayName", ""))
    a_nick = a_base.get("nickname", a_team.get("shortDisplayName", ""))

    def_prof = {
        "star_name": "", "star_share": 0.22, "active_talent": 80.0, "support_talent": 50.0,
        "active_def_sum": 20.0, "retention": 1.0, "supporting_net": 0.0,
        "best_defender": "", "best_def_score": 0.0,
        "talent_vs_avg": 0.0, "support_vs_avg": 0.0, "def_vs_avg": 0.0, "fragility_pen": 0.0,
    }
    h_prof = roster_profiles.get(h_id, def_prof)
    a_prof = roster_profiles.get(a_id, def_prof)
    active_inj_data = inj_data
    active_not_submitted = not_submitted_ids
    active_returning = returning_players
    now_utc = datetime.now(timezone.utc)
    cutoff_us_date = ev_dt.astimezone(US_ET).date() if ev_dt else datetime.now(US_ET).date()

    if state == "ended" and ev_dt and team_stats:
        if pit_net_cache is not None and cutoff_us_date in pit_net_cache:
            pit_net_lookup = pit_net_cache[cutoff_us_date]
        else:
            pit_net_lookup = {}
            for tid, ts in team_stats.items():
                sub = [g for g in ts.get("raw_logs", []) if g.get("date") and g["date"] < cutoff_us_date]
                pit_net_lookup[tid] = ((sum(g["pm"] for g in sub) / len(sub)) * (100.0 / max(ts.get("pace", 99.0), 90.0))) if sub else 0.0
            if pit_net_cache is not None:
                pit_net_cache[cutoff_us_date] = pit_net_lookup
        if h_id:
            h_base = _build_pit_team_stats(h_id, team_stats, cutoff_us_date, pit_net_lookup)
        if a_id:
            a_base = _build_pit_team_stats(a_id, team_stats, cutoff_us_date, pit_net_lookup)

        is_stale_past = (now_utc - ev_dt).total_seconds() > 86400
        if is_stale_past or (player_bundle and appearances):
            hist_inj, excl_pids = _build_historical_injuries_for_game(
                ev.get("id"), h_id, a_id, h_abbr, a_abbr, h_nick, a_nick,
                cutoff_us_date, player_bundle, appearances or {}, team_stats,
            )
            active_inj_data = hist_inj
            active_not_submitted = set()
            active_returning = set()
            if player_bundle:
                avg_act, avg_sup, avg_def = roster_profiles.get("_league_avgs", (80.0, 50.0, 20.0))
                hist_avail = _build_status_avail_map(hist_inj)
                all_p_vals = list(player_bundle.get("by_id", {}).values())
                if h_id:
                    h_players = [p for p in all_p_vals if p["team_id"] == h_id]
                    h_prof = _finalize_team_profile_vs_avg(
                        _compute_single_team_raw_profile(h_id, h_players, h_base.get("gp", 10), hist_avail, excl_pids.get(h_id)),
                        avg_act, avg_sup, avg_def,
                    )
                if a_id:
                    a_players = [p for p in all_p_vals if p["team_id"] == a_id]
                    a_prof = _finalize_team_profile_vs_avg(
                        _compute_single_team_raw_profile(a_id, a_players, a_base.get("gp", 10), hist_avail, excl_pids.get(a_id)),
                        avg_act, avg_sup, avg_def,
                    )

    h_stats = {**h_base, **h_prof}
    a_stats = {**a_base, **a_prof}

    def _l5_stats(st):
        try:
            parts = st.get("l5_record", "2-3").split("-")
            w, l = int(parts[0]), int(parts[1])
            return w, w + l
        except Exception:
            return 2, 5

    h_l5_w, h_l5_n = _l5_stats(h_stats)
    a_l5_w, a_l5_n = _l5_stats(a_stats)
    h_slumping = (h_l5_n >= 4 and h_l5_w <= 1)
    a_slumping = (a_l5_n >= 4 and a_l5_w <= 1)

    h_l5_dates = [g["date"] for g in h_stats.get("recent_logs", [])[:5] if g.get("date")]
    a_l5_dates = [g["date"] for g in a_stats.get("recent_logs", [])[:5] if g.get("date")]

    h_inj_pen, h_inj_notes = calc_team_injury_penalty(
        h_id, h_nick, h_stats.get("gp", 10), active_inj_data,
        is_slumping=h_slumping, returning_players=active_returning,
        appearances=appearances, team_l5_dates=h_l5_dates, cutoff_us_date=cutoff_us_date,
    )
    a_inj_pen, a_inj_notes = calc_team_injury_penalty(
        a_id, a_nick, a_stats.get("gp", 10), active_inj_data,
        is_slumping=a_slumping, returning_players=active_returning,
        appearances=appearances, team_l5_dates=a_l5_dates, cutoff_us_date=cutoff_us_date,
    )

    h_fat = calc_schedule_fatigue(h_stats, h_abbr, h_abbr, h_team.get("shortDisplayName", ""), True, ev_dt, team_schedule)
    a_fat = calc_schedule_fatigue(a_stats, a_abbr, h_abbr, a_team.get("shortDisplayName", ""), False, ev_dt, team_schedule)

    h_alt = TEAM_GEO.get(h_abbr, (-6, 0.0))[1]
    a_alt = TEAM_GEO.get(a_abbr, (-6, 0.0))[1]
    alt_edge = max(0.0, h_alt - a_alt)
    if alt_edge > 0 and (a_fat["is_b2b"] or a_fat["rest_days"] <= 1):
        alt_edge += 0.55

    def _dyn_power(st, loc_key, inj_n, is_slumping):
        ret = st.get("retention", 1.0)
        ret_scale = ret if ret < 0.90 else 1.0
        stale = ((ret <= 0.78 or inj_n >= 2) and is_slumping) or (ret <= 0.86)
        if stale:
            return (0.16 * st.get("sos_adj_net", 0.0) * ret_scale) + (0.44 * st.get("l5_sos_form", 0.0)) + (0.30 * st.get("l8_sos_form", 0.0)) + (0.10 * st.get(loc_key, 0.0)), True
        return (0.50 * st.get("sos_adj_net", 0.0) * ret_scale) + (0.20 * st.get("l8_sos_form", 0.0)) + (0.10 * st.get("l5_sos_form", 0.0)) + (0.20 * st.get(loc_key, 0.0)), False

    h_power, h_stale = _dyn_power(h_stats, "home_net", len(h_inj_notes), h_slumping)
    a_power, a_stale = _dyn_power(a_stats, "road_net", len(a_inj_notes), a_slumping)

    h_ret, a_ret = h_stats.get("retention", 1.0), a_stats.get("retention", 1.0)
    h_wp = h_stats.get("wins", 0) / max(h_stats.get("gp", 1), 1)
    a_wp = a_stats.get("wins", 0) / max(a_stats.get("gp", 1), 1)
    h_wp_eff = (min(h_wp, 0.42) if h_stale else h_wp) * min(max(h_ret, 0.65), 1.0)
    a_wp_eff = (min(a_wp, 0.42) if a_stale else a_wp) * min(max(a_ret, 0.65), 1.0)
    win_pct_edge = (h_wp_eff - a_wp_eff) * 3.0

    h_tal, a_tal = h_stats.get("talent_vs_avg", 0.0), a_stats.get("talent_vs_avg", 0.0)
    talent_diff = h_tal - a_tal
    support_diff = h_stats.get("support_vs_avg", 0.0) - a_stats.get("support_vs_avg", 0.0)
    talent_edge = max(min(talent_diff * 0.10, 3.0), -3.0)

    h_def_v, a_def_v = h_stats.get("def_vs_avg", 0.0), a_stats.get("def_vs_avg", 0.0)
    active_def_edge = max(min((h_def_v - a_def_v) * 0.22, 2.8), -2.8)
    h_team_def = (113.5 - h_stats.get("def_rating", 113.5)) * h_ret
    a_team_def = (113.5 - a_stats.get("def_rating", 113.5)) * a_ret
    def_rtg_edge = max(min((h_team_def - a_team_def) * 0.14, 1.8), -1.8)

    def_mismatch_adj, def_mismatch_note = 0.0, None
    if h_def_v <= -1.0 and a_def_v >= 2.5:
        def_mismatch_adj = -min((a_def_v - h_def_v) * 0.14, 1.0)
        def_mismatch_note = f"Defensive Mismatch Warning: {a_abbr} ({a_def_v:+.1f} Def) vs {h_abbr} ({h_def_v:+.1f} Def)"
    elif a_def_v <= -1.0 and h_def_v >= 2.5:
        def_mismatch_adj = min((h_def_v - a_def_v) * 0.14, 1.0)
        def_mismatch_note = f"Defensive Mismatch Warning: {h_abbr} ({h_def_v:+.1f} Def) vs {a_abbr} ({a_def_v:+.1f} Def)"

    hustle_edge = max(min((h_stats.get("hustle_edge", 0.0) - a_stats.get("hustle_edge", 0.0)) * 0.25, 1.0), -1.0)

    active_override, override_note = 0.0, None
    if (
        talent_diff >= 5.0 and support_diff >= 4.0 and h_ret >= 0.88 and h_l5_w >= 2
        and h_power < a_power and (h_l5_w >= a_l5_w or a_slumping or a_ret < 0.88)
    ):
        active_override = min((talent_diff * 0.16) + (support_diff * 0.10), 2.8)
        win_pct_edge *= 0.40
        override_note = f"Active-Lineup Override: {h_abbr} healthier & deeper tonight (+{active_override:.1f} pts, discounting stale record)"
    elif (
        talent_diff <= -5.0 and support_diff <= -4.0 and a_ret >= 0.88 and a_l5_w >= 2
        and a_power < h_power and (a_l5_w >= h_l5_w or h_slumping or h_ret < 0.88)
    ):
        active_override = -min((abs(talent_diff) * 0.16) + (abs(support_diff) * 0.10), 2.8)
        win_pct_edge *= 0.40
        override_note = f"Active-Lineup Override: {a_abbr} healthier & deeper tonight ({active_override:+.1f} pts, discounting stale record)"

    h_fraud = min(abs(h_tal) * 0.16, 2.8) if (h_power >= 1.0 and h_tal <= -4.0) else 0.0
    a_fraud = min(abs(a_tal) * 0.16, 2.8) if (a_power >= 1.0 and a_tal <= -4.0) else 0.0
    fraud_adj = a_fraud - h_fraud

    ff_edge = calc_four_factors_edge(h_stats, a_stats)
    h_luck = 0.0 if (h_stale and h_stats.get("shooting_luck_adj", 0.0) > 0) else h_stats.get("shooting_luck_adj", 0.0)
    a_luck = 0.0 if (a_stale and a_stats.get("shooting_luck_adj", 0.0) > 0) else a_stats.get("shooting_luck_adj", 0.0)
    luck_edge = h_luck - a_luck

    def _eff_frag(st, opp_st):
        fp = st.get("fragility_pen", 0.0)
        if fp <= 0:
            return 0.0
        hiding = max(0.0, min(1.0, (st.get("sos_adj_net", 0.0) + 3.0) / 4.0))
        opp_mult = 1.25 if (opp_st.get("def_rating", 113.5) <= 112.0 or opp_st.get("def_vs_avg", 0.0) >= 2.5) else 0.95
        return fp * hiding * opp_mult

    depth_edge = _eff_frag(a_stats, h_stats) - _eff_frag(h_stats, a_stats)
    clutch_edge = ((h_stats.get("clutch_win_pct", 0.5) - 0.5) - (a_stats.get("clutch_win_pct", 0.5) - 0.5)) * 2.0
    rest_diff = h_fat["rest_days"] - a_fat["rest_days"]
    fatigue_edge = h_fat["fatigue_pts"] - a_fat["fatigue_pts"] + alt_edge + (max(min(rest_diff * 0.40, 1.2), -1.2) if abs(rest_diff) >= 2 else 0.0)

    l5_edge = (h_l5_w - a_l5_w) * 0.25
    ff_mult = 0.45 * min(h_ret, a_ret)

    h_h2h = (h_stats.get("h2h_by_opp") or {}).get(a_id, [])
    h_h2h_w = sum(1 for g in h_h2h if g.get("wl") == "W")
    a_h2h_w = len(h_h2h) - h_h2h_w
    if h_h2h:
        avg_h2h_pm = sum(max(min(float(g.get("pm", g.get("my_pts", 0) - g.get("opp_pts", 0))), 16.0), -16.0) for g in h_h2h) / len(h_h2h)
        h2h_win_term = (h_h2h_w - a_h2h_w) * 0.70
        h2h_margin_term = avg_h2h_pm * 0.15 * min(len(h_h2h) / 2.0, 1.0)
        h2h_scale = max(0.55, min(h_ret, a_ret))
        h2h_edge = round(max(min((h2h_win_term + h2h_margin_term) * h2h_scale, 2.5), -2.5), 2)
    else:
        h2h_edge = 0.0

    proj_margin = (
        (h_power - a_power) + 1.6 + win_pct_edge + talent_edge + active_def_edge
        + def_rtg_edge + def_mismatch_adj + hustle_edge + active_override + fraud_adj
        + (ff_mult * ff_edge) + luck_edge + depth_edge + clutch_edge + fatigue_edge
        + l5_edge + h2h_edge + (a_inj_pen - h_inj_pen)
    )
    home_win_prob = max(1, min(99, round((1.0 / (1.0 + math.exp(-proj_margin * 0.13))) * 100.0)))
    away_win_prob = 100 - home_win_prob
    home_fair_odds, away_fair_odds = prob_to_fair_odds(home_win_prob), prob_to_fair_odds(away_win_prob)

    avg_pace = (h_stats.get("pace", 99.0) + a_stats.get("pace", 99.0)) / 2.0
    rtg_total = ((h_stats.get("off_rating", 112.0) + a_stats.get("def_rating", 112.0) + a_stats.get("off_rating", 112.0) + h_stats.get("def_rating", 112.0)) / 2.0) * (avg_pace / 100.0)
    ppg_total = (h_stats.get("l10_ppg", 112.0) + h_stats.get("opp_ppg", 112.0) + a_stats.get("l10_ppg", 112.0) + a_stats.get("opp_ppg", 112.0)) / 2.0
    base_total = (0.60 * rtg_total) + (0.40 * ppg_total) - ((h_inj_pen + a_inj_pen) * 0.45) - (1.2 if h_fat["is_b2b"] else 0.0) - (1.2 if a_fat["is_b2b"] else 0.0)

    proj_home_score = round((base_total + proj_margin) / 2.0)
    proj_away_score = round((base_total - proj_margin) / 2.0)
    if proj_home_score == proj_away_score:
        if proj_margin >= 0:
            proj_home_score += 1
        else:
            proj_away_score += 1
    proj_total = proj_home_score + proj_away_score

    season_gap = ((h_wp * 12.0) + (h_stats.get("sos_adj_net", 0.0) * 0.65)) - ((a_wp * 12.0) + (a_stats.get("sos_adj_net", 0.0) * 0.65))
    upset_tag, upset_note, is_upset_pick = None, None, False
    if abs(season_gap) >= 0.75:
        dog_is_home = season_gap < 0
        dog_abbr, fav_abbr = (h_abbr, a_abbr) if dog_is_home else (a_abbr, h_abbr)
        dog_prob = home_win_prob if dog_is_home else away_win_prob
        dog_margin = proj_margin if dog_is_home else -proj_margin

        dog_tal, fav_tal = (h_tal, a_tal) if dog_is_home else (a_tal, h_tal)
        dog_def, fav_def = (h_def_v, a_def_v) if dog_is_home else (a_def_v, h_def_v)
        dog_l5, fav_l5 = (h_l5_w, a_l5_w) if dog_is_home else (a_l5_w, h_l5_w)
        dog_fat, fav_fat = (h_fat["fatigue_pts"], a_fat["fatigue_pts"]) if dog_is_home else (a_fat["fatigue_pts"], h_fat["fatigue_pts"])
        dog_h2h_w, fav_h2h_w = (h_h2h_w, a_h2h_w) if dog_is_home else (a_h2h_w, h_h2h_w)
        fav_frag = a_stats.get("fragility_pen", 0.0) if dog_is_home else h_stats.get("fragility_pen", 0.0)

        dog_edges = []
        if dog_tal - fav_tal > 1.5:
            dog_edges.append("stronger active lineup")
        if dog_def - fav_def > 2.0:
            dog_edges.append("stronger defense")
        if dog_l5 > fav_l5:
            dog_edges.append("better L5 form")
        if h_h2h and dog_h2h_w > fav_h2h_w:
            dog_edges.append("season H2H series lead")
        if dog_fat - fav_fat > 0.8:
            dog_edges.append("rest/travel edge")
        if fav_frag >= 1.2:
            dog_edges.append("opponent no-help star fragility")

        if dog_margin >= 0.5 and dog_prob >= 52:
            is_upset_pick = True
            upset_tag = f"MODEL UPSET PICK: {dog_abbr} ({dog_prob}%)"
            upset_note = f"Model Upset Pick: {dog_abbr} (worse season profile than {fav_abbr}) projected to win by {dog_margin:.1f} ({', '.join(dog_edges) or 'active talent + form swing'})"
        elif dog_prob >= 43 and len(dog_edges) >= 2:
            upset_tag = f"MODEL UPSET WATCH: {dog_abbr} ({dog_prob}%)"
            upset_note = f"Model Upset Watch: {dog_abbr} carries upset risk ({dog_prob}%) via {', '.join(dog_edges)}"

    ref_dt = ev_dt if (state == "ended" and ev_dt) else now_utc
    game_news = []
    for a in news_articles:
        if not a.get("is_alert"):
            continue
        pub_dt = parse_iso_utc(a.get("published"))
        if pub_dt and (pub_dt > ref_dt or (ref_dt - pub_dt).total_seconds() > 172800):
            continue
        if (h_id and h_id in a["team_ids"]) or (a_id and a_id in a["team_ids"]):
            game_news.append({"title": a["title"], "source": a["source"], "tags": a["tags"], "url": a["url"]})
        if len(game_news) >= 3:
            break

    if h_h2h:
        lg_h2h = h_h2h[0]
        h2h_impact_lbl = f"{h_abbr} {h2h_edge:+.1f} pts" if h2h_edge >= 0 else f"{a_abbr} {abs(h2h_edge):+.1f} pts"
        h2h_line = f"Season H2H Series ({len(h_h2h)}g): {h_abbr} {h_h2h_w}-{a_h2h_w} {a_abbr} ({h2h_impact_lbl} | Last {lg_h2h['date']}: {a_abbr} {lg_h2h['opp_pts']} - {h_abbr} {lg_h2h['my_pts']})"
    else:
        h2h_line = "Season H2H Series: First meeting this season (0.0 pts)"

    reasons = [
        f"SOS-Adjusted Power: {h_abbr} ({h_power:+.1f}, SOS {h_stats.get('sos', 0):+.1f}) vs {a_abbr} ({a_power:+.1f}, SOS {a_stats.get('sos', 0):+.1f})",
        f"Active Lineup Talent (vs Avg): {h_abbr} ({h_tal:+.1f}, {int(h_ret*100)}% healthy) vs {a_abbr} ({a_tal:+.1f}, {int(a_ret*100)}% healthy)",
        f"Active Support Cast (#2-#8 vs Avg): {h_abbr} ({h_stats.get('support_vs_avg', 0):+.1f}) vs {a_abbr} ({a_stats.get('support_vs_avg', 0):+.1f})",
        f"Real Defense & Hustle: {h_abbr} (Def {h_def_v:+.1f}, Anchor: {h_stats.get('best_defender') or 'N/A'}) vs {a_abbr} (Def {a_def_v:+.1f}, Anchor: {a_stats.get('best_defender') or 'N/A'})",
        f"Four Factors & 3PT Clash: {h_abbr if ff_edge >= 0 else a_abbr} edge ({abs(ff_edge):.1f} raw pts) | 3PT Luck Swing: {luck_edge:+.1f} pts",
        f"Rest & Form: {h_abbr} (L5 {h_stats.get('l5_record', 'N/A')}, {h_fat['rest_days']}d rest) vs {a_abbr} (L5 {a_stats.get('l5_record', 'N/A')}, {a_fat['rest_days']}d rest)",
        h2h_line,
        f"Projected Score: {a_abbr} {proj_away_score} - {h_abbr} {proj_home_score} (Total: {proj_total})",
    ]
    if alt_edge > 0:
        reasons.append(f"{h_abbr} Home Altitude Edge (+{alt_edge:.1f} pts)")
    if def_mismatch_note:
        reasons.append(def_mismatch_note)
    if h_fraud > 0:
        reasons.append(f"{h_abbr} Weak Active Lineup Warning (record outpaces active player talent, -{h_fraud:.1f} pts)")
    if a_fraud > 0:
        reasons.append(f"{a_abbr} Weak Active Lineup Warning (record outpaces active player talent, -{a_fraud:.1f} pts)")
    if h_stats.get("fragility_pen", 0) >= 1.2:
        reasons.append(f"{h_abbr} No-Help Star Warning ({h_stats.get('star_name', 'Star')} carrying weak active cast)")
    if a_stats.get("fragility_pen", 0) >= 1.2:
        reasons.append(f"{a_abbr} No-Help Star Warning ({a_stats.get('star_name', 'Star')} carrying weak active cast)")
    if upset_note:
        reasons.insert(0, upset_note)
    if override_note:
        reasons.insert(0, override_note)

    for ab, fat in ((h_abbr, h_fat), (a_abbr, a_fat)):
        f_notes = []
        if fat["is_b2b"]:
            f_notes.append(f"{'3-in-4 ' if fat['three_in_four'] else ''}{fat['b2b_type'] or ''} B2B".strip())
        if fat["road_trip_len"] >= 3:
            f_notes.append(f"Road Game #{fat['road_trip_len']}")
        if fat["east_travel"]:
            f_notes.append("Eastward Travel")
        if f_notes:
            reasons.append(f"{ab} Schedule Fatigue ({fat['fatigue_pts']:+.1f} pts): {', '.join(f_notes)}")

    if h_id in active_not_submitted:
        reasons.append(f"Official NBA Injury Report: {h_abbr} NOT YET SUBMITTED")
    if a_id in active_not_submitted:
        reasons.append(f"Official NBA Injury Report: {a_abbr} NOT YET SUBMITTED")
    if h_inj_notes:
        reasons.append(f"{h_abbr} unbaked injury shock (-{h_inj_pen:.1f} pts): {', '.join(h_inj_notes[:5])}")
    if a_inj_notes:
        reasons.append(f"{a_abbr} unbaked injury shock (-{a_inj_pen:.1f} pts): {', '.join(a_inj_notes[:5])}")

    h_rec = (home_c.get("records") or [{}])[0].get("summary", f"{h_stats.get('wins', 0)}-{h_stats.get('losses', 0)}")
    a_rec = (away_c.get("records") or [{}])[0].get("summary", f"{a_stats.get('wins', 0)}-{a_stats.get('losses', 0)}")

    proj_winner = h_abbr if proj_margin >= 0 else a_abbr
    actual_winner, model_correct = None, None
    try:
        h_sc, a_sc = int(home_c.get("score") or 0), int(away_c.get("score") or 0)
        if state == "ended" and h_sc != a_sc:
            actual_winner = h_abbr if h_sc > a_sc else a_abbr
            model_correct = (proj_winner == actual_winner)
    except Exception:
        pass

    odds_info = extract_espn_odds(comp)
    return {
        "game_id": ev.get("id"), "state": state, "status_text": status_text,
        "is_nba_cup": is_nba_cup_event(ev, comp), "odds": odds_info,
        "upset_tag": upset_tag, "is_upset_pick": is_upset_pick, "h2h_edge": h2h_edge,
        "proj_total": proj_total, "proj_home_score": proj_home_score, "proj_away_score": proj_away_score,
        "actual_winner": actual_winner, "model_correct": model_correct, "news_alerts": game_news,
        "home": {
            "id": h_id, "tricode": h_abbr, "name": h_team.get("displayName", h_stats.get("name", "")),
            "record": h_rec, "l5": h_stats.get("l5_record", "N/A"), "score": home_c.get("score", "0"),
            "win_prob": home_win_prob, "fair_odds": home_fair_odds, "b2b": h_fat["is_b2b"],
            "b2b_type": h_fat["b2b_type"], "ml_odds": odds_info["home_ml"],
            "not_submitted": h_id in active_not_submitted,
        },
        "away": {
            "id": a_id, "tricode": a_abbr, "name": a_team.get("displayName", a_stats.get("name", "")),
            "record": a_rec, "l5": a_stats.get("l5_record", "N/A"), "score": away_c.get("score", "0"),
            "win_prob": away_win_prob, "fair_odds": away_fair_odds, "b2b": a_fat["is_b2b"],
            "b2b_type": a_fat["b2b_type"], "ml_odds": odds_info["away_ml"],
            "not_submitted": a_id in active_not_submitted,
        },
        "proj_winner": proj_winner, "proj_margin": round(abs(proj_margin), 1),
        "winner_prob": max(home_win_prob, away_win_prob),
        "winner_fair_odds": home_fair_odds if proj_margin >= 0 else away_fair_odds,
        "summary_line": f"Pick: {proj_winner} ({max(home_win_prob, away_win_prob)}%, by {round(abs(proj_margin), 1)}) | Score: {a_abbr} {proj_away_score} - {h_abbr} {proj_home_score} (Total: {proj_total})",
        "reasons": reasons,
    }


def _build_dynamic_context(include_history=False):
    team_stats = fetch_team_stats()
    inj_resp = fetch_injuries()
    inj_data = inj_resp.get("injuries", [])
    not_submitted = set((inj_resp.get("official_meta") or {}).get("not_submitted_team_ids", []))
    news_data = fetch_nba_news()
    min_limit_players, returning_players = extract_news_signals(news_data)
    team_gp_map = {tid: ts.get("gp", 10) for tid, ts in team_stats.items()}
    roster_profiles = compute_team_roster_profiles(team_gp_map, inj_data, min_limit_players, returning_players)
    appearances = fetch_player_game_appearances()
    player_bundle = fetch_all_player_stats() if include_history else None
    return team_stats, roster_profiles, inj_data, not_submitted, news_data.get("articles", []), returning_players, player_bundle, appearances


def fetch_player_logs_cached(player_id, season):
    key = (player_id, season)
    with _LOCKS["player_logs"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["player_logs"].get(key)
        if cached and (now_ts - cached["time"] < CACHE_TTL):
            return cached["data"]
    rows = first_dataset(playergamelog.PlayerGameLog(player_id=player_id, season=season, timeout=15))
    with _LOCKS["player_logs"]:
        CACHE["player_logs"][key] = {"time": datetime.now().timestamp(), "data": rows}
        if len(CACHE["player_logs"]) > 60:
            oldest = min(CACHE["player_logs"], key=lambda k: CACHE["player_logs"][k]["time"])
            CACHE["player_logs"].pop(oldest, None)
    return rows


def fetch_defender_matchups(player_id, opp_team_id, opp_nick, opp_abbr, season, inj_list):
    if not leagueseasonmatchups or not player_id or not opp_team_id:
        return []

    prev_season = get_prev_nba_season(season)
    cache_key = (player_id, opp_team_id, season)
    with _LOCKS["matchups"]:
        now_ts = datetime.now().timestamp()
        cached = CACHE["matchups"].get(cache_key)
        raw_rows = cached["data"] if (cached and (now_ts - cached["time"] < CACHE_TTL)) else None

    if raw_rows is None:
        raw_rows = []
        had_success = False
        for s_tag, s_str in (("Current", season), ("Last", prev_season)):
            try:
                rows = first_dataset(
                    leagueseasonmatchups.LeagueSeasonMatchups(
                        season=s_str,
                        per_mode_simple="Totals",
                        off_player_id_nullable=player_id,
                        def_team_id_nullable=opp_team_id,
                        timeout=15,
                    )
                )
                had_success = True
                for r in rows:
                    r_copy = dict(r)
                    r_copy["_season_tag"] = s_tag
                    raw_rows.append(r_copy)
                if s_tag == "Current" and sum(float(r.get("PARTIAL_POSS") or 0) for r in rows) >= 40.0:
                    break
                time.sleep(0.15)
            except Exception:
                continue

        if had_success:
            with _LOCKS["matchups"]:
                CACHE["matchups"][cache_key] = {"time": datetime.now().timestamp(), "data": raw_rows}
                if len(CACHE["matchups"]) > 60:
                    oldest = min(CACHE["matchups"], key=lambda k: CACHE["matchups"][k]["time"])
                    CACHE["matchups"].pop(oldest, None)

    try:
        all_p_by_id = fetch_all_player_stats().get("by_id", {})
    except Exception:
        all_p_by_id = {}

    inj_status_map = {}
    for inj in inj_list:
        inj_tid = inj.get("team_id")
        same_t = (inj_tid == opp_team_id) if (inj_tid is not None) else (bool(opp_nick) and inj.get("team_nickname") == opp_nick)
        if same_t:
            np = _canonical_norm(inj.get("norm_player") or inj.get("player", ""))
            inj_status_map[np] = inj.get("status", "Questionable")
            inj_status_map[strip_suffix(np)] = inj.get("status", "Questionable")

    agg = {}
    for r in raw_rows:
        did = r.get("DEF_PLAYER_ID")
        dname = r.get("DEF_PLAYER_NAME") or "Unknown"
        p_meta = all_p_by_id.get(did)
        if not p_meta or p_meta.get("team_id") != opp_team_id:
            continue

        poss = float(r.get("PARTIAL_POSS") or 0.0)
        if poss <= 0:
            continue
        w = 1.35 if r.get("_season_tag") == "Current" else 0.85
        d = agg.setdefault(did, {
            "def_id": did, "defender": dname,
            "poss": 0.0, "w_poss": 0.0, "pts": 0.0, "fgm": 0.0, "fga": 0.0,
            "fg3m": 0.0, "fg3a": 0.0, "sfl": 0.0, "w_fgm": 0.0, "w_fga": 0.0,
            "seasons": set(),
        })
        d["poss"] += poss
        d["w_poss"] += poss * w
        d["pts"] += float(r.get("PLAYER_PTS") or 0.0)
        d["fgm"] += float(r.get("MATCHUP_FGM") or 0.0)
        d["fga"] += float(r.get("MATCHUP_FGA") or 0.0)
        d["fg3m"] += float(r.get("MATCHUP_FG3M") or 0.0)
        d["fg3a"] += float(r.get("MATCHUP_FG3A") or 0.0)
        d["sfl"] += float(r.get("SFL") or 0.0)
        d["w_fgm"] += float(r.get("MATCHUP_FGM") or 0.0) * w
        d["w_fga"] += float(r.get("MATCHUP_FGA") or 0.0) * w
        d["seasons"].add(season[2:] if r.get("_season_tag") == "Current" else prev_season[2:])

    results = []
    for d in agg.values():
        if d["poss"] < 5.0:
            continue
        dn = _canonical_norm(d["defender"])
        st = inj_status_map.get(dn, inj_status_map.get(strip_suffix(dn), "Active"))
        results.append({
            "defender": d["defender"],
            "status": st,
            "poss": round(d["poss"], 1),
            "pts": int(round(d["pts"])),
            "fgm": int(round(d["fgm"])),
            "fga": int(round(d["fga"])),
            "fg_pct": round((d["fgm"] / d["fga"]) * 100.0, 1) if d["fga"] > 0 else 0.0,
            "fg3m": int(round(d["fg3m"])),
            "fg3a": int(round(d["fg3a"])),
            "fg3_pct": round((d["fg3m"] / d["fg3a"]) * 100.0, 1) if d["fg3a"] > 0 else 0.0,
            "sfl": int(round(d["sfl"])),
            "w_fgm": d["w_fgm"],
            "w_fga": d["w_fga"],
            "seasons": "/".join(sorted(d["seasons"], reverse=True)),
        })

    results.sort(key=lambda x: x["poss"], reverse=True)
    return results[:10]


@app.route("/")
def index():
    return send_from_directory(".", "index.html")


@app.route("/api/injuries")
def api_injuries():
    return jsonify(fetch_injuries())


@app.route("/api/news")
def api_news():
    try:
        team_stats = fetch_team_stats()
        playing_soon_ids = set()
        for ev in fetch_upcoming_espn_events(days_ahead=1):
            comp = (ev.get("competitions") or [{}])[0]
            if ((comp.get("status") or {}).get("type") or {}).get("state", "pre") == "post":
                continue
            for c in comp.get("competitors") or []:
                tid, _ = match_nba_team(c.get("team") or {}, team_stats)
                if tid:
                    playing_soon_ids.add(tid)

        news_data = fetch_nba_news()
        articles = [{**a, "playing_soon": any(tid in playing_soon_ids for tid in a.get("team_ids", []))} for a in news_data.get("articles", [])]
        return jsonify({"articles": articles, "transactions": news_data.get("transactions", []), "error": None})
    except Exception as e:
        return jsonify({"error": str(e), "articles": [], "transactions": []}), 500


@app.route("/api/accuracy")
def api_accuracy():
    try:
        try:
            days = max(1, min(14, int(request.args.get("days", 5))))
        except Exception:
            days = 5

        team_stats, roster_profiles, inj_data, not_submitted, news_articles, returning_players, player_bundle, appearances = _build_dynamic_context(include_history=True)
        today_pht = datetime.now(PHT).date()
        total = correct = upset_total = upset_correct = 0
        margin_errors, graded_games, pit_net_cache = [], [], {}

        for offset in range(days):
            d_pht = today_pht - timedelta(days=offset)
            events, team_schedule = fetch_espn_games_for_pht_date(d_pht)
            for ev in events:
                comp = (ev.get("competitions") or [{}])[0]
                if ((comp.get("status") or {}).get("type") or {}).get("state") != "post":
                    continue
                pred = evaluate_event_prediction(
                    ev, team_stats, roster_profiles, inj_data, not_submitted, news_articles,
                    team_schedule, returning_players, pit_net_cache=pit_net_cache,
                    player_bundle=player_bundle, appearances=appearances,
                )
                if pred["actual_winner"] is None:
                    continue

                total += 1
                correct += int(bool(pred["model_correct"]))
                if pred["is_upset_pick"]:
                    upset_total += 1
                    upset_correct += int(bool(pred["model_correct"]))

                try:
                    signed_proj = pred["proj_margin"] if pred["proj_winner"] == pred["home"]["tricode"] else -pred["proj_margin"]
                    signed_act = int(pred["home"]["score"]) - int(pred["away"]["score"])
                    margin_errors.append(abs(signed_proj - signed_act))
                except Exception:
                    pass

                graded_games.append({
                    "date_pht": d_pht.strftime("%Y-%m-%d"),
                    "matchup": f"{pred['away']['tricode']} @ {pred['home']['tricode']}",
                    "score": f"{pred['away']['score']} - {pred['home']['score']}",
                    "proj_winner": pred["proj_winner"], "winner_prob": pred["winner_prob"],
                    "actual_winner": pred["actual_winner"], "correct": pred["model_correct"],
                    "upset_pick": pred["is_upset_pick"],
                })

        return jsonify({
            "days": days, "total": total, "correct": correct,
            "win_pct": round((correct / total) * 100.0, 1) if total else 0.0,
            "upset_total": upset_total, "upset_correct": upset_correct,
            "upset_pct": round((upset_correct / upset_total) * 100.0, 1) if upset_total else 0.0,
            "avg_margin_err": round(sum(margin_errors) / len(margin_errors), 1) if margin_errors else None,
            "note": "Evaluated using point-in-time team logs, NBA archive injury PDFs / ESPN DNP boxscores, and LeagueGameLog('P') appearances.",
            "games": graded_games[:40],
        })
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/api/players/list")
def api_players_list():
    try:
        all_p = fetch_all_player_stats().get("by_id", {})
        team_stats = fetch_team_stats()
        upcoming_team_ids = set()
        for ev in fetch_upcoming_espn_events(days_ahead=1):
            comp = (ev.get("competitions") or [{}])[0]
            if ((comp.get("status") or {}).get("type") or {}).get("state", "pre") == "post":
                continue
            for c in comp.get("competitors") or []:
                tid, _ = match_nba_team(c.get("team") or {}, team_stats)
                if tid:
                    upcoming_team_ids.add(tid)

        plist = [
            {
                "name": p["name"], "team": p["team_abbr"], "team_id": p["team_id"],
                "ppg": round(p["ppg"], 1), "rpg": round(p["rpg"], 1), "apg": round(p["apg"], 1),
                "fg3m": round(p["fg3m"], 1), "stl": round(p["stl"], 1), "blk": round(p["blk"], 1),
                "playing_soon": p["team_id"] in upcoming_team_ids,
            }
            for p in all_p.values() if p["mpg"] >= 8.0
        ]
        plist.sort(key=lambda x: (not x["playing_soon"], -x["ppg"]))
        teams_list = sorted(
            [{"abbr": t["abbr"], "name": t["name"], "playing_soon": t["team_id"] in upcoming_team_ids} for t in team_stats.values()],
            key=lambda x: (not x["playing_soon"], x["name"]),
        )
        return jsonify({"players": plist, "teams": teams_list})
    except Exception as e:
        return jsonify({"error": str(e), "players": [], "teams": []}), 500


@app.route("/api/today-games")
def api_today_games():
    try:
        date_param = request.args.get("date", "").strip()
        if date_param:
            try:
                target_pht_date = datetime.strptime(date_param, "%Y-%m-%d").date()
            except ValueError:
                return jsonify({"error": "Invalid date format. Use YYYY-MM-DD.", "games": []}), 400
        else:
            target_pht_date = datetime.now(PHT).date()

        events, team_schedule = fetch_espn_games_for_pht_date(target_pht_date)
        has_ended = any(
            (((ev.get("competitions") or [{}])[0].get("status") or {}).get("type") or {}).get("state") == "post"
            for ev in events
        )
        team_stats, roster_profiles, inj_data, not_submitted, news_articles, returning_players, player_bundle, appearances = _build_dynamic_context(include_history=has_ended)
        pit_net_cache = {}

        games = [
            evaluate_event_prediction(
                ev, team_stats, roster_profiles, inj_data, not_submitted, news_articles,
                team_schedule, returning_players, pit_net_cache=pit_net_cache,
                player_bundle=player_bundle, appearances=appearances,
            )
            for ev in events
        ]
        ended = [g for g in games if g["state"] == "ended" and g["model_correct"] is not None]
        ended_correct = sum(1 for g in ended if g["model_correct"])

        games.sort(key=lambda x: {"live": 0, "upcoming": 1, "ended": 2}.get(x["state"], 1))
        return jsonify({
            "games": games,
            "date_pht": target_pht_date.strftime("%Y-%m-%d"),
            "date_label": target_pht_date.strftime("%A, %b %d, %Y"),
            "slate_accuracy": {
                "total": len(ended), "correct": ended_correct,
                "win_pct": round((ended_correct / len(ended)) * 100.0, 1) if ended else None,
            },
        })
    except Exception as e:
        return jsonify({"error": str(e), "games": []}), 500


@app.route("/api/players/search")
def api_player_search():
    raw_q = normalize_name(request.args.get("q", ""))
    if len(raw_q) < 2:
        return jsonify({"players": []})
    q = PLAYER_ALIASES.get(raw_q, raw_q)
    active = players.get_active_players()
    exact = [p for p in active if normalize_name(p["full_name"]) in (raw_q, q)]
    starts = [p for p in active if (normalize_name(p["full_name"]).startswith(raw_q) or normalize_name(p["full_name"]).startswith(q)) and p not in exact]
    contains = [p for p in active if (raw_q in normalize_name(p["full_name"]) or q in normalize_name(p["full_name"])) and p not in exact and p not in starts]
    return jsonify({"players": (exact + starts + contains)[:10]})


@app.route("/api/player-analysis", methods=["POST"])
def api_player_analysis():
    body = request.get_json(silent=True) or {}
    player_name = str(body.get("player_name", "")).strip()
    stat_type = str(body.get("stat_type", "PTS")).strip().upper()
    if stat_type not in {"PTS", "REB", "AST", "FG3M", "STL", "BLK", "PRA"}:
        return jsonify({"error": f"Unsupported stat_type '{stat_type}'."}), 400
    if not player_name:
        return jsonify({"error": "player_name is required."}), 400

    try:
        line = float(body.get("line", 20.5))
    except Exception:
        return jsonify({"error": "Invalid line value."}), 400

    parsed_odds = parse_american_odds(body.get("odds", -115))
    odds = float(parsed_odds if is_valid_american_odds(parsed_odds) else -115)

    raw_norm_q = normalize_name(player_name)
    norm_q = PLAYER_ALIASES.get(raw_norm_q, raw_norm_q)
    nosuf_q = strip_suffix(norm_q)
    active = players.get_active_players()
    exact = [p for p in active if normalize_name(p["full_name"]) == norm_q or strip_suffix(normalize_name(p["full_name"])) == nosuf_q]
    starts = [p for p in active if normalize_name(p["full_name"]).startswith(norm_q) and p not in exact]
    contains = [p for p in active if norm_q in normalize_name(p["full_name"]) and p not in exact and p not in starts]
    matches = exact or starts or contains
    if not matches:
        return jsonify({"error": f"No active NBA player found matching '{player_name}'."}), 404

    player = matches[0]
    season = get_current_nba_season()
    prev_season = get_prev_nba_season(season)
    try:
        logs = fetch_player_logs_cached(player["id"], season)
    except Exception as e:
        return jsonify({"error": f"NBA API error: {str(e)}"}), 500

    if not logs:
        return jsonify({"error": f"No games played yet this season ({season}) for {player['full_name']}."}), 404

    def _parse_log_row(g, s_label):
        val = float(g.get("PTS") or 0) + float(g.get("REB") or 0) + float(g.get("AST") or 0) if stat_type == "PRA" else float(g.get(stat_type) or 0)
        fgm, fga = float(g.get("FGM") or 0), float(g.get("FGA") or 0)
        fg3a, fta = float(g.get("FG3A") or 0), float(g.get("FTA") or 0)
        return {
            "date": g["GAME_DATE"], "season": s_label, "matchup": g.get("MATCHUP") or "", "wl": g.get("WL") or "",
            "min": round(parse_minutes(g.get("MIN")), 1), "fgm": fgm, "fga": fga,
            "fg_pct": float(g.get("FG_PCT") or 0), "fg3a": fg3a, "fta": fta,
            "plus_minus": float(g.get("PLUS_MINUS") or 0), "val": val, "hit": val > line,
        }

    game_history = [_parse_log_row(g, season) for g in logs]

    vals = [g["val"] for g in game_history]
    mins = [g["min"] for g in game_history]
    l3_avg, l5_avg, l10_vals = sum(vals[:3]) / len(vals[:3]), sum(vals[:5]) / len(vals[:5]), vals[:10]
    l10_avg, season_avg = sum(l10_vals) / len(l10_vals), sum(vals) / len(vals)

    l3_min = sum(mins[:3]) / len(mins[:3])
    l10_min = sum(mins[:10]) / len(mins[:10])
    season_min = sum(mins) / len(mins)

    sorted_l10 = sorted(l10_vals)
    mid = len(sorted_l10) // 2
    l10_median = (sorted_l10[mid - 1] + sorted_l10[mid]) / 2.0 if len(sorted_l10) % 2 == 0 else sorted_l10[mid]
    l10_floor = sorted_l10[min(1, len(sorted_l10) - 1)]

    recent_12_min = mins[:12]
    ws_m = [0.82 ** i for i in range(len(recent_12_min))]
    w_recent_min = sum(m * w for m, w in zip(recent_12_min, ws_m)) / sum(ws_m)
    base_min = (0.72 * w_recent_min) + (0.28 * season_min)

    valid_rates = [(g["val"] / g["min"]) for g in game_history if g["min"] >= 8.0]
    if valid_rates:
        r12 = valid_rates[:12]
        ws_r = [0.82 ** i for i in range(len(r12))]
        w_recent_rate = sum(r * w for r, w in zip(r12, ws_r)) / sum(ws_r)
        season_rate = sum(valid_rates) / len(valid_rates)
        base_rate = (0.72 * w_recent_rate) + (0.28 * season_rate)
    else:
        base_rate = season_avg / max(season_min, 1.0)

    player_fg_pct = sum(g["fgm"] for g in game_history) / max(sum(g["fga"] for g in game_history), 1.0)

    trend_diff = l3_avg - l10_avg
    trend = "HOT (Trending Up)" if trend_diff >= 1.5 else "COLD (Trending Down)" if trend_diff <= -1.5 else "STEADY"

    auto_reasons = []
    min_mult, rate_mult = 1.0, 1.0
    lg = game_history[0]
    auto_reasons.append(f"Last Game ({lg['matchup']}): {lg['val']:.0f} {stat_type} in {lg['min']} min ({int(lg['fga'])} FGA, {lg['fg_pct']*100:.0f}% FG)")

    if lg["min"] >= 39.0:
        min_mult -= 0.025
        auto_reasons.append(f"Last Game Heavy Workload ({lg['min']} min) -> slight minutes fatigue (-2.5% min)")
    elif lg["min"] <= l10_min - 6.0 and abs(lg["plus_minus"]) >= 16:
        min_mult += 0.02
        auto_reasons.append(f"Last Game Rested Early in Blowout ({lg['min']} min) -> fresh legs (+2.0% min)")

    l10_fga = sum(g["fga"] for g in game_history[:10]) / len(game_history[:10])
    if stat_type in ("PTS", "FG3M", "PRA") and lg["fga"] >= l10_fga + 2.0 and lg["fg_pct"] < 0.38:
        rate_mult += 0.045
        auto_reasons.append(f"Last Game Cold Shooting on High Volume ({int(lg['fga'])} FGA, {lg['fg_pct']*100:.0f}% FG) -> Bounce-Back (+4.5% rate)")

    if l3_min - l10_min >= 2.5:
        min_mult += 0.04
        auto_reasons.append(f"Minutes Trending UP: {l3_min:.1f} min L3 vs {l10_min:.1f} min L10 (+4.0% min)")
    elif l3_min - l10_min <= -2.5:
        min_mult -= 0.04
        auto_reasons.append(f"Minutes Trending DOWN: {l3_min:.1f} min L3 vs {l10_min:.1f} min L10 (-4.0% min)")

    if l10_min >= 30.0 and l10_fga >= 14.5:
        role_tag = "STAR SCORER SPOT"
    elif l10_min >= 26.0:
        role_tag = "SOLID ROTATION"
    else:
        role_tag = "VOLATILE / BENCH MINUTES"

    try:
        all_p_bundle = fetch_all_player_stats()
    except Exception:
        all_p_bundle = {}
    p_meta = lookup_player_meta(player["full_name"], all_p_bundle)
    player_team_id = p_meta.get("team_id")
    first_parts = (logs[0].get("MATCHUP") or "").split()
    player_team_abbr = p_meta.get("team_abbr") or (first_parts[0] if first_parts else "")
    player_team_nick = ""
    for t in teams.get_teams():
        if t["id"] == player_team_id or t["abbreviation"] == player_team_abbr:
            player_team_id, player_team_nick = t["id"], t["nickname"].lower()
            break

    inj_resp = fetch_injuries()
    inj_list = inj_resp.get("injuries", [])
    not_submitted = set((inj_resp.get("official_meta") or {}).get("not_submitted_team_ids", []))
    news_data = fetch_nba_news()
    news_articles = news_data.get("articles", [])
    min_limit_players, returning_players = extract_news_signals(news_data)

    opponent_id, opp_abbr, opp_nick, next_ev, next_ev_dt = None, None, "", None, None
    team_stats_map, roster_profiles = {}, {}
    try:
        team_stats_map = fetch_team_stats()
        roster_profiles = compute_team_roster_profiles({tid: ts.get("gp", 10) for tid, ts in team_stats_map.items()}, inj_list, min_limit_players, returning_players)
        for ev in fetch_upcoming_espn_events(days_ahead=3):
            comp = (ev.get("competitions") or [{}])[0]
            if ((comp.get("status") or {}).get("type") or {}).get("state", "pre") == "post":
                continue
            comps = comp.get("competitors") or []
            h_id, h_ts = match_nba_team((next((c for c in comps if c.get("homeAway") == "home"), {})).get("team") or {}, team_stats_map)
            a_id, a_ts = match_nba_team((next((c for c in comps if c.get("homeAway") == "away"), {})).get("team") or {}, team_stats_map)
            pht_time = format_pht_time(ev.get("date"))
            if h_id == player_team_id:
                opponent_id, opp_abbr, opp_nick, next_ev, next_ev_dt = a_id, a_ts.get("abbr"), a_ts.get("nickname", "").lower(), ev, parse_iso_utc(ev.get("date"))
                rate_mult += 0.02
                auto_reasons.append(f"Next Home Game vs {opp_abbr} ({pht_time}) (+2.0% rate)")
                break
            if a_id == player_team_id:
                opponent_id, opp_abbr, opp_nick, next_ev, next_ev_dt = h_id, h_ts.get("abbr"), h_ts.get("nickname", "").lower(), ev, parse_iso_utc(ev.get("date"))
                rate_mult -= 0.015
                auto_reasons.append(f"Next Away Game @ {opp_abbr} ({pht_time}) (-1.5% rate)")
                break
    except Exception:
        pass

    is_b2b = False
    latest_date = parse_game_date(logs[0].get("GAME_DATE"))
    if next_ev_dt and latest_date and (next_ev_dt.astimezone(US_ET).date() - latest_date).days == 1:
        is_b2b = True
        min_mult -= 0.025
        rate_mult -= 0.02
        auto_reasons.append("Back-to-Back Fatigue: Played yesterday & plays next slate (-2.5% min, -2.0% rate)")

    norm_p = _canonical_norm(player["full_name"])
    nosuf_p = strip_suffix(norm_p)
    if len(game_history) >= 2:
        d0, d1 = parse_game_date(game_history[0]["date"]), parse_game_date(game_history[1]["date"])
        if d0 and d1 and (d0 - d1).days >= 12 and game_history[0]["min"] <= l10_min - 3.0:
            min_mult -= 0.06
            auto_reasons.append("Recent Return Ramp-Up (returned from extended absence on lighter mins, -6.0% min)")

    if opponent_id and opponent_id in team_stats_map:
        opp, opp_prof = team_stats_map[opponent_id], roster_profiles.get(opponent_id, {})
        opp_adj = (((opp["def_rating"] - 113.5) / 113.5) * 0.55) + (((opp["pace"] - 99.0) / 99.0) * 0.50) - (opp_prof.get("def_vs_avg", 0.0) * 0.0045)
        rate_mult += opp_adj
        auto_reasons.append(f"Opponent {opp['abbr']} Pace ({opp['pace']}), DefRtg ({opp['def_rating']}) & Anchor {opp_prof.get('best_defender') or 'N/A'} ({opp_adj*100:+.1f}% rate)")

    if next_ev and team_stats_map:
        try:
            ev_pht_date = next_ev_dt.astimezone(PHT).date() if next_ev_dt else datetime.now(PHT).date()
            _, team_sched = fetch_espn_games_for_pht_date(ev_pht_date)
            gp_pred = evaluate_event_prediction(next_ev, team_stats_map, roster_profiles, inj_list, not_submitted, news_articles, team_sched, returning_players)
            spread, cup = gp_pred["proj_margin"], gp_pred["is_nba_cup"]
            if spread >= 20.0:
                pen = 0.025 if cup else 0.055
                min_mult -= pen
                auto_reasons.append(f"High Blowout Risk ({gp_pred['proj_winner']} by {spread}{' · NBA Cup' if cup else ''}) -> Q4 benching risk (-{pen*100:.1f}% min)")
            elif spread >= 16.0:
                pen = 0.01 if cup else 0.025
                min_mult -= pen
                auto_reasons.append(f"Moderate Blowout Risk ({gp_pred['proj_winner']} by {spread}{' · NBA Cup' if cup else ''}) -> slight Q4 rest risk (-{pen*100:.1f}% min)")
        except Exception:
            pass

    h2h_games, curr_h2h, prev_h2h = [], [], []
    h2h_rate_adj = 0.0
    if opp_abbr:
        for g in game_history:
            parts = (g.get("matchup") or "").split()
            if len(parts) >= 2 and parts[-1] == opp_abbr and parts[0] == player_team_abbr:
                curr_h2h.append(g)
        h2h_games.extend(curr_h2h)
        try:
            prev_logs = fetch_player_logs_cached(player["id"], prev_season)
            for g in prev_logs:
                parts = (g.get("MATCHUP") or "").split()
                if parts and parts[-1] == opp_abbr:
                    prev_h2h.append(_parse_log_row(g, prev_season))
            h2h_games.extend(prev_h2h[:5])
        except Exception:
            pass

        min_thresh = max(12.0, season_min * 0.40)
        weighted_h2h = [(g["val"] / g["min"], 1.0) for g in curr_h2h if g["min"] >= min_thresh]
        weighted_h2h.extend((g["val"] / g["min"], 0.45) for g in prev_h2h[:5] if g["min"] >= min_thresh)
        if weighted_h2h and base_rate > 0:
            total_w = sum(w for _, w in weighted_h2h)
            h2h_rate = sum(r * w for r, w in weighted_h2h) / total_w
            shrink = total_w / (total_w + 4.5)
            h2h_rate_adj = max(min(((h2h_rate / base_rate) - 1.0) * shrink, 0.08), -0.08)
            rate_mult += h2h_rate_adj

        if curr_h2h:
            curr_vals = [str(int(g["val"])) if g["val"].is_integer() else str(g["val"]) for g in curr_h2h]
            auto_reasons.append(f"Vs {opp_abbr} this season: {', '.join(curr_vals)} ({sum(1 for g in curr_h2h if g['hit'])}/{len(curr_h2h)} Green, {h2h_rate_adj*100:+.1f}% rate)")
        elif h2h_games:
            prev_avg = sum(g["val"] for g in h2h_games) / len(h2h_games)
            auto_reasons.append(f"Vs {opp_abbr} last season ({len(h2h_games)}g): {prev_avg:.1f} {stat_type} avg ({h2h_rate_adj*100:+.1f}% rate)")

    defender_matchups = []
    if opponent_id:
        try:
            defender_matchups = fetch_defender_matchups(player["id"], opponent_id, opp_nick, opp_abbr, season, inj_list)
            active_w_fgm = active_w_fga = 0.0
            for dm in defender_matchups:
                st_l = (dm["status"] or "").lower()
                if "out" in st_l:
                    continue
                avail_w = 0.25 if "doubtful" in st_l else 0.70 if ("questionable" in st_l or "day-to-day" in st_l) else 1.0
                active_w_fgm += dm["w_fgm"] * avail_w
                active_w_fga += dm["w_fga"] * avail_w
            if stat_type in ("PTS", "FG3M", "PRA") and active_w_fga >= 12.0:
                m_fg = active_w_fgm / active_w_fga
                shrink = min(active_w_fga / 40.0, 1.0)
                def_m_adj = max(min((m_fg - player_fg_pct) * 0.45 * shrink, 0.06), -0.06)
                rate_mult += def_m_adj
                auto_reasons.append(f"Active {opp_abbr} Defender Matchup ({m_fg*100:.1f}% FG vs {player_fg_pct*100:.1f}% season on {active_w_fga:.0f} FGA -> {def_m_adj*100:+.1f}% rate)")
        except Exception:
            pass

    missing_rate_load, missing_ppg, missing_teammates = 0.0, 0.0, []
    self_min_factor, self_rate_factor, self_cap = 1.0, 1.0, None

    for inj in inj_list:
        inj_n = _canonical_norm(inj.get("norm_player") or inj.get("player", ""))
        if inj_n == norm_p or strip_suffix(inj_n) == nosuf_p:
            st = (inj.get("status") or "").lower()
            if "out" in st:
                self_min_factor = self_rate_factor = 0.0
                auto_reasons.append(f"PLAYER IS OUT ({inj.get('details') or inj.get('status')})")
            elif "doubtful" in st:
                self_min_factor, self_rate_factor, self_cap = 0.55, 0.85, 0.80
                auto_reasons.append("Self Injury: Doubtful (heavily discounted)")
            elif "questionable" in st or "day-to-day" in st:
                self_min_factor, self_rate_factor = 0.94, 0.94
                auto_reasons.append("Self Injury: Questionable (-6.0% min, -6.0% rate)")
            elif "probable" in st:
                self_rate_factor = 0.97
                auto_reasons.append("Self Injury: Probable (-3.0% rate)")
        else:
            inj_tid = inj.get("team_id")
            if player_team_id is not None and inj_tid is not None:
                same_team = (inj_tid == player_team_id)
            else:
                same_team = bool(player_team_nick) and inj.get("team_nickname") == player_team_nick
            if same_team:
                st = (inj.get("status") or "").lower()
                if "out" in st or "doubtful" in st:
                    ppg, apg, rpg, fg3m = float(inj.get("ppg") or 0), float(inj.get("apg") or 0), float(inj.get("rpg") or 0), float(inj.get("fg3m") or 0)
                    if ppg >= 6.0 or apg >= 3.0 or rpg >= 4.0:
                        missing_ppg += ppg
                        if stat_type in ("PTS", "PRA"):
                            missing_rate_load += ppg * 0.0048
                        elif stat_type == "AST":
                            missing_rate_load += (apg * 0.020) + (ppg * 0.0018)
                        elif stat_type == "REB":
                            missing_rate_load += (rpg * 0.015) + (ppg * 0.0015)
                        elif stat_type == "FG3M":
                            missing_rate_load += (fg3m * 0.028) + (ppg * 0.0022)
                        else:
                            missing_rate_load += ppg * 0.0022
                        missing_teammates.append(f"{inj['player']} ({ppg:.1f} PPG)")

    if norm_p in min_limit_players or nosuf_p in min_limit_players:
        self_min_factor = min(self_min_factor, 0.78)
        auto_reasons.append("Trusted News Alert: Minutes restriction / limit reported (-22.0% min)")
    elif norm_p in returning_players or nosuf_p in returning_players:
        if self_min_factor <= 0.55:
            self_min_factor, self_rate_factor, self_cap = 0.86, 0.96, None
        else:
            self_min_factor = min(self_min_factor, 0.94)
            self_rate_factor = min(self_rate_factor, 0.97)
        auto_reasons.append("Trusted News Alert: Player returning / cleared (ramp-up buffer applied)")

    now_utc = datetime.now(timezone.utc)
    player_news_alerts = []
    for a in news_articles:
        pub_dt = parse_iso_utc(a.get("published"))
        if pub_dt and (now_utc - pub_dt).total_seconds() > 172800:
            continue
        if any(_canonical_norm(pn) in (norm_p, nosuf_p) or strip_suffix(_canonical_norm(pn)) == nosuf_p for pn in a.get("players", [])):
            player_news_alerts.append({"title": a["title"], "source": a["source"], "tags": a["tags"], "url": a["url"]})
        if len(player_news_alerts) >= 3:
            break

    breakout_alert = False
    if missing_rate_load > 0 and self_min_factor > 0:
        min_bump = min(missing_ppg * 0.0015, 0.06)
        min_mult += min_bump
        cap_r = 0.28 if stat_type in ("PTS", "PRA") else 0.26 if stat_type in ("AST", "FG3M") else 0.22 if stat_type == "REB" else 0.14
        rate_boost = min(missing_rate_load, cap_r)
        rate_mult += rate_boost
        if missing_ppg >= 35.0:
            breakout_alert = True
            auto_reasons.append(f"BREAKOUT SPOT: {missing_ppg:.1f} teammate PPG OUT ({', '.join(missing_teammates[:3])}) -> +{min_bump*100:.1f}% min & +{rate_boost*100:.1f}% {stat_type}/min")
        else:
            auto_reasons.append(f"Teammates OUT ({', '.join(missing_teammates[:2])}) -> +{min_bump*100:.1f}% min & +{rate_boost*100:.1f}% {stat_type}/min")

    min_ceiling_cap = min(max(l10_min + 5.0, 36.0), 40.5)
    proj_min = round(max(0.0, min(base_min * max(min_mult, 0.0) * self_min_factor, min_ceiling_cap)), 1)
    effective_rate_mult = max(rate_mult, 0.0) * self_rate_factor
    if self_cap is not None:
        effective_rate_mult = min(effective_rate_mult, self_cap)

    projected_stat = round(max(proj_min * base_rate * effective_rate_mult, 0.0), 1)
    is_out_zero = (proj_min <= 0.0 or effective_rate_mult <= 0.0)

    sample = vals[:15]
    mean_s = sum(sample) / len(sample)
    std_dev = max(math.sqrt(sum((x - mean_s) ** 2 for x in sample) / max(len(sample) - 1, 1)), 0.7 if stat_type in ("FG3M", "STL", "BLK") else 1.5)
    ceiling_90 = round(projected_stat + (1.28 * std_dev), 1) if not is_out_zero else 0.0

    l10_hits = sum(1 for g in game_history[:10] if g["hit"])
    repeat_score = int((l10_hits / max(len(game_history[:10]), 1)) * 50) + (20 if l10_median > line else 0) + (15 if l10_floor >= line * 0.85 else 0) + (15 if std_dev <= max(line * 0.25, 2.5) else 0)
    repeat_notes = [f"Minutes-First Projection: {proj_min} min (L10 avg {l10_min:.1f}) x {base_rate * effective_rate_mult:.2f} {stat_type}/min"]
    if len(curr_h2h) >= 2:
        h2h_hits = sum(1 for g in curr_h2h if g["hit"])
        if h2h_hits / len(curr_h2h) >= 0.66:
            repeat_score += 6
            repeat_notes.append(f"Strong H2H history vs {opp_abbr} ({h2h_hits}/{len(curr_h2h)} over)")
        elif h2h_hits == 0:
            repeat_score -= 6
            repeat_notes.append(f"0/{len(curr_h2h)} vs {opp_abbr} this season")
    if vals[0] > season_avg + (1.4 * std_dev):
        repeat_score -= 12
        repeat_notes.append("Last game was a big spike — slight cool-down risk unless teammates remain OUT")
    elif game_history[0]["hit"] and len(game_history) > 1 and game_history[1]["hit"]:
        repeat_notes.append("Hit in back-to-back games already")
    if is_b2b:
        repeat_score -= 10
        repeat_notes.append("Back-to-back fatigue lowers repeat odds")
    if breakout_alert:
        repeat_score += 10
        repeat_notes.append("Depleted roster gives high shot/minute upside tonight")
    if len(l10_vals) >= 10 and l10_floor > line:
        repeat_notes.append(f"Safe floor: cleared > {line} in at least 9 of last 10")
    else:
        repeat_notes.append(f"80% recent floor: {l10_floor} | 90% Hot-Night Ceiling: {ceiling_90}")

    repeat_score = max(0, min(100, repeat_score)) if not is_out_zero else 0
    repeat_label = "HIGH" if repeat_score >= 70 else "MEDIUM" if repeat_score >= 45 else "RISKY"

    if is_out_zero:
        over_prob, under_prob = 0.0, 0.0
    elif stat_type in ("FG3M", "STL", "BLK"):
        pois_over = poisson_over_prob(line, projected_stat)
        pois_under = poisson_under_prob(line, projected_stat)
        emp_over = (sum(1 for v in sample if v > line) / len(sample)) * 100.0
        emp_under = (sum(1 for v in sample if v < line) / len(sample)) * 100.0
        over_prob = round(min(max((0.75 * pois_over) + (0.25 * emp_over), 0.0), 97.0), 1)
        under_prob = round(min(max((0.75 * pois_under) + (0.25 * emp_under), 0.0), 97.0), 1)
    else:
        is_int_line = float(line).is_integer()
        cutoff_over = (math.floor(line) + 0.5) if is_int_line else line
        cutoff_under = (math.floor(line) - 0.5) if is_int_line else line
        over_prob = round(min(max((1.0 - normal_cdf(cutoff_over, projected_stat, std_dev)) * 100.0, 0.0), 97.0), 1)
        under_prob = round(min(max(normal_cdf(cutoff_under, projected_stat, std_dev) * 100.0, 0.0), 97.0), 1)

    implied_prob = round(calc_implied_prob(odds), 1)
    over_edge = round(over_prob - implied_prob, 1)
    under_edge = round(under_prob - implied_prob, 1)
    best_side = "SKIP (OUT)" if is_out_zero else ("OVER" if over_prob >= under_prob else "UNDER")

    return jsonify({
        "player": player["full_name"], "team": player_team_abbr, "opp_abbr": opp_abbr,
        "stat_type": stat_type, "line": line, "odds": odds, "trend": trend,
        "role_tag": role_tag, "breakout_alert": breakout_alert, "ceiling": ceiling_90,
        "proj_min": proj_min, "l10_min": round(l10_min, 1),
        "averages": {"l3": round(l3_avg, 1), "l5": round(l5_avg, 1), "l10": round(l10_avg, 1), "season": round(season_avg, 1), "median": round(l10_median, 1), "floor": round(l10_floor, 1)},
        "repeatability": {"score": repeat_score, "label": repeat_label, "notes": repeat_notes},
        "green_counts": {"l10_hits": l10_hits, "l10_total": len(game_history[:10]), "season_hits": sum(1 for g in game_history if g["hit"]), "season_total": len(game_history)},
        "projection": projected_stat, "std_dev": round(std_dev, 1),
        "over_prob": over_prob, "under_prob": under_prob,
        "implied_prob": implied_prob, "edge": over_edge, "under_edge": under_edge, "best_side": best_side,
        "auto_reasons": auto_reasons, "news_alerts": player_news_alerts,
        "defender_matchups": [{k: v for k, v in dm.items() if k not in ("w_fgm", "w_fga")} for dm in defender_matchups],
        "h2h_games": h2h_games[:10],
        "recent_games": game_history[:10],
    })


if __name__ == "__main__":
    print("Starting HoopsEdge Server at http://127.0.0.1:5000")
    app.run(debug=True, port=5000)
