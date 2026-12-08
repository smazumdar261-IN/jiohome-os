#!/bin/sh
# Jio Home OS — Loop-free AdGuard / WireGuard DNS Watchdog
# Fails over to the router's live ISP/WAN DNS within ~1-2 seconds if AdGuard
# or its WireGuard tunnel drops, and never loops back to localhost/LAN IP.

CFG_FILE="/etc/jiohome_adguard.json"
SERVERS_FILE="/tmp/dnsmasq.servers"
STATE_FLAG="/tmp/jiohome_adguard_state"
CHECK_INTERVAL=2
BOUNCE_COOLDOWN=120
LAST_BOUNCE=0

read_cfg() {
    [ -r "$CFG_FILE" ] || return 1
    ENABLED=$(jsonfilter -i "$CFG_FILE" -e '@.enabled' 2>/dev/null || echo "false")
    MODE=$(jsonfilter -i "$CFG_FILE" -e '@.mode' 2>/dev/null || echo "local")
    DASH_URL=$(jsonfilter -i "$CFG_FILE" -e '@.dashboard_url' 2>/dev/null || echo "")
    DNS_IP=$(jsonfilter -i "$CFG_FILE" -e '@.dns_ip' 2>/dev/null || echo "")
    DNS_PORT=$(jsonfilter -i "$CFG_FILE" -e '@.dns_port' 2>/dev/null || echo "53")
    WG_IFACE=$(jsonfilter -i "$CFG_FILE" -e '@.wg_iface' 2>/dev/null || echo "")
    [ -n "$DNS_PORT" ] || DNS_PORT=53
    [ "$ENABLED" = "true" ] && [ -n "$DNS_IP" ]
}

get_lan_ip() {
    uci -q get network.lan.ipaddr 2>/dev/null | awk -F/ '{print $1; exit}'
}

get_isp_dns() {
    LAN_IP="$(get_lan_ip)"
    WAN_DNS="$(ubus call network.interface.wan status 2>/dev/null | jsonfilter -e '@["dns-server"][*]' 2>/dev/null || true)"
    WAN6_DNS="$(ubus call network.interface.wan6 status 2>/dev/null | jsonfilter -e '@["dns-server"][*]' 2>/dev/null || true)"
    AUTO_IPS=""
    for rf in /tmp/resolv.conf.d/resolv.conf.auto /tmp/resolv.conf.auto; do
        if [ -r "$rf" ]; then
            AUTO_IPS="$AUTO_IPS $(awk '/^nameserver[[:space:]]+[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/ { print $2 }' "$rf")"
        fi
    done
    GW_IP="$(ip -4 route show default 2>/dev/null | awk '{print $3; exit}')"

    LIST=$(
        {
            printf '%s\n' "$WAN_DNS"
            printf '%s\n' "$AUTO_IPS" | tr ' ' '\n'
            [ -n "$GW_IP" ] && [ "$GW_IP" != "$LAN_IP" ] && printf '%s\n' "$GW_IP"
            printf '%s\n' "$WAN6_DNS"
        } | awk -v lan="$LAN_IP" -v adg="$DNS_IP" '
            NF && $1 != lan && $1 != adg && $1 !~ /^127\./ && $1 != "0.0.0.0" && !seen[$1]++ { print $1 }
        '
    )
    if [ -z "$LIST" ]; then
        printf '1.1.1.1\n9.9.9.9\n'
    else
        printf '%s\n' "$LIST"
    fi
}

wg_route_up() {
    [ -n "$WG_IFACE" ] || return 0
    ip route get "$DNS_IP" 2>/dev/null | grep -q "dev $WG_IFACE"
}

wg_handshake_fresh() {
    [ -n "$WG_IFACE" ] || return 0
    LAST_HS=$(wg show "$WG_IFACE" latest-handshakes 2>/dev/null | awk 'NR==1 {print $2}')
    [ -n "$LAST_HS" ] && [ "$LAST_HS" -gt 0 ] 2>/dev/null || return 1
    NOW=$(date +%s)
    [ $((NOW - LAST_HS)) -lt 150 ]
}

check_adguard_dns() {
    if [ -n "$WG_IFACE" ]; then
        wg_route_up || return 1
    fi
    if [ "$DNS_PORT" = "53" ]; then
        timeout 1 nslookup google.com "$DNS_IP" >/dev/null 2>&1 && return 0
        return 1
    fi
    # Non-53 local or custom port: verify local/remote AdGuard API or socket
    if [ -n "$DASH_URL" ] && command -v curl >/dev/null 2>&1; then
        curl -skf -m 1 "${DASH_URL%/}/control/status" >/dev/null 2>&1 && return 0
        # API might require auth (401 means AdGuard IS up and listening!)
        CODE=$(curl -sko /dev/null -w '%{http_code}' -m 1 "${DASH_URL%/}/control/status" 2>/dev/null || echo "000")
        [ "$CODE" = "200" ] || [ "$CODE" = "401" ] && return 0
    fi
    if [ "$MODE" = "local" ]; then
        pidof AdGuardHome >/dev/null 2>&1 && return 0
    fi
    return 1
}

set_servers_adguard() {
    if [ "$DNS_PORT" = "53" ]; then
        NEW_CONTENT="server=${DNS_IP}"
    else
        NEW_CONTENT="server=${DNS_IP}#${DNS_PORT}"
    fi
    if [ "$(cat "$SERVERS_FILE" 2>/dev/null)" != "$NEW_CONTENT" ]; then
        printf '%s\n' "$NEW_CONTENT" > "$SERVERS_FILE"
        chmod 644 "$SERVERS_FILE"
        echo "up" > "$STATE_FLAG"
        /etc/init.d/dnsmasq reload >/dev/null 2>&1
        logger -t wg-watchdog "AdGuard DNS (${DNS_IP}:${DNS_PORT}) healthy; active"
    fi
}

set_servers_fallback() {
    FALLBACK_IPS=$(get_isp_dns)
    NEW_CONTENT=$(printf '%s\n' "$FALLBACK_IPS" | awk 'NF { printf "server=%s\n", $1 }')
    if [ "$(cat "$SERVERS_FILE" 2>/dev/null)" != "$NEW_CONTENT" ]; then
        printf '%s\n' "$NEW_CONTENT" > "$SERVERS_FILE"
        chmod 644 "$SERVERS_FILE"
        echo "fallback" > "$STATE_FLAG"
        /etc/init.d/dnsmasq reload >/dev/null 2>&1
        logger -t wg-watchdog "AdGuard unreachable; switched immediately to ISP DNS ($(echo "$FALLBACK_IPS" | tr '\n' ' '))"
    fi
}

while true; do
    if ! read_cfg; then
        rm -f "$STATE_FLAG"
        sleep 15
        continue
    fi

    # Self-loop guard: never let dnsmasq forward to itself on port 53
    LAN_IP="$(get_lan_ip)"
    DM_PORT="$(uci -q get dhcp.@dnsmasq[0].port 2>/dev/null || echo 53)"
    [ -n "$DM_PORT" ] || DM_PORT=53
    if [ "$DNS_PORT" = "$DM_PORT" ] && { [ "$DNS_IP" = "127.0.0.1" ] || [ "$DNS_IP" = "$LAN_IP" ]; }; then
        set_servers_fallback
        sleep 5
        continue
    fi

    if check_adguard_dns; then
        set_servers_adguard
    else
        set_servers_fallback
        if [ -n "$WG_IFACE" ] && { ! wg_route_up || ! wg_handshake_fresh; }; then
            if ping -c 1 -W 1 1.1.1.1 >/dev/null 2>&1 || ping -c 1 -W 1 8.8.8.8 >/dev/null 2>&1; then
                NOW=$(date +%s)
                if [ $((NOW - LAST_BOUNCE)) -ge "$BOUNCE_COOLDOWN" ]; then
                    LAST_BOUNCE="$NOW"
                    logger -t wg-watchdog "WireGuard $WG_IFACE stale; bouncing interface"
                    ifdown "$WG_IFACE" >/dev/null 2>&1
                    sleep 2
                    ifup "$WG_IFACE" >/dev/null 2>&1
                    sleep 2
                    if check_adguard_dns; then
                        set_servers_adguard
                    fi
                fi
            fi
        fi
    fi
    sleep "$CHECK_INTERVAL"
done
