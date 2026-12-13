"""Validate Markdown images before giving the host a private, bounded copy."""

import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import tempfile

MAX_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 40_000_000
MAX_IMAGES = 32


def document_root(document):
    folder = Path(document).parent.resolve(strict=True)
    result = subprocess.run(
        ["git", "-C", str(folder), "rev-parse", "--show-toplevel"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=3, check=False,
    )
    if result.returncode:
        return folder
    root = Path(os.fsdecode(result.stdout[:-1])).resolve(strict=True)
    folder.relative_to(root)
    return root


def local_bytes(root, path, previous=None):
    # Resolve links, then reopen every component under the trusted directory
    # without following any new links that appeared after resolution.
    parts = Path(path).resolve(strict=True).relative_to(root).parts
    flags = os.O_RDONLY | os.O_NOFOLLOW
    fd = os.open(root, flags | os.O_DIRECTORY)
    try:
        for i, name in enumerate(parts):
            mode = os.O_DIRECTORY if i < len(parts) - 1 else os.O_NONBLOCK
            child = os.open(name, flags | mode, dir_fd=fd)
            os.close(fd)
            fd = child
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError("Invalid local image")
        stamp = f"{info.st_dev}-{info.st_ino}-{info.st_ctime_ns}-{info.st_size}"
        if previous == stamp:
            return None, stamp
        with os.fdopen(fd, "rb", closefd=False) as src:
            return src.read(MAX_BYTES + 1), stamp
    finally:
        os.close(fd)


def web_bytes(url, hosts):
    import ipaddress
    import socket
    import ssl
    import urllib.parse

    parsed = urllib.parse.urlsplit(url)
    name = parsed.hostname
    if (parsed.scheme != "https" or not name or name not in hosts or
            parsed.username is not None or parsed.port not in (None, 443)):
        raise ValueError("Host not allowed")
    # Pin a public address for the connection. Keep the original name for
    # TLS verification. No proxy credentials, cookies or HTTP redirects.
    addresses = socket.getaddrinfo(name, 443, type=socket.SOCK_STREAM)
    if not addresses:
        raise ValueError("No address for this host")
    for _, _, _, _, addr in addresses:
        ip = ipaddress.ip_address(addr[0])
        if not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local:
            raise ValueError("Non-public address")
    conn = http.client.HTTPSConnection(name, timeout=5)
    try:
        with socket.create_connection((addresses[0][4][0], 443), timeout=5) as raw:
            conn.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=name)
            target = urllib.parse.urlunsplit(("", "", parsed.path or "/", parsed.query, ""))
            conn.request("GET", target)
            response = conn.getresponse()
            if response.status != 200 or int(response.getheader("Content-Length", "0")) > MAX_BYTES:
                raise ValueError("Unexpected response")
            return response.read(MAX_BYTES + 1)
    finally:
        conn.close()


def dimensions(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n") and data[12:16] == b"IHDR":
        return "png", *struct.unpack_from(">II", data, 16)
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif", *struct.unpack_from("<HH", data, 6)
    if data.startswith(b"BM") and struct.unpack_from("<I", data, 14)[0] >= 40:
        width, height = struct.unpack_from("<ii", data, 18)
        return "bmp", width, abs(height)
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        kind = data[12:16]
        if kind == b"VP8X" and len(data) >= 30:
            return "webp", 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
        if kind == b"VP8L" and data[20:21] == b"\x2f":
            packed = struct.unpack_from("<I", data, 21)[0]
            return "webp", 1 + (packed & 16383), 1 + ((packed >> 14) & 16383)
        if kind == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
            w, h = struct.unpack_from("<HH", data, 26)
            return "webp", w & 16383, h & 16383
    if data.startswith(b"\xff\xd8"):
        pos = 2
        while pos + 4 <= len(data) and data[pos] == 255:
            pos += 1
            if data[pos] == 255:
                continue
            marker = data[pos]
            pos += 1
            length = struct.unpack_from(">H", data, pos)[0]
            if length < 2 or pos + length > len(data) or marker in (0xDA, 0xD9):
                break
            if marker in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack_from(">HH", data, pos + 3)
                return "jpg", w, h
            pos += length
    raise ValueError("Unsupported raster image")


def publish(cache, prefix, data):
    if not data or len(data) > MAX_BYTES:
        raise ValueError("Image too large")
    ext, width, height = dimensions(data)
    if min(width, height) <= 0 or width * height > MAX_PIXELS:
        raise ValueError("Invalid image dimensions")
    digest = hashlib.sha256(data).hexdigest()[:16]
    name = f"{prefix}-{digest}-{len(data)}.{ext}"
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temp:
        try:
            temp.write(data)
            temp.flush()
            os.replace(temp.name, cache / name)
        finally:
            if os.path.exists(temp.name):
                os.unlink(temp.name)
    return name


def main(cache_dir, owner, document, request):
    if not re.fullmatch(r"v[a-zA-Z0-9]+", owner):
        raise ValueError("Invalid viewer ID")
    cache = Path(cache_dir)
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    if cache.is_symlink():
        raise ValueError("Invalid cache")
    spec = json.loads(request)
    root = document_root(document)
    results = []
    for item in spec["items"][:MAX_IMAGES]:
        try:
            slot = int(item["slot"])
            if item.get("url"):
                data, stamp = web_bytes(item["url"], spec["hosts"]), None
            else:
                data, stamp = local_bytes(root, item["path"], item.get("stamp"))
            name = publish(cache, f"{owner}-m{slot}", data) if data is not None else None
            results.append([name, stamp])
        except (ValueError, OSError, RuntimeError, struct.error, IndexError, http.client.HTTPException):
            results.append(None)
    print(json.dumps(results))


if __name__ == "__main__":
    main(*sys.argv[1:])
