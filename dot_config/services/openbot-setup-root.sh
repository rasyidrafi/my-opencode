#!/bin/bash
set -euo pipefail

if [[ $(/usr/bin/systemctl show openbot.service --property=LoadState --value) != loaded ]]; then
  echo 'OpenBot service is not installed. Install OpenBot and retry.' >&2
  exit 1
fi

directory=/etc/systemd/system/openbot.service.d
target=$directory/shared-env.conf
temporary=$(/usr/bin/mktemp)
trap 'rm -f "$temporary"' EXIT
cat > "$temporary" <<'EOF'
[Service]
ExecStart=
ExecStart=/bin/bash -c 'source "$$HOME/.config/shell/env.sh"; exec /opt/OpenBot/hosted/openbot-hosted-server'
EOF
if ! cmp -s "$temporary" "$target"; then
  install -d -m 755 "$directory"
  install -m 644 "$temporary" "$target"
  /usr/bin/systemctl daemon-reload
fi
/usr/bin/systemctl restart openbot.service
