#!/bin/sh
# Jio Home OS — Clean Uninstaller (restores default LuCI landing page & ISP DNS)
set -eu

log() { printf '[JioHome OS] %s\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then
    printf '[ERR ] Run as root on the OpenWrt router.\n' >&2
    exit 1
fi

log "Stopping watchdog & restoring standard DNS..."
/etc/init.d/wg-watchdog stop >/dev/null 2>&1 || true
/etc/init.d/wg-watchdog disable >/dev/null 2>&1 || true
uci -q set dhcp.@dnsmasq[0].noresolv='0' || true
uci -q delete dhcp.@dnsmasq[0].serversfile || true
uci -q commit dhcp
rm -f /tmp/dnsmasq.servers /tmp/jiohome_adguard_state /tmp/adguard_overview_cache.json

log "Restoring LuCI landing page..."
if [ -f /www/index.html.luci.bak ]; then
    mv -f /www/index.html.luci.bak /www/index.html
else
    cat <<'EOF' > /www/index.html
<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<head><meta http-equiv="refresh" content="0; URL=/cgi-bin/luci/" /></head>
<body style="background-color: white"><a style="color: black; font-family: arial, helvetica, sans-serif;" href="/cgi-bin/luci/">LuCI - Lua Configuration Interface</a></body>
</html>
EOF
fi

uci -q delete uhttpd.main.index_page || true
uci -q commit uhttpd
uci -q delete firewall.intercept_dns || true
uci -q delete firewall.reject_dot_lan || true
uci -q commit firewall

rm -rf /www/jioidu \
       /www/jiohome-entry.html \
       /etc/jiohome_adguard.json \
       /etc/adguard_lan_clients.json \
       /etc/clientmonitor_settings.json \
       /etc/hotplug.d/dhcp/10-clientmonitor-quarantine \
       /etc/hotplug.d/iface/98-jiohome-heal \
       /etc/hotplug.d/iface/99-wg-dns-failover \
       /etc/hotplug.d/iface/99-jiohome-wan \
       /etc/jiohome_pending_deps \
       /usr/sbin/jiohome-heal \
       /etc/init.d/wg-watchdog \
       /etc/nftables.d/20-clientmonitor-block.nft \
       /etc/nftables.d/25-adguard-lan.nft \
       /etc/dnsmasq.jio.conf \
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

/etc/init.d/rpcd restart >/dev/null 2>&1 || true
/etc/init.d/uhttpd restart >/dev/null 2>&1 || true
/etc/init.d/firewall reload >/dev/null 2>&1 || true
/etc/init.d/dnsmasq restart >/dev/null 2>&1 || true

log "Uninstalled cleanly. Default LuCI restored at /."
