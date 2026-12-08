#!/bin/sh
# Jio Home OS — OpenWrt Frontend & Router Leverage Installer
# Portable across OpenWrt 23.05 / 24.10 / 25.12+ (apk & opkg).
# - Replaces the default LuCI landing page with Jio Home OS while keeping
#   stock LuCI at /cgi-bin/luci/ (Recovery Mode).
# - Applies safe zero-config optimizations (sysctl, dnsmasq tuning, Client
#   Monitor, Wi-Fi Channel Optimizer, nlbwmon, watchcat, WireGuard/SQM support).
# - Never overwrites your WAN, LAN IP, ISP DNS, Wi-Fi SSID/password, and
#   never preconfigures any personal keys, VPN peers, or AdGuard servers.
set -eu

REPO_SLUG="${JIOHOME_REPO:-smazumdar261-IN/jiohome-os}"
REPO_BRANCH="${JIOHOME_BRANCH:-main}"
ARCHIVE_URL="https://github.com/${REPO_SLUG}/archive/refs/heads/${REPO_BRANCH}.tar.gz"

log()  { printf '[JioHome OS] %s\n' "$*"; }
warn() { printf '[WARN] %s\n' "$*" >&2; }
err()  { printf '[ERR ] %s\n' "$*" >&2; }

if [ "$(id -u)" -ne 0 ]; then
    err "Please run as root (SSH into your OpenWrt router as root)."
    exit 1
fi

if command -v apk >/dev/null 2>&1; then
    PKG_MGR="apk"
elif command -v opkg >/dev/null 2>&1; then
    PKG_MGR="opkg"
else
    err "Neither apk nor opkg found. This installer must run on OpenWrt."
    exit 1
fi

pkg_installed() {
    if [ "$PKG_MGR" = "apk" ]; then
        apk info -e "$1" >/dev/null 2>&1
    else
        opkg status "$1" 2>/dev/null | grep -q "Status:.*installed"
    fi
}

pkg_install() {
    for pkg in "$@"; do
        [ -n "$pkg" ] || continue
        if pkg_installed "$pkg"; then
            continue
        fi
        log "Installing package: $pkg"
        if [ "$PKG_MGR" = "apk" ]; then
            apk add "$pkg" >/dev/null 2>&1 || warn "Optional/unavailable package skipped: $pkg"
        else
            opkg install "$pkg" >/dev/null 2>&1 || warn "Optional/unavailable package skipped: $pkg"
        fi
    done
}

append_line_once() {
    line="$1"
    file="$2"
    touch "$file"
    grep -Fqx "$line" "$file" 2>/dev/null || printf '%s\n' "$line" >> "$file"
}

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" 2>/dev/null && pwd || pwd)"
TMP_DIR=""
cleanup() {
    [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ] && rm -rf "$TMP_DIR"
}
trap cleanup EXIT

OVERLAY_FREE_KB=$(df -k /overlay 2>/dev/null | awk 'NR==2 {print $4}')
[ -n "$OVERLAY_FREE_KB" ] || OVERLAY_FREE_KB=$(df -k / 2>/dev/null | awk 'NR==2 {print $4}')
[ -n "$OVERLAY_FREE_KB" ] || OVERLAY_FREE_KB=0

log "Updating package index ($PKG_MGR) | Free overlay: ${OVERLAY_FREE_KB} KiB"
if [ "$PKG_MGR" = "apk" ]; then
    apk update >/dev/null 2>&1 || warn "apk update failed; continuing with installed packages if possible"
else
    opkg update >/dev/null 2>&1 || warn "opkg update failed; continuing with installed packages if possible"
fi

# Core runtime dependencies
pkg_install uhttpd uhttpd-mod-ubus rpcd rpcd-mod-file rpcd-mod-luci \
            lua libuci-lua libubus-lua libubox-lua iwinfo ca-bundle \
            curl coreutils-timeout flock

if ! lua -e 'require "luci.jsonc"' >/dev/null 2>&1; then
    pkg_install luci-lib-jsonc luci-base
fi

# Router feature packages (installed cleanly with zero personal credentials/tunnels)
pkg_install wireguard-tools luci-proto-wireguard sqm-scripts luci-app-sqm \
            luci-app-nlbwmon luci-app-watchcat usteer

if [ "$OVERLAY_FREE_KB" -ge 12000 ] 2>/dev/null; then
    pkg_install luci-app-ttyd luci-app-wifischedule luci-app-wol luci-app-ddns luci-app-irqbalance
else
    warn "Low flash space (<12 MB); skipping extra optional packages (ttyd/ddns/irqbalance)."
fi

# Locate local rootfs or fetch from GitHub
ROOTFS_SRC=""
if [ -f "$SCRIPT_DIR/rootfs/www/jioidu/index.html" ]; then
    ROOTFS_SRC="$SCRIPT_DIR/rootfs"
else
    case "$REPO_SLUG" in
        "")
            err "Set REPO_SLUG in install.sh or pass JIOHOME_REPO=<user>/jiohome-os."
            exit 1
            ;;
    esac
    TMP_DIR="$(mktemp -d /tmp/jiohome-install.XXXXXX)"
    TARBALL="$TMP_DIR/jiohome.tar.gz"
    log "Downloading Jio Home OS from https://github.com/${REPO_SLUG} (${REPO_BRANCH})..."
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL "$ARCHIVE_URL" -o "$TARBALL"
    elif command -v wget >/dev/null 2>&1; then
        wget -qO "$TARBALL" "$ARCHIVE_URL" || wget --no-check-certificate -qO "$TARBALL" "$ARCHIVE_URL"
    elif command -v uclient-fetch >/dev/null 2>&1; then
        uclient-fetch -qO "$TARBALL" "$ARCHIVE_URL" || uclient-fetch --no-check-certificate -qO "$TARBALL" "$ARCHIVE_URL"
    else
        err "No curl/wget/uclient-fetch available to download archive."
        exit 1
    fi

    tar -xzf "$TARBALL" -C "$TMP_DIR"
    ROOTFS_SRC="$(find "$TMP_DIR" -maxdepth 2 -type d -name rootfs | head -n 1)"
    if [ -z "$ROOTFS_SRC" ] || [ ! -f "$ROOTFS_SRC/www/jioidu/index.html" ]; then
        err "Downloaded archive did not contain rootfs/www/jioidu/index.html."
        exit 1
    fi
fi

# Back up original LuCI /www/index.html once
if [ -f /www/index.html ] && [ ! -f /www/index.html.luci.bak ]; then
    if ! grep -q '/jioidu/' /www/index.html 2>/dev/null; then
        cp -f /www/index.html /www/index.html.luci.bak
    fi
fi

# Preserve user's existing AdGuard/ClientMonitor state on upgrade
SAVED_ADG=""
if [ -f /etc/jiohome_adguard.json ]; then
    SAVED_ADG="$(cat /etc/jiohome_adguard.json)"
fi

log "Installing Jio Home OS frontend & backends..."
cp -rf "$ROOTFS_SRC/." /

if [ -n "$SAVED_ADG" ]; then
    printf '%s\n' "$SAVED_ADG" > /etc/jiohome_adguard.json
fi

cat <<'EOF' > /www/index.html
<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0; URL=/jioidu/"><title>Jio Home OS</title><a href="/jioidu/">Open Jio Home OS</a>
EOF

chmod 755 /etc/hotplug.d/dhcp/10-clientmonitor-quarantine \
          /etc/hotplug.d/iface/99-wg-dns-failover \
          /etc/hotplug.d/iface/99-jiohome-wan \
          /etc/init.d/wg-watchdog \
          /usr/libexec/clientmonitor-backend.lua \
          /usr/libexec/adguard-lan-backend.lua \
          /usr/libexec/openwrt-services-backend.lua \
          /usr/libexec/rpcd/luci.clientmonitor \
          /usr/libexec/rpcd/luci.adguard_lan \
          /usr/libexec/rpcd/adguard-overview \
          /usr/libexec/rpcd/openwrt.services \
          /usr/sbin/wifi-channel-optimizer \
          /usr/sbin/wg-watchdog.sh

chmod 600 /etc/jiohome_adguard.json
chmod 644 /etc/clientmonitor_settings.json \
          /etc/nftables.d/20-clientmonitor-block.nft \
          /etc/sysctl.d/99-performance-buffers.conf \
          /usr/share/rpcd/acl.d/clientmonitor.json \
          /usr/share/rpcd/acl.d/luci-app-adguard-lan.json \
          /usr/share/rpcd/acl.d/adguard-overview.json \
          /usr/share/rpcd/acl.d/openwrt-services.json \
          /usr/share/rpcd/acl.d/jiohome.json \
          /www/index.html \
          /www/jiohome-entry.html

[ -f /etc/clientmonitor_blocked.json ] || echo '{}' > /etc/clientmonitor_blocked.json
[ -f /etc/clientmonitor_approved.json ] || echo '{}' > /etc/clientmonitor_approved.json
[ -f /etc/adguard_lan_clients.json ] || echo '{}' > /etc/adguard_lan_clients.json
[ -f /etc/nftables.d/25-adguard-lan.nft ] || echo '# AdGuard LAN routing inactive (disabled)' > /etc/nftables.d/25-adguard-lan.nft

ln -sf /usr/sbin/wifi-channel-optimizer /usr/sbin/wifi-scan-adjust

# --- Zero-config safe system optimizations (do not touch WAN/LAN/ISP DNS/Wi-Fi/SQM speeds) ---
log "Applying zero-config system optimizations..."
uci -q set network.globals=globals || true
uci -q set network.globals.packet_steering='2'
uci -q set network.globals.steering_flows='128'
uci -q commit network

sysctl -p /etc/sysctl.d/99-performance-buffers.conf >/dev/null 2>&1 || true

uci -q set dhcp.@dnsmasq[0].cachesize='1000'
uci -q set dhcp.@dnsmasq[0].ednspacket_max='1232'
uci -q set dhcp.@dnsmasq[0].authoritative='1'
uci -q set dhcp.@dnsmasq[0].rebind_protection='1'
uci -q commit dhcp

if [ -f /etc/dnsmasq.jio.conf ]; then
    while IFS= read -r jline; do
        [ -n "$jline" ] && append_line_once "$jline" /etc/dnsmasq.conf
    done < /etc/dnsmasq.jio.conf
fi

if [ -f /etc/config/nlbwmon ]; then
    mkdir -p /etc/nlbwmon_data
    uci -q set nlbwmon.@nlbwmon[0].database_directory='/etc/nlbwmon_data'
    uci -q set nlbwmon.@nlbwmon[0].commit_interval='2h'
    uci -q set nlbwmon.@nlbwmon[0].refresh_interval='2s'
    uci -q set nlbwmon.@nlbwmon[0].database_generations='12'
    uci -q set nlbwmon.@nlbwmon[0].database_limit='10000'
    uci -q commit nlbwmon
    /etc/init.d/nlbwmon enable >/dev/null 2>&1 || true
    /etc/init.d/nlbwmon restart >/dev/null 2>&1 || true
fi

if [ -f /etc/config/watchcat ] && [ -z "$(uci -q get watchcat.@watchcat[0].pinghosts || true)" ]; then
    uci -q set watchcat.@watchcat[0].period='6h'
    uci -q set watchcat.@watchcat[0].mode='ping_reboot'
    uci -q set watchcat.@watchcat[0].pinghosts='8.8.8.8'
    uci -q set watchcat.@watchcat[0].forcedelay='30'
    uci -q commit watchcat
    /etc/init.d/watchcat enable >/dev/null 2>&1 || true
    /etc/init.d/watchcat restart >/dev/null 2>&1 || true
fi

if [ -x /etc/init.d/ttyd ] && [ -x /usr/bin/ttyd ]; then
    # Test if ttyd stays alive (handles OpenWrt SNAPSHOT libwebsockets 5.1 exit bug)
    if /usr/bin/ttyd -p 17681 -i br-lan /bin/login >/dev/null 2>&1 & then
        TTYD_TEST_PID=$!
        sleep 1
        if ! kill -0 "$TTYD_TEST_PID" 2>/dev/null; then
            ARCH_BIN=""
            case "$(uname -m)" in
                aarch64*) ARCH_BIN="ttyd.aarch64" ;;
                mipsel*)  ARCH_BIN="ttyd.mipsel" ;;
                mips*)    ARCH_BIN="ttyd.mips" ;;
            esac
            if [ -n "$ARCH_BIN" ]; then
                warn "Installed ttyd exited immediately; fetching static $ARCH_BIN 1.7.7..."
                curl -fL --connect-timeout 10 -o /tmp/ttyd.static "https://github.com/tsl0922/ttyd/releases/download/1.7.7/${ARCH_BIN}" && \
                    chmod +x /tmp/ttyd.static && mv /tmp/ttyd.static /usr/bin/ttyd || rm -f /tmp/ttyd.static
            fi
        else
            kill "$TTYD_TEST_PID" 2>/dev/null || true
        fi
    fi
    uci -q set ttyd.@ttyd[0]=ttyd || true
    uci -q set ttyd.@ttyd[0].enable='1'
    uci -q set ttyd.@ttyd[0].interface='@lan'
    uci -q set ttyd.@ttyd[0].port='7681'
    uci -q set ttyd.@ttyd[0].command='/bin/login'
    uci -q commit ttyd
    /etc/init.d/ttyd enable >/dev/null 2>&1 || true
    /etc/init.d/ttyd restart >/dev/null 2>&1 || true
fi

# Firewall: Intercept-DNS (port 53) & Reject-DoT (port 853) so devices cannot bypass DNS filtering
ADG_ALREADY_ON="0"
if [ -r /etc/jiohome_adguard.json ] && [ "$(jsonfilter -i /etc/jiohome_adguard.json -e '@.enabled' 2>/dev/null || echo false)" = "true" ]; then
    ADG_ALREADY_ON="1"
fi
uci -q set firewall.intercept_dns=redirect
uci -q set firewall.intercept_dns.name='Intercept-DNS'
uci -q set firewall.intercept_dns.src='lan'
uci -q set firewall.intercept_dns.proto='tcp udp'
uci -q set firewall.intercept_dns.src_dport='53'
uci -q set firewall.intercept_dns.dest_port='53'
uci -q set firewall.intercept_dns.target='DNAT'
[ "$ADG_ALREADY_ON" = "1" ] && uci -q set firewall.intercept_dns.enabled='0' || uci -q set firewall.intercept_dns.enabled='1'

uci -q set firewall.reject_dot_lan=rule
uci -q set firewall.reject_dot_lan.name='Reject-DoT-Port853'
uci -q set firewall.reject_dot_lan.src='lan'
uci -q set firewall.reject_dot_lan.dest='wan'
uci -q set firewall.reject_dot_lan.proto='tcp udp'
uci -q set firewall.reject_dot_lan.dest_port='853'
uci -q set firewall.reject_dot_lan.target='REJECT'
[ "$ADG_ALREADY_ON" = "1" ] && uci -q set firewall.reject_dot_lan.enabled='0' || uci -q set firewall.reject_dot_lan.enabled='1'
uci -q commit firewall

mkdir -p /etc/crontabs
append_line_once "15 */6 * * * /usr/sbin/wifi-channel-optimizer auto > /dev/null 2>&1" /etc/crontabs/root
[ -x /etc/init.d/zram ] && append_line_once "0 */6 * * * /etc/init.d/zram compact >/dev/null 2>&1" /etc/crontabs/root

# Re-apply Client Monitor hardware Wi-Fi bans & AdGuard sync on boot
[ -f /etc/rc.local ] || { printf '#!/bin/sh\nexit 0\n' > /etc/rc.local; chmod 755 /etc/rc.local; }
if ! grep -q "clientmonitor_blocked.json" /etc/rc.local 2>/dev/null; then
    cp -f /etc/rc.local /etc/rc.local.bak
    awk '
    /^exit 0$/ && !done {
        print "# Re-apply Client Monitor Wi-Fi bans & AdGuard LAN sync on boot"
        print "(sleep 10 && for mac in $(grep -oE \"([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}\" /etc/clientmonitor_blocked.json 2>/dev/null); do"
        print "    for ap in $(ubus list \"hostapd.*\"); do"
        print "        ubus call $ap del_client \"{\\\"addr\\\":\\\"$mac\\\",\\\"reason\\\":5,\\\"deauth\\\":true,\\\"ban_time\\\":86400000}\" >/dev/null 2>&1"
        print "    done"
        print "done"
        print "[ -x /usr/libexec/adguard-lan-backend.lua ] && /usr/bin/lua /usr/libexec/adguard-lan-backend.lua sync >/dev/null 2>&1) &"
        print ""
        done=1
    }
    { print }
    ' /etc/rc.local.bak > /etc/rc.local
    chmod 755 /etc/rc.local
    rm -f /etc/rc.local.bak
fi

# Configure uhttpd (/ubus + Jio Home OS landing page at /)
uci -q set uhttpd.main.ubus_prefix='/ubus'
uci -q delete uhttpd.main.index_page || true
uci -q add_list uhttpd.main.index_page='jiohome-entry.html'
uci -q add_list uhttpd.main.index_page='index.html'
uci -q commit uhttpd

# Ensure rpcd root login has access if custom scoped ACLs are used
if uci -q show rpcd >/dev/null 2>&1; then
    RPCD_SEC="$(uci -q show rpcd | awk -F. '/\.username=.root.$/ {print $2; exit}')"
    if [ -n "$RPCD_SEC" ]; then
        READ_LIST="$(uci -q get "rpcd.${RPCD_SEC}.read" || true)"
        WRITE_LIST="$(uci -q get "rpcd.${RPCD_SEC}.write" || true)"
        case " $READ_LIST " in
            *" * "*) ;;
            *)
                for acl in jiohome luci-app-clientmonitor openwrt-services luci-app-adguard-lan jiohome-adguard-overview; do
                    case " $READ_LIST " in *" $acl "*) ;; *) uci -q add_list "rpcd.${RPCD_SEC}.read=$acl" ;; esac
                done
                ;;
        esac
        case " $WRITE_LIST " in
            *" * "*) ;;
            *)
                for acl in jiohome luci-app-clientmonitor openwrt-services luci-app-adguard-lan; do
                    case " $WRITE_LIST " in *" $acl "*) ;; *) uci -q add_list "rpcd.${RPCD_SEC}.write=$acl" ;; esac
                done
                ;;
        esac
        uci -q commit rpcd
    fi
fi

# Preserve across sysupgrade
SYSUPG="/etc/sysupgrade.conf"
touch "$SYSUPG"
for p in \
    /www/jioidu/ \
    /www/jiohome-entry.html \
    /www/index.html \
    /etc/jiohome_adguard.json \
    /etc/adguard_lan_clients.json \
    /etc/clientmonitor_settings.json \
    /etc/clientmonitor_blocked.json \
    /etc/clientmonitor_approved.json \
    /etc/hotplug.d/dhcp/10-clientmonitor-quarantine \
    /etc/hotplug.d/iface/99-wg-dns-failover \
    /etc/hotplug.d/iface/99-jiohome-wan \
    /etc/init.d/wg-watchdog \
    /etc/nftables.d/20-clientmonitor-block.nft \
    /etc/nftables.d/25-adguard-lan.nft \
    /etc/sysctl.d/99-performance-buffers.conf \
    /etc/dnsmasq.jio.conf \
    /etc/nlbwmon_data \
    /etc/crontabs/root \
    /etc/rc.local \
    /usr/libexec/clientmonitor-backend.lua \
    /usr/libexec/adguard-lan-backend.lua \
    /usr/libexec/openwrt-services-backend.lua \
    /usr/libexec/rpcd/luci.clientmonitor \
    /usr/libexec/rpcd/luci.adguard_lan \
    /usr/libexec/rpcd/adguard-overview \
    /usr/libexec/rpcd/openwrt.services \
    /usr/sbin/wifi-channel-optimizer \
    /usr/sbin/wifi-scan-adjust \
    /usr/sbin/wg-watchdog.sh \
    /usr/share/rpcd/acl.d/clientmonitor.json \
    /usr/share/rpcd/acl.d/luci-app-adguard-lan.json \
    /usr/share/rpcd/acl.d/adguard-overview.json \
    /usr/share/rpcd/acl.d/openwrt-services.json \
    /usr/share/rpcd/acl.d/jiohome.json
do
    append_line_once "$p" "$SYSUPG"
done

touch /www/jioidu/index.html /www/index.html /www/jiohome-entry.html 2>/dev/null || true
touch /www/jioidu/plugins/index.json /www/jioidu/plugins/*/*.js 2>/dev/null || true

log "Reloading services..."
/etc/init.d/cron enable >/dev/null 2>&1 || true
/etc/init.d/cron restart >/dev/null 2>&1 || true
/etc/init.d/rpcd restart >/dev/null 2>&1 || /etc/init.d/rpcd reload >/dev/null 2>&1 || true
/etc/init.d/uhttpd restart >/dev/null 2>&1 || /etc/init.d/uhttpd reload >/dev/null 2>&1 || true
/etc/init.d/firewall reload >/dev/null 2>&1 || true
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true

LAN_IP="$(uci -q get network.lan.ipaddr | cut -d/ -f1 || true)"
[ -n "$LAN_IP" ] || LAN_IP="192.168.1.1"

printf '\n'
log "Installation complete!"
log "  Jio Home OS  : http://%s/" "$LAN_IP"
log "  Recovery LuCI: http://%s/cgi-bin/luci/" "$LAN_IP"
log "  Optional tools (AdGuard Home, SQM QoS, WireGuard) can be configured"
log "  directly from the setup popups on the Overview page."
printf '\n'
