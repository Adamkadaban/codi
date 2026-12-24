"""Lists every file in a built image with its mode and SHA-256, to find out where two builds differ.

Usage: python3 deploy/manifest.py image.tar > manifest.txt
"""

import hashlib
import io
import json
import sys
import tarfile

with tarfile.open(sys.argv[1]) as image:

    def read(name: str) -> bytes:
        member = image.extractfile(name)
        assert member is not None, name
        return member.read()

    manifest = json.loads(read("manifest.json"))[0]
    config = json.loads(read(manifest["Config"]))
    for diff_id, layer_name in zip(config["rootfs"]["diff_ids"], manifest["Layers"]):
        print(f"layer {diff_id}")
        with tarfile.open(fileobj=io.BytesIO(read(layer_name))) as layer:
            for entry in layer:
                content = layer.extractfile(entry) if entry.isfile() else None
                digest = hashlib.sha256(content.read()).hexdigest() if content else entry.linkname
                owner = f"{entry.uid}:{entry.gid}"
                print(f"  {entry.mode:04o} {owner} {entry.mtime} {entry.name} {digest}")
