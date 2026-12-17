#!/usr/bin/env python3
import datetime
import json
import os
import sys

name, url, sha, size, run_id, tag, repo = sys.argv[1:8]
embedded = []
manifest_path = os.environ.get("OFFLINE_IMAGES_MANIFEST", "deploy/metal3-offline/offline-images-manifest.json")
if os.path.exists(manifest_path):
    with open(manifest_path) as handle:
        manifest = json.load(handle)
    embedded = [os.path.basename(item["tarball"]) for item in manifest.get("images", []) if item.get("tarball")]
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
    "embedded_images": embedded,
    "published_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}, separators=(",", ":")))
