#!/usr/bin/env python3
import datetime
import json
import os
import sys

name, url, sha, size, run_id, tag, repo = sys.argv[1:8]
parts = []
for path in sys.argv[8:]:
    parts.append({
        "url": f"https://github.com/{repo}/releases/download/{tag}/{os.path.basename(path)}",
        "size_bytes": os.path.getsize(path),
    })
print(json.dumps({
    "name": name,
    "url": url,
    "sha256": sha,
    "size_bytes": int(size),
    "run_id": int(run_id),
    "artifact": "offline-os-image-streamed-parts",
    "parts": parts,
    "published_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}, separators=(",", ":")))
