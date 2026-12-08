#!/usr/bin/env python3
"""Archive a project's daily cost inputs. Python 3.11+, standard library only."""
import argparse
import calendar
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import tempfile
import tomllib
from urllib.parse import urlencode
from urllib.request import Request, urlopen

UI = Path(__file__).resolve().parents[1]
ACCOUNT = os.environ.get("CLOUDFLARE_ACCOUNT_ID", "0a95e814ccf2b6a95d2dc3bea0a4a2b4")
API = "https://api.cloudflare.com/client/v4"
ONE_DAY = dt.timedelta(days=1)


class Cloudflare:
    def __init__(self):
        self.token = os.environ.get("CLOUDFLARE_API_TOKEN")
        if not self.token:
            result = subprocess.check_output(["pnpm", "exec", "wrangler", "auth", "token", "--json"], cwd=os.environ.get("SELFIE_USAGE_WRANGLER_DIR", UI))
            self.token = json.loads(result)["token"]

    def query(self, path, body=None):
        if isinstance(body, str):
            data, content_type = body.encode(), "text/plain"
        else:
            data = json.dumps(body).encode() if body is not None else None
            content_type = "application/json"
        req = Request(API + path, data=data, headers={"Authorization": "Bearer " + self.token, "Content-Type": content_type})
        with urlopen(req, timeout=60) as response:
            result = json.load(response)
        if result.get("errors") or result.get("success") is False:
            raise RuntimeError(result.get("errors"))
        return result

    def analytics(self, selection):
        query = 'query { viewer { accounts(filter: {accountTag: "' + ACCOUNT + '"}) {' + selection + '} } }'
        return self.query("/graphql", {"query": query})["data"]["viewer"]["accounts"][0]


def inventory(cf, bucket, project, db):
    prefix = f"projects/{project}/"
    params = {"prefix": prefix, "per_page": 1000}
    sizes = {}
    while True:
        page = cf.query(f"/accounts/{ACCOUNT}/r2/buckets/{bucket}/objects?" + urlencode(params))
        for obj in page["result"]:
            if not obj["key"].startswith(prefix):
                raise ValueError("R2 returned another project's object")
            kind = obj["key"][len(prefix):].split("/", 1)[0]
            size = sizes.setdefault(obj["storage_class"], {}).setdefault(kind, {"objects": 0, "bytes": 0})
            size["objects"] += 1
            size["bytes"] += obj["size"]
        info = page.get("result_info", {})
        if not info.get("is_truncated", bool(info.get("cursor"))):
            break
        cursor = info["cursor"]
        if not cursor or cursor == params.get("cursor"):
            raise ValueError("Missing R2 continuation")
        params["cursor"] = cursor
    meta = cf.query(f"/accounts/{ACCOUNT}/d1/database/{db}")["result"]
    return {"observedAt": dt.datetime.now(dt.UTC).isoformat(), "project": project,
            "d1Bytes": meta["file_size"], "r2ByStorageClass": sizes}


def daily(cf, config, project, db, bucket, day):
    end = day + ONE_DAY
    period = f'datetime_geq:"{day}T00:00:00Z",datetime_lt:"{end}T00:00:00Z"'
    worker = config["name"]
    tail = config["tail_consumers"][0]["service"]
    stats = cf.analytics(f'''
      d1AnalyticsAdaptiveGroups(limit:1, filter:{{databaseId:"{db}",{period}}}) {{sum{{rowsRead rowsWritten}}}}
      r2OperationsAdaptiveGroups(limit:1000, filter:{{bucketName:"{bucket}",objectName_like:"projects/{project}/%",{period}}}) {{
        sum{{requests}} dimensions{{actionType responseStatusCode}}
      }}
      workersInvocationsAdaptive(limit:2, filter:{{scriptName_in:["{worker}","{tail}"],{period}}}) {{
        sum{{requests cpuTimeUs}} dimensions{{scriptName}}
      }}''')
    d1 = stats["d1AnalyticsAdaptiveGroups"]
    rows = d1[0]["sum"] if d1 else {"rowsRead": 0, "rowsWritten": 0}
    operations = [{**r["dimensions"], **r["sum"]} for r in stats["r2OperationsAdaptiveGroups"]]
    workers = {r["dimensions"]["scriptName"]: r["sum"] for r in stats["workersInvocationsAdaptive"]}
    # Batch times come from the renderer. Replays and late pushes can change this denominator.
    sql = """SELECT count(*) AS finishedBatches,
        coalesce(sum((SELECT count(*) FROM renders r WHERE r.batch_key=b.key)),0) AS renders,
        coalesce(sum(b.failed_count),0) AS failedRenders,
        coalesce(sum(b.reused_from_batch IS NOT NULL),0) AS reusedBatches
        FROM render_batches b WHERE finished_at >= unixepoch(?) * 1000 AND finished_at < unixepoch(?) * 1000"""
    workload = cf.query(f"/accounts/{ACCOUNT}/d1/database/{db}/query",
                        {"sql": sql, "params": [str(day), str(end)]})["result"][0]["results"][0]
    # blob2 is the request's UTC day. timestamp is ingestion time and can cross midnight.
    usage = cf.query(f"/accounts/{ACCOUNT}/analytics_engine/sql",
                     f"""SELECT index1 AS project, blob1 AS activity, SUM(double2 * _sample_interval) AS requests, SUM(_sample_interval) AS points,
                         SUM(double1 * _sample_interval) AS cpuMs FROM selfie_worker_usage
                         WHERE blob2 = '{day}' GROUP BY project, activity FORMAT JSON""")["data"]
    attribution = [{"project": r["project"], "activity": r["activity"], "requests": int(r["requests"]),
                    "cpuMs": float(r["cpuMs"]), "analyticsDataPoints": int(r["points"])} for r in usage]
    attributed = sum(r["requests"] for r in attribution)
    requests = workers.get(worker, {}).get("requests", 0)
    # Keep observed units even when list prices or account allowances change.
    reads = sum(r["requests"] for r in operations if r["actionType"] in ("HeadObject", "GetObject"))
    puts = sum(r["requests"] for r in operations if r["actionType"] == "PutObject")
    own = [r for r in attribution if r["project"] == project]
    return {"dayUtc": str(day), "project": project, "workload": workload, "d1": rows,
            "r2Operations": operations, "workersAllProjects": workers, "workerByProjectAndActivity": attribution,
            "observedRequestCoverage": attributed / requests if requests else None,
            "estimatedUsdBeforeAllowances": {
                "d1Operations": (rows["rowsRead"] * 0.001 + rows["rowsWritten"]) / 1e6,
                "r2GetHeadPutAttempts": (reads * 0.36 + puts * 4.5) / 1e6,
                "observedProjectWorker": sum(r["requests"] * 0.30 + r["cpuMs"] * 0.02 for r in own) / 1e6 if own else None}}


def save(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        try:
            json.dump(record, out, indent=2, sort_keys=True)
            out.write("\n")
            out.close()
            os.replace(out.name, path)
        finally:
            Path(out.name).unlink(missing_ok=True)
    print(path, flush=True)


def month_report(root, month):
    first = dt.date.fromisoformat(month + "-01")
    n = calendar.monthrange(first.year, first.month)[1]
    days = [json.loads(p.read_text()) for p in sorted((root / "days").glob(f"{month}-??.json"))]
    snapshots = [json.loads(p.read_text()) for p in sorted((root / "inventory").glob(f"{month}-??.json"))]
    if not days:
        raise SystemExit(f"No daily records for {month} in {root}")
    estimates = [d["estimatedUsdBeforeAllowances"] for d in days]
    observed_cpu = [e["observedProjectWorker"] for e in estimates if e["observedProjectWorker"] is not None]
    operation_dates = {d["dayUtc"] for d in days}
    matched = [s for s in snapshots if s["observedAt"][:10] in operation_dates]
    storage = sum(s["d1Bytes"] * 0.75 + sum(v["bytes"] for v in s["r2ByStorageClass"].get("Standard", {}).values()) * 0.015
                  for s in matched) / (1e9 * n)
    cost = sum(e["d1Operations"] + e["r2GetHeadPutAttempts"] for e in estimates) + sum(observed_cpu) + storage
    batches = sum(d["workload"]["finishedBatches"] for d in days)
    renders = sum(d["workload"]["renders"] for d in days)
    print(json.dumps({
        "monthUtc": month, "project": root.name, "operationDays": len(days), "matchedInventoryDays": len(matched),
        "daysWithObservedProjectWorker": len(observed_cpu), "finishedBatches": batches, "renders": renders,
        "estimatedStorageUsdForObservedDays": storage, "estimatedObservedSubtotalUsd": cost,
        "observedUsdPerFinishedBatch": cost / batches if batches else None,
        "observedUsdPerThousandRenders": cost * 1000 / renders if renders else None,
    }, indent=2))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="1183663019", help="GitHub repository ID (default: Dormouse)")
    parser.add_argument("--archive", type=Path, default=Path.home() / ".config/selfie-cloud/usage")
    dates = parser.add_mutually_exclusive_group()
    dates.add_argument("--month", help="summarize archived observations for YYYY-MM without contacting Cloudflare")
    dates.add_argument("--day", type=dt.date.fromisoformat, help="refresh one completed UTC day")
    args = parser.parse_args()
    with (UI / "wrangler.toml").open("rb") as f:
        config = tomllib.load(f)
    db = next((d["database_id"] for d in config["d1_databases"] if d["binding"] == f"DB_{args.project}"), None)
    if not db:
        parser.error("unknown project")
    bucket = next(b["bucket_name"] for b in config["r2_buckets"] if b["binding"] == "BLOBS")
    root = args.archive / args.project
    if args.month:
        month_report(root, args.month)
        return
    now = dt.datetime.now(dt.UTC)
    today = now.date()
    # Allow three hours for provider analytics to settle after the UTC day ends.
    ready_before = (now - dt.timedelta(hours=3)).date()
    if args.day and args.day >= today:
        parser.error("choose a completed UTC day")
    # On first run collect yesterday. After sleep or an outage, fill the missing dates in order.
    days = root / "days"
    latest = max((dt.date.fromisoformat(p.stem) for p in days.glob("????-??-??.json")), default=None)
    start = args.day or (latest + ONE_DAY if latest else ready_before - ONE_DAY)
    snapshot = root / "inventory" / f"{today}.json"
    if not args.day and start >= ready_before and snapshot.exists():
        return
    cf = Cloudflare()
    if not snapshot.exists():
        save(snapshot, inventory(cf, bucket, args.project, db))
    end = args.day + ONE_DAY if args.day else ready_before
    if not args.day and start + ONE_DAY < end:
        limits = cf.analytics("""settings {
            d1AnalyticsAdaptiveGroups {notOlderThan}
            r2OperationsAdaptiveGroups {notOlderThan}
            workersInvocationsAdaptive {notOlderThan}
        }""")["settings"]
        window = min(v["notOlderThan"] for v in limits.values())
        earliest = (now - dt.timedelta(seconds=window)).date() + ONE_DAY
        if start < earliest:
            print(f"Activity from {start} through {earliest - ONE_DAY} has expired.", flush=True)
            start = earliest
    while start < end:
        save(days / f"{start}.json", daily(cf, config, args.project, db, bucket, start))
        start += ONE_DAY


if __name__ == "__main__":
    main()
