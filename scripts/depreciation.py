#!/usr/bin/env python3
"""Deterministic Indian WDV depreciation workpaper. Input/output are JSON."""
import json
import sys
from datetime import date

# Working rates from the notified Income-tax Rules, 2026 Appendix I.
RATES = {
    "computer": 0.40,
    "motor_vehicle": 0.15,
    "vehicle_hire": 0.30,
    "plant_machinery": 0.15,
    "furniture": 0.10,
    "building_residential": 0.05,
    "building_nonresidential": 0.10,
    "intangible": 0.25,
}

def fy_start(year):
    return date(year, 4, 1)

def main(data):
    selected = int(data["year"])
    rows = []
    total = 0
    for a in data.get("assets", []):
        rate = RATES[a["asset_class"]]
        placed = date.fromisoformat(a["put_to_use"] or a["acquired_on"])
        acquired = date.fromisoformat(a["acquired_on"])
        cost = int(a["cost"])
        business = max(0, min(100, int(a.get("business_use_percent", 100)))) / 100
        opening = a.get("opening_wdv")
        if opening is not None:
            opening = round(int(opening) * business)
        first_year = max(2026, acquired.year if acquired.month >= 4 else acquired.year - 1)
        annual = []
        if acquired < fy_start(2026):
            if opening is None:
                if selected >= 2026:
                    annual.append({"year": 2026, "opening_wdv": None, "depreciation": 0,
                                   "closing_wdv": None, "rate": rate, "needs_opening_wdv": True})
                base = None
            else:
                base = int(opening)
                first_year = 2026
        else:
            base = round(cost * business)
        for y in range(first_year, selected + 1):
            if y == 2026 and acquired < fy_start(2026) and opening is None:
                continue
            if base is None:
                continue
            addition = acquired >= fy_start(y) and acquired < date(y + 1, 4, 1)
            if addition:
                year_end = date(y + 1, 4, 1)
                days = (year_end - max(placed, fy_start(y))).days if placed < year_end else 0
                factor = 0 if days == 0 else (1 if days >= 180 else 0.5)
                opening_wdv = 0
                basis = base
            else:
                factor = 1
                opening_wdv = base
                basis = base
            depreciation = round(basis * rate * factor)
            closing = max(0, round(base - depreciation))
            annual.append({"year": y, "opening_wdv": round(opening_wdv), "additions": round(cost * business) if addition else 0,
                           "rate": rate, "days_factor": factor, "depreciation": depreciation,
                           "closing_wdv": closing, "needs_opening_wdv": False})
            base = closing
        target = next((r for r in annual if r["year"] == selected), None)
        if target:
            target.update({"asset_id": a["id"], "name": a["name"], "asset_class": a["asset_class"],
                           "vehicle_kind": a.get("vehicle_kind"), "electric_vehicle": bool(a.get("electric_vehicle")),
                           "client_id": a.get("client_id")})
            rows.append(target)
            total += target["depreciation"]
    return {"year": selected, "label": f"Tax Year {selected}-{str(selected+1)[-2:]}",
            "start": f"{selected}-04-01", "end": f"{selected+1}-03-31", "total_depreciation": total,
            "assets": rows, "rates": RATES}

if __name__ == "__main__":
    payload = json.loads(sys.argv[1]) if len(sys.argv) > 1 else json.load(sys.stdin)
    print(json.dumps(main(payload)))
