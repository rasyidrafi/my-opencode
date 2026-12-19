---
name: filen-s3
description: Use when the user asks to access Filen S3 or the configured S3 endpoint, including listing buckets, finding or transferring files, or generating presigned URLs.
disable-model-invocation: true
metadata:
  opencode/autoinvoke: false
---

# Filen S3

Use only the three `FILEN_S3_*` variables below. If any are missing, report
their names and stop. Don't guess another endpoint or credentials. Keep TLS
verification on; never log credentials, auth headers, or presigned URLs.

Run the client and operations in the same `uv run --no-project --with boto3 python -` invocation:

```python
import os
from urllib.parse import urlsplit

import boto3
from botocore.config import Config

names = ("FILEN_S3_ENDPOINT_URL", "FILEN_S3_ACCESS_KEY_ID", "FILEN_S3_SECRET_ACCESS_KEY")
if missing := [name for name in names if not os.environ.get(name)]:
    raise SystemExit("Missing environment variables: " + ", ".join(missing))
endpoint, access_key, secret_key = (os.environ[name] for name in names)
url = urlsplit(endpoint)
if url.scheme != "https" or not url.hostname or url.username is not None or url.query or url.fragment:
    raise SystemExit("Filen S3 requires an HTTPS endpoint without user info, query, or fragment")

s3 = boto3.client(
    "s3", endpoint_url=endpoint, aws_access_key_id=access_key,
    aws_secret_access_key=secret_key, region_name="filen",
    config=Config(
        signature_version="s3v4", s3={"addressing_style": "path"},
        request_checksum_calculation="when_required",
        response_checksum_validation="when_required",
        connect_timeout=10, read_timeout=60,
    ),
)
```

- **Find:** Start with `list_buckets()` if the bucket is unknown. Use
  `list_objects_v2` with `Bucket`, `Prefix` and, for one level, `Delimiter="/"`.
  Follow continuation tokens or use its paginator. Omit explicit `EncodingType`
  so boto3 decodes returned keys. Pass exact keys, not manually encoded paths.
- **Transfer:** Use `head_object` for size and metadata, stream `get_object`
  for downloads, and use `put_object` for small uploads. Multipart uploads
  worked on this endpoint. Verify important transfers with SHA-256, not ETag.
  Use `copy_object` for server-side copies and verify metadata if it matters.
- **Share:** Use `generate_presigned_url` for GET or PUT only when requested.
  Use a short expiry and disclose the bearer URL only to the intended recipient.
- **Modify:** Use explicit buckets and keys. Don't overwrite or delete without
  authorization. Preview prefix deletions and delete exact keys, not a
  directory-like key. Check `delete_objects` for `Errors` even on HTTP 200.
  Delete buckets only when empty. Check state before retrying ambiguous writes.
- **Troubleshoot:** Default upload checksums caused `411 MissingContentLength`;
  use the settings above. Range reads can return HTTP 200 with `Content-Range`.
  Versioning returned `501`; generic HTTP 200 listing responses do not prove
  bucket settings are supported. Prefer observed endpoint behavior over
  assumptions from [Filen's standard gateway docs](https://github.com/FilenCloudDienste/filen-s3#s3-compatibility).
