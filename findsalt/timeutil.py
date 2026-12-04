import datetime as dt
import re

UTC = dt.timezone.utc


def parse_ts(s):
    """Læser DATEX-tidsstempler som 2026-11-12T15:59:00Z og 2026-11-12T16:47:02.599038Z."""
    if not s:
        return None
    s = s.strip()
    if not s:
        return None
    s = s.replace("Z", "+00:00")
    m = re.match(r"^(.*T\d{2}:\d{2}:\d{2})(\.\d+)?(.*)$", s)
    if m:
        frac = (m.group(2) or "")[:7]  # højst mikrosekunder
        s = m.group(1) + frac + m.group(3)
    t = dt.datetime.fromisoformat(s)
    if t.tzinfo is None:
        t = t.replace(tzinfo=UTC)
    return t.astimezone(UTC)


def now_utc():
    return dt.datetime.now(UTC)


def hours_between(a, b):
    return (a - b).total_seconds() / 3600.0
