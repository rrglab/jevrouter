#!/usr/bin/env bash
# Own the loopback OAuth proxy required by the deployed free-market guard.
# No credentials are copied; the existing Hermes OAuth store is used.
set -euo pipefail
umask 077
units="$HOME/.config/systemd/user"
proxy="$units/smartgateway-nous-proxy.service"
guard="$units/smartgateway-free-market.service"
drop="$units/smartgateway-free-market.service.d/20-nous-proxy.conf"
hermes="$HOME/.local/bin/hermes"
test -x "$hermes"
test -f "$guard"
grep -q 'Managed by install-magpie-free-service.sh' "$guard"
for f in "$proxy" "$drop"; do
  if test -e "$f" && ! grep -q 'Managed by install-smartgateway-nous-proxy.sh' "$f"; then
    echo "Refusing unmanaged file: $f" >&2; exit 1
  fi
done
# Never replace a listener owned by another process.
if ! systemctl --user is-active --quiet smartgateway-nous-proxy.service; then
  python3 - <<'PY'
import socket
with socket.socket() as s:
    s.settimeout(1)
    if s.connect_ex(("127.0.0.1",8645)) == 0:
        raise SystemExit("Unmanaged listener on port 8645; refusing")
PY
fi
mkdir -p "$(dirname "$drop")"
cat >"$proxy" <<EOF
# Managed by install-smartgateway-nous-proxy.sh
[Unit]
Description=SmartGateway dedicated Hermes Nous OAuth loopback proxy
[Service]
Type=simple
WorkingDirectory=%h
ExecStart=%h/.local/bin/hermes proxy start --provider nous --host 127.0.0.1 --port 8645
Restart=always
RestartSec=3
UMask=0077
NoNewPrivileges=yes
[Install]
WantedBy=default.target
EOF
cat >"$drop" <<'EOF'
# Managed by install-smartgateway-nous-proxy.sh
[Unit]
Wants=smartgateway-nous-proxy.service
After=smartgateway-nous-proxy.service
EOF
systemd-analyze --user verify "$proxy"
systemctl --user daemon-reload
systemctl --user enable --now smartgateway-nous-proxy.service
# The existing guard is not restarted: no interruption to in-flight calls.
python3 - <<'PY'
import socket,time
for _ in range(100):
    with socket.socket() as s:
        s.settimeout(.3)
        if s.connect_ex(("127.0.0.1",8645))==0:
            print("Dedicated proxy listener ready")
            break
    time.sleep(.2)
else:
    raise SystemExit("Proxy listener did not become ready")
PY
systemctl --user is-active --quiet smartgateway-nous-proxy.service
