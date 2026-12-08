#!/bin/sh
# Jio Home OS — Cross-Platform PC Installer (Linux & macOS)
# 1. Uses your computer's Wi-Fi internet to download Jio Home OS from GitHub
#    (pauses Ethernet temporarily if Wi-Fi & Ethernet share the same subnet).
# 2. Pauses Wi-Fi while pushing to the OpenWrt router over Ethernet SSH
#    (press Enter for defaults: IP 192.168.1.1, user root, empty password).
# 3. Always restores Wi-Fi and Ethernet on exit or Ctrl+C.
set -eu

REPO_SLUG="${JIOHOME_REPO:-smazumdar261-IN/jiohome-os}"
REPO_BRANCH="${JIOHOME_BRANCH:-main}"
ARCHIVE_URL="https://github.com/${REPO_SLUG}/archive/refs/heads/${REPO_BRANCH}.tar.gz"

OS_NAME="$(uname -s)"
TMP_DIR="$(mktemp -d /tmp/jiohome-pc.XXXXXX)"
TARBALL="$TMP_DIR/jiohome.tar.gz"
SSH_SOCK="$TMP_DIR/ssh.sock"
SSH_TARGET=""

WIFI_IF=""
ETH_IF=""
WIFI_PAUSED=0
ETH_PAUSED=0

log()  { printf '[JioHome PC] %s\n' "$*"; }
warn() { printf '[WARN] %s\n' "$*" >&2; }
err()  { printf '[ERR ] %s\n' "$*" >&2; }

prompt_tty() {
    printf '%s' "$1" >/dev/tty 2>/dev/null || printf '%s' "$1"
    if [ -r /dev/tty ]; then
        IFS= read -r REPLY </dev/tty || REPLY=""
    else
        IFS= read -r REPLY || REPLY=""
    fi
}

iface_subnet() {
    dev="$1"
    [ -n "$dev" ] || return 0
    if [ "$OS_NAME" = "Linux" ]; then
        ip -4 -o addr show dev "$dev" 2>/dev/null | awk '{print $4; exit}' | cut -d/ -f1 | awk -F. 'NF==4{print $1"."$2"."$3}'
    elif [ "$OS_NAME" = "Darwin" ]; then
        ifconfig "$dev" 2>/dev/null | awk '/inet /{print $2; exit}' | awk -F. 'NF==4{print $1"."$2"."$3}'
    fi
}

detect_ifaces() {
    if [ "$OS_NAME" = "Linux" ] && command -v nmcli >/dev/null 2>&1; then
        WIFI_IF="$(nmcli -t -f DEVICE,TYPE,STATE dev status 2>/dev/null | awk -F: '$2=="wifi" && $3=="connected"{print $1; exit}')"
        ETH_IF="$(nmcli -t -f DEVICE,TYPE,STATE dev status 2>/dev/null | awk -F: '$2=="ethernet" && $3=="connected"{print $1; exit}')"
    elif [ "$OS_NAME" = "Darwin" ] && command -v networksetup >/dev/null 2>&1; then
        WIFI_IF="$(networksetup -listallhardwareports 2>/dev/null | awk '/Wi-Fi|AirPort/{getline; print $2; exit}')"
        ETH_IF="$(networksetup -listallhardwareports 2>/dev/null | awk '/Ethernet|USB .*LAN/{getline; print $2; exit}')"
    fi
}

pause_eth() {
    [ -n "$ETH_IF" ] || return 0
    if [ "$OS_NAME" = "Linux" ] && command -v nmcli >/dev/null 2>&1; then
        if nmcli dev disconnect "$ETH_IF" >/dev/null 2>&1; then
            ETH_PAUSED=1
            log "Temporarily paused Ethernet ($ETH_IF) so download uses Wi-Fi cleanly."
            sleep 2
        fi
    fi
}

resume_eth() {
    [ "$ETH_PAUSED" -eq 1 ] || return 0
    if [ "$OS_NAME" = "Linux" ] && command -v nmcli >/dev/null 2>&1; then
        log "Reconnecting Ethernet ($ETH_IF)..."
        nmcli dev connect "$ETH_IF" >/dev/null 2>&1 || true
        ETH_PAUSED=0
        sleep 3
    fi
}

pause_wifi() {
    [ -n "$WIFI_IF" ] || return 0
    if [ "$OS_NAME" = "Linux" ] && command -v nmcli >/dev/null 2>&1; then
        if nmcli radio wifi off >/dev/null 2>&1; then
            WIFI_PAUSED=1
            log "Temporarily paused Wi-Fi so SSH connects strictly over Ethernet."
            sleep 1
        fi
    elif [ "$OS_NAME" = "Darwin" ] && command -v networksetup >/dev/null 2>&1; then
        if networksetup -setairportpower "$WIFI_IF" off >/dev/null 2>&1; then
            WIFI_PAUSED=1
            log "Temporarily paused Wi-Fi ($WIFI_IF) so SSH connects strictly over Ethernet."
            sleep 1
        fi
    fi
}

resume_wifi() {
    [ "$WIFI_PAUSED" -eq 1 ] || return 0
    if [ "$OS_NAME" = "Linux" ] && command -v nmcli >/dev/null 2>&1; then
        log "Restoring Wi-Fi..."
        nmcli radio wifi on >/dev/null 2>&1 || true
        WIFI_PAUSED=0
    elif [ "$OS_NAME" = "Darwin" ] && command -v networksetup >/dev/null 2>&1; then
        log "Restoring Wi-Fi ($WIFI_IF)..."
        networksetup -setairportpower "$WIFI_IF" on >/dev/null 2>&1 || true
        WIFI_PAUSED=0
    fi
}

cleanup() {
    if [ -n "$SSH_TARGET" ] && [ -S "$SSH_SOCK" ]; then
        ssh -S "$SSH_SOCK" -O exit "$SSH_TARGET" >/dev/null 2>&1 || true
    fi
    resume_eth || true
    resume_wifi || true
    rm -rf "$TMP_DIR"
}
trap cleanup EXIT INT TERM

detect_ifaces
WIFI_SUB="$(iface_subnet "$WIFI_IF")"
ETH_SUB="$(iface_subnet "$ETH_IF")"

if [ -n "$WIFI_SUB" ] && [ -n "$ETH_SUB" ] && [ "$WIFI_SUB" = "$ETH_SUB" ]; then
    log "Detected same subnet ($WIFI_SUB.x) on Wi-Fi ($WIFI_IF) and Ethernet ($ETH_IF)."
    pause_eth
fi

log "Downloading Jio Home OS from GitHub ($REPO_SLUG)..."
if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$ARCHIVE_URL" -o "$TARBALL"
elif command -v wget >/dev/null 2>&1; then
    wget -qO "$TARBALL" "$ARCHIVE_URL"
else
    err "curl or wget is required on your computer."
    exit 1
fi
log "Download complete ($(wc -c < "$TARBALL" | tr -d ' ') bytes)."

resume_eth

# Now pause Wi-Fi if both share a subnet (or anytime Wi-Fi is active with Ethernet) so SSH hits the router
if [ -n "$ETH_IF" ] && [ -n "$WIFI_IF" ]; then
    pause_wifi
elif [ -n "$WIFI_SUB" ] && [ -n "$ETH_SUB" ] && [ "$WIFI_SUB" = "$ETH_SUB" ]; then
    pause_wifi
fi

# Detect router gateway on Ethernet, default 192.168.1.1
DEF_IP="192.168.1.1"
if [ -n "$ETH_IF" ] && [ "$OS_NAME" = "Linux" ]; then
    GW_CAND="$(ip -4 route show dev "$ETH_IF" 2>/dev/null | awk '/default via/{print $3; exit}')"
    [ -n "$GW_CAND" ] && DEF_IP="$GW_CAND"
elif [ -n "$ETH_IF" ] && [ "$OS_NAME" = "Darwin" ]; then
    GW_CAND="$(ipconfig getoption "$ETH_IF" router 2>/dev/null || true)"
    [ -n "$GW_CAND" ] && DEF_IP="$GW_CAND"
fi

printf '\n'
prompt_tty "OpenWrt Router IP [$DEF_IP] (press Enter for default): "
ROUTER_IP="${REPLY:-$DEF_IP}"

prompt_tty "SSH Username [root] (press Enter for default): "
SSH_USER="${REPLY:-root}"
SSH_TARGET="${SSH_USER}@${ROUTER_IP}"

log "Connecting to $SSH_TARGET over Ethernet (press Enter if no password is set)..."
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10"

# Open ControlMaster once so user only enters SSH password once (or 0 times if empty)
if ! ssh $SSH_OPTS -M -S "$SSH_SOCK" -fN "$SSH_TARGET" </dev/tty; then
    err "Could not connect to $SSH_TARGET via SSH. Make sure Ethernet is plugged into the OpenWrt LAN port."
    exit 1
fi

log "Uploading Jio Home OS bundle to router..."
ssh $SSH_OPTS -S "$SSH_SOCK" "$SSH_TARGET" "rm -rf /tmp/jiohome-pc && mkdir -p /tmp/jiohome-pc && cat > /tmp/jiohome-pc/jiohome.tar.gz" < "$TARBALL"

log "Running Jio Home OS installer on router..."
ssh $SSH_OPTS -S "$SSH_SOCK" -t "$SSH_TARGET" "tar -xzf /tmp/jiohome-pc/jiohome.tar.gz -C /tmp/jiohome-pc && INST=\$(find /tmp/jiohome-pc -maxdepth 2 -name install.sh | head -n 1) && sh \"\$INST\" && rm -rf /tmp/jiohome-pc" </dev/tty

log "Done! Open http://${ROUTER_IP}/ in your browser (Safe Mode LuCI: http://${ROUTER_IP}/cgi-bin/luci/)."
