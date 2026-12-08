#!/usr/bin/lua
local json = require "luci.jsonc"
local uci = require("uci").cursor()

local CFG_FILE     = "/etc/jiohome_adguard.json"
local CLIENTS_FILE = "/etc/adguard_lan_clients.json"
local NFT_FILE     = "/etc/nftables.d/25-adguard-lan.nft"
local SERVERS_FILE = "/tmp/dnsmasq.servers"
local CACHE_FILE   = "/tmp/adguard_overview_cache.json"

local action = arg[1] or "status"

local function trim(s)
    return (tostring(s or "")):match("^%s*(.-)%s*$")
end

local function load_json_file(path, default)
    local f = io.open(path, "r")
    if not f then return default end
    local raw = f:read("*a")
    f:close()
    local parsed = json.parse(raw or "")
    return (type(parsed) == "table") and parsed or default
end

local function save_json_file(path, tbl, mode)
    local f = io.open(path, "w")
    if not f then return false end
    f:write(json.stringify(tbl, true))
    f:close()
    if mode then os.execute("chmod " .. mode .. " " .. path .. " >/dev/null 2>&1") end
    return true
end

local function get_lan_ip()
    local raw = uci:get("network", "lan", "ipaddr")
    if type(raw) == "table" then raw = raw[1] end
    local ip = tostring(raw or "192.168.1.1"):match("^([%d%.]+)")
    return ip or "192.168.1.1"
end

local function load_config()
    local lan_ip = get_lan_ip()
    local cfg = load_json_file(CFG_FILE, {})
    local mode = (cfg.mode == "remote") and "remote" or "local"
    local web_port = tonumber(cfg.web_port) or 3000
    local dns_port = tonumber(cfg.dns_port) or (mode == "local" and 5353 or 53)
    local dns_ip = trim(cfg.dns_ip or "")
    local dash_url = trim(cfg.dashboard_url or "")
    if mode == "local" then
        if dns_ip == "" then dns_ip = "127.0.0.1" end
        if dash_url == "" then dash_url = "http://" .. lan_ip .. ":" .. web_port end
    end
    return {
        enabled = (cfg.enabled == true),
        mode = mode,
        dashboard_url = dash_url,
        web_port = web_port,
        dns_ip = dns_ip,
        dns_port = dns_port,
        wg_iface = trim(cfg.wg_iface or ""),
        username = trim(cfg.username or ""),
        password = tostring(cfg.password or "")
    }
end

local function get_wg_ifaces()
    local list = {}
    uci:foreach("network", "interface", function(s)
        if s.proto == "wireguard" then
            table.insert(list, { id = s[".name"], disabled = (tostring(s.disabled or "0") == "1") })
        end
    end)
    return list
end

local function get_isp_dns_list(adg_dns_ip)
    local lan_ip = get_lan_ip()
    local seen = {}
    local out = {}
    local function add_ip(ip)
        ip = trim(ip)
        if ip:match("^%d+%.%d+%.%d+%.%d+$")
            and not ip:match("^127%.")
            and ip ~= "0.0.0.0"
            and ip ~= lan_ip
            and ip ~= adg_dns_ip
            and not seen[ip] then
            seen[ip] = true
            table.insert(out, ip)
        end
    end

    local p_wan = io.popen("ubus call network.interface.wan status 2>/dev/null", "r")
    if p_wan then
        local st = json.parse(p_wan:read("*a") or "")
        p_wan:close()
        if type(st) == "table" and type(st["dns-server"]) == "table" then
            for _, ip in ipairs(st["dns-server"]) do add_ip(ip) end
        end
    end

    for _, rf in ipairs({ "/tmp/resolv.conf.d/resolv.conf.auto", "/tmp/resolv.conf.auto" }) do
        local f = io.open(rf, "r")
        if f then
            for line in f:lines() do
                local ns = line:match("^nameserver%s+([%d%.]+)")
                if ns then add_ip(ns) end
            end
            f:close()
        end
    end

    local p_rt = io.popen("ip -4 route show default 2>/dev/null", "r")
    if p_rt then
        for line in p_rt:lines() do
            local gw = line:match("^default via ([%d%.]+)")
            if gw then add_ip(gw); break end
        end
        p_rt:close()
    end

    if #out == 0 then
        out = { "1.1.1.1", "9.9.9.9" }
    end
    return out
end

local function get_ont_dns(adg_dns_ip)
    local list = get_isp_dns_list(adg_dns_ip)
    return list[1] or "1.1.1.1"
end

local function get_static_leases()
    local by_mac = {}
    uci:foreach("dhcp", "host", function(s)
        if s.mac and s.ip and s.ip ~= "" then
            local m = tostring(s.mac):lower()
            by_mac[m] = { section = s[".name"], mac = m, ip = s.ip or "", name = s.name or "" }
        end
    end)
    return by_mac
end

local function sanitize_all_dhcp_hosts()
    local fixed = false
    uci:foreach("dhcp", "host", function(s)
        if s.name and tostring(s.name) ~= "" and tostring(s.name):match("[^%w%-]") then
            local m = tostring(s.mac or ""):lower():gsub(":", ""):sub(7, 12)
            local safe = tostring(s.name):gsub("[^%w%-]+", "-"):gsub("^%-+", ""):gsub("%-+$", "")
            if safe == "" then safe = "dev-" .. (m ~= "" and m or "host") end
            uci:set("dhcp", s[".name"], "name", safe)
            fixed = true
        end
    end)
    return fixed
end

local function bind_static_lease_in_uci(mac, ip, name)
    mac = mac:lower()
    if not ip or not ip:match("^%d+%.%d+%.%d+%.%d+$") then
        return false, "Valid IPv4 address required to bind static lease"
    end
    local clean_name = trim(name):gsub("[^%w%-]+", "-"):gsub("^%-+", ""):gsub("%-+$", "")
    if clean_name == "" or clean_name == "*" then
        clean_name = "adguard-" .. mac:gsub(":", ""):sub(7, 12)
    end
    sanitize_all_dhcp_hosts()

    local found_sec = nil
    uci:foreach("dhcp", "host", function(s)
        if s.mac and tostring(s.mac):lower() == mac then
            found_sec = s[".name"]
        end
    end)

    if found_sec then
        uci:set("dhcp", found_sec, "ip", ip)
        local cur_n = tostring(uci:get("dhcp", found_sec, "name") or "")
        if cur_n == "" or cur_n:match("[^%w%-]") then
            uci:set("dhcp", found_sec, "name", clean_name)
        end
    else
        local sid = uci:add("dhcp", "host")
        uci:set("dhcp", sid, "mac", mac)
        uci:set("dhcp", sid, "ip", ip)
        uci:set("dhcp", sid, "name", clean_name)
        uci:set("dhcp", sid, "dns", "1")
    end
    return true
end

local function flush_dns_conntrack(ip)
    if ip and ip:match("^%d+%.%d+%.%d+%.%d+$") then
        os.execute(string.format("conntrack -D -p udp --dport 53 -s %s >/dev/null 2>&1; conntrack -D -p tcp --dport 53 -s %s >/dev/null 2>&1", ip, ip))
    end
end

local function sync_nftables(clients_map, changed_ips)
    local cfg = load_config()
    if not cfg.enabled then
        local f = io.open(NFT_FILE, "w")
        if f then f:write("# AdGuard LAN routing inactive (disabled)\n"); f:close() end
        os.execute("/etc/init.d/firewall reload >/dev/null 2>&1")
        return
    end

    local lan_ip = get_lan_ip()
    local ont_dns = get_ont_dns(cfg.dns_ip)
    local static_by_mac = get_static_leases()

    local ip_set = {}
    local ip_list = {}
    for mac, entry in pairs(clients_map) do
        if type(entry) == "table" and entry.enabled then
            local static = static_by_mac[mac:lower()]
            local ip = (static and static.ip ~= "" and static.ip) or entry.ip
            if ip and ip:match("^%d+%.%d+%.%d+%.%d+$") and not ip_set[ip] then
                ip_set[ip] = true
                table.insert(ip_list, ip)
            end
        end
    end
    table.sort(ip_list)

    local f = io.open(NFT_FILE, "w")
    if f then
        f:write("set adguard_lan_ips {\n")
        f:write("    type ipv4_addr\n")
        f:write("    flags interval\n")
        if #ip_list > 0 then
            f:write("    elements = {\n")
            for idx, ip in ipairs(ip_list) do
                f:write("        " .. ip .. (idx < #ip_list and ",\n" or "\n"))
            end
            f:write("    }\n")
        end
        f:write("}\n\n")
        f:write("chain adguard_lan_dstnat {\n")
        f:write("    type nat hook prerouting priority dstnat - 1; policy accept;\n")
        f:write(string.format("    iifname \"br-lan\" ip saddr @adguard_lan_ips meta l4proto { tcp, udp } th dport 53 dnat ip to %s:53\n", lan_ip))
        f:write(string.format("    iifname \"br-lan\" ip saddr != @adguard_lan_ips ip daddr %s meta l4proto { tcp, udp } th dport 53 dnat ip to %s:53\n", lan_ip, ont_dns))
        f:write("}\n\n")
        f:write("chain adguard_lan_dot_reject {\n")
        f:write("    type filter hook forward priority filter - 5; policy accept;\n")
        f:write("    iifname \"br-lan\" oifname != \"br-lan\" ip saddr @adguard_lan_ips meta l4proto { tcp, udp } th dport 853 reject with icmpx type admin-prohibited\n")
        f:write("}\n")
        f:close()
    end

    local has_set = (os.execute("nft list set inet fw4 adguard_lan_ips >/dev/null 2>&1") == 0)
    local has_chain = (os.execute("nft list chain inet fw4 adguard_lan_dstnat >/dev/null 2>&1") == 0)
    local need_reload = (not has_set or not has_chain)
    if has_chain then
        local p = io.popen("nft list chain inet fw4 adguard_lan_dstnat 2>/dev/null", "r")
        local out = p and p:read("*a") or ""
        if p then p:close() end
        if not out:find(ont_dns, 1, true) or not out:find(lan_ip, 1, true) then
            need_reload = true
        end
    end

    if need_reload then
        os.execute("/etc/init.d/firewall reload >/dev/null 2>&1")
    else
        os.execute("nft flush set inet fw4 adguard_lan_ips >/dev/null 2>&1")
        if #ip_list > 0 then
            os.execute(string.format("nft add element inet fw4 adguard_lan_ips '{ %s }' >/dev/null 2>&1", table.concat(ip_list, ", ")))
        end
    end

    if changed_ips then
        for _, cip in ipairs(changed_ips) do
            flush_dns_conntrack(cip)
        end
    end
end

local function collect_devices()
    local local_macs = {}
    local p_if = io.popen("cat /sys/class/net/*/address 2>/dev/null", "r")
    if p_if then
        for lmac in p_if:lines() do
            local clean = lmac:match("^([%x:]+)$")
            if clean then local_macs[clean:lower()] = true end
        end
        p_if:close()
    end

    local lan_ip = get_lan_ip()
    local lan_prefix = lan_ip:match("^(%d+%.%d+%.%d+%.)") or "192.168.1."

    local devices = {}
    local function ensure(mac)
        mac = mac:lower()
        if not devices[mac] then
            devices[mac] = {
                mac = mac, ip = "", hostname = "", online = false,
                conn_type = "", is_static = false, adguard_enabled = false
            }
        end
        return devices[mac]
    end

    local p_iw = io.popen("for dev in $(iw dev 2>/dev/null | awk '/Interface/{i=$2} /type AP/{print i}'); do iw dev \"$dev\" station dump 2>/dev/null; done", "r")
    if p_iw then
        local cur_mac = nil
        for line in p_iw:lines() do
            local m = line:match("^Station%s+([%x:]+)")
            if m then
                cur_mac = m:lower()
                if not local_macs[cur_mac] then
                    local d = ensure(cur_mac)
                    d.online = true
                    d.conn_type = "Wi-Fi"
                end
            elseif cur_mac and not local_macs[cur_mac] then
                local inact = line:match("inactive time:%s+(%d+)%s+ms")
                if inact and tonumber(inact) > 300000 then
                    devices[cur_mac].online = false
                end
            end
        end
        p_iw:close()
    end

    local p_br = io.popen("brctl showmacs br-lan 2>/dev/null", "r")
    if p_br then
        for line in p_br:lines() do
            local port, bmac, is_loc, age = line:match("^%s*(%d+)%s+([%x:]+)%s+(%a+)%s+([%d%.]+)")
            if bmac and is_loc == "no" then
                bmac = bmac:lower()
                if not local_macs[bmac] and (tonumber(age) or 999) < 180 then
                    local d = ensure(bmac)
                    d.online = true
                    local p_num = tonumber(port) or 0
                    if d.conn_type == "" then
                        d.conn_type = (p_num >= 1 and p_num <= 4) and "Ethernet" or "Wi-Fi"
                    end
                end
            end
        end
        p_br:close()
    end

    local p_neigh = io.popen("ip -4 neigh show dev br-lan 2>/dev/null", "r")
    if p_neigh then
        for line in p_neigh:lines() do
            local ip, mac, state = line:match("^([%d%.]+)%s+lladdr%s+([%x:]+)%s+(%S+)")
            if ip and mac and ip:sub(1, #lan_prefix) == lan_prefix then
                mac = mac:lower()
                if not local_macs[mac] then
                    local d = ensure(mac)
                    d.ip = ip
                    if state == "REACHABLE" or state == "DELAY" or state == "PROBE" then
                        d.online = true
                    end
                end
            end
        end
        p_neigh:close()
    end

    local f_arp = io.open("/proc/net/arp", "r")
    if f_arp then
        for line in f_arp:lines() do
            local ip, _, flags, mac, _, dev = line:match("^(%d+%.%d+%.%d+%.%d+)%s+%S+%s+(%S+)%s+([%x:]+)%s+%S+%s+(%S+)")
            if ip and mac and dev == "br-lan" and mac ~= "00:00:00:00:00:00" and ip:sub(1, #lan_prefix) == lan_prefix then
                mac = mac:lower()
                if not local_macs[mac] then
                    local d = ensure(mac)
                    if d.ip == "" then d.ip = ip end
                    if flags == "0x2" and d.conn_type == "" then d.conn_type = "LAN" end
                end
            end
        end
        f_arp:close()
    end

    local f_leases = io.open("/tmp/dhcp.leases", "r")
    if f_leases then
        for line in f_leases:lines() do
            local _, mac, ip, name = line:match("^(%d+)%s+([%x:]+)%s+([%d%.]+)%s+(%S+)")
            if mac and ip and ip:sub(1, #lan_prefix) == lan_prefix then
                mac = mac:lower()
                if not local_macs[mac] then
                    local d = ensure(mac)
                    if d.ip == "" then d.ip = ip end
                    if d.hostname == "" and name and name ~= "*" then d.hostname = name end
                end
            end
        end
        f_leases:close()
    end

    local static_by_mac = get_static_leases()
    for mac, st in pairs(static_by_mac) do
        if not local_macs[mac] then
            local d = ensure(mac)
            d.is_static = true
            if st.ip ~= "" then d.ip = st.ip end
            if st.name ~= "" then d.hostname = st.name end
        end
    end

    local parsed_n = load_json_file("/etc/clientmonitor_names.json", {})
    for mac, cname in pairs(parsed_n) do
        mac = tostring(mac):lower()
        if type(cname) == "string" and cname ~= "" and devices[mac] then
            devices[mac].hostname = cname
        end
    end

    local clients_map = load_json_file(CLIENTS_FILE, {})
    for mac, entry in pairs(clients_map) do
        mac = mac:lower()
        if type(entry) == "table" and entry.enabled and not local_macs[mac] then
            local d = ensure(mac)
            d.adguard_enabled = true
            if d.ip == "" and entry.ip then d.ip = entry.ip end
            if d.hostname == "" and entry.name then d.hostname = entry.name end
        end
    end

    local list = {}
    for _, d in pairs(devices) do
        if d.hostname == "" then d.hostname = "Unknown Device" end
        if d.conn_type == "" then d.conn_type = "LAN" end
        table.insert(list, d)
    end

    table.sort(list, function(a, b)
        if a.online ~= b.online then return a.online end
        if a.adguard_enabled ~= b.adguard_enabled then return a.adguard_enabled end
        if a.is_static ~= b.is_static then return a.is_static end
        return (a.hostname:lower() < b.hostname:lower())
    end)

    return list
end

local function check_adguard_health(cfg)
    if not cfg.enabled or cfg.dns_ip == "" then
        return false, false, nil, false
    end

    local wg_up = true
    local route_ok = true
    local hs_age = nil
    if cfg.wg_iface ~= "" then
        wg_up = false
        local p_wg = io.popen("wg show " .. cfg.wg_iface .. " latest-handshakes 2>/dev/null", "r")
        if p_wg then
            local out = p_wg:read("*a") or ""
            p_wg:close()
            local ts = tonumber(out:match("%s+(%d+)"))
            if ts and ts > 0 then
                hs_age = os.time() - ts
                wg_up = (hs_age < 180)
            end
        end
        route_ok = (os.execute("ip route get " .. cfg.dns_ip .. " 2>/dev/null | grep -q 'dev " .. cfg.wg_iface .. "'") == 0)
    end

    local dns_ok = false
    if route_ok then
        if cfg.dns_port == 53 then
            dns_ok = (os.execute("timeout 1 nslookup google.com " .. cfg.dns_ip .. " >/dev/null 2>&1") == 0)
        else
            local base = (cfg.mode == "local") and ("http://127.0.0.1:" .. cfg.web_port) or cfg.dashboard_url:gsub("/+$", "")
            local p_c = io.popen("curl -sko /dev/null -w '%{http_code}' -m 1 '" .. base .. "/control/status' 2>/dev/null", "r")
            local code = p_c and trim(p_c:read("*a")) or ""
            if p_c then p_c:close() end
            dns_ok = (code == "200" or code == "401")
        end
    end
    return (route_ok and wg_up), route_ok, hs_age, dns_ok
end

local function get_tunnel_status()
    local cfg = load_config()
    local wg_ok, route_ok, hs_age, dns_ok = check_adguard_health(cfg)
    local active_servers = ""
    local f_srv = io.open(SERVERS_FILE, "r")
    if f_srv then
        active_servers = trim(f_srv:read("*a")):gsub("\n", ", ")
        f_srv:close()
    end
    local using_adguard = cfg.enabled and cfg.dns_ip ~= "" and (active_servers:find(cfg.dns_ip, 1, true) ~= nil)
    return {
        configured = cfg.enabled,
        mode = cfg.mode,
        dashboard_url = cfg.dashboard_url,
        dns_ip = cfg.dns_ip,
        dns_port = cfg.dns_port,
        wg_iface = cfg.wg_iface,
        wg_up = wg_ok,
        wg_route = route_ok,
        handshake_age_sec = hs_age,
        adguard_dns_ok = dns_ok,
        router_using_adguard = using_adguard,
        active_servers = active_servers,
        ont_dns = get_ont_dns(cfg.dns_ip),
        lan_ip = get_lan_ip()
    }
end

if action == "status" then
    if sanitize_all_dhcp_hosts() then
        uci:commit("dhcp")
        os.execute("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
    end
    local status = get_tunnel_status()
    status.devices = collect_devices()
    print(json.stringify(status))
    os.exit(0)
end

if action == "get_config" then
    local cfg = load_config()
    local local_detected = (os.execute("pidof AdGuardHome >/dev/null 2>&1 || [ -f /etc/config/adguardhome ]") == 0)
    local sqm_enabled, sqm_down, sqm_up = false, 0, 0
    uci:foreach("sqm", "queue", function(s)
        sqm_enabled = (tostring(s.enabled or "0") == "1")
        sqm_down = tonumber(s.download) or 0
        sqm_up = tonumber(s.upload) or 0
    end)
    print(json.stringify({
        enabled = cfg.enabled,
        mode = cfg.mode,
        dashboard_url = cfg.dashboard_url,
        web_port = cfg.web_port,
        dns_ip = cfg.dns_ip,
        dns_port = cfg.dns_port,
        wg_iface = cfg.wg_iface,
        username = cfg.username,
        has_password = (cfg.password ~= ""),
        lan_ip = get_lan_ip(),
        local_detected = local_detected,
        wg_ifaces = get_wg_ifaces(),
        sqm = { available = (os.execute("[ -f /etc/config/sqm ]") == 0), enabled = sqm_enabled, download_kbps = sqm_down, upload_kbps = sqm_up }
    }))
    os.exit(0)
end

if action == "save_config" then
    local raw = io.read("*a")
    local req = json.parse(raw or "")
    if type(req) ~= "table" then
        print(json.stringify({ success = false, error = "Invalid JSON payload" }))
        os.exit(1)
    end

    local prev = load_config()
    local lan_ip = get_lan_ip()
    local enabled = (req.enabled == true or req.enabled == "true" or req.enabled == 1)
    local mode = (req.mode == "remote") and "remote" or "local"
    local web_port = tonumber(req.web_port) or 3000
    local dns_port = tonumber(req.dns_port) or (mode == "local" and 5353 or 53)
    local dns_ip = trim(req.dns_ip or "")
    local dash_url = trim(req.dashboard_url or "")
    local wg_iface = trim(req.wg_iface or "")
    local username = trim(req.username or "")
    local password = (req.password ~= nil and tostring(req.password) ~= "") and tostring(req.password) or prev.password

    if req.clear_auth == true then
        username = ""
        password = ""
    end

    if mode == "local" then
        dns_ip = "127.0.0.1"
        if dash_url == "" then dash_url = "http://" .. lan_ip .. ":" .. web_port end
        wg_iface = ""
    else
        if enabled and not dns_ip:match("^%d+%.%d+%.%d+%.%d+$") then
            print(json.stringify({ success = false, error = "Enter a valid AdGuard DNS IPv4 address" }))
            os.exit(1)
        end
        if enabled and dash_url == "" and dns_ip ~= "" then
            dash_url = "http://" .. dns_ip .. ":" .. web_port
        end
    end

    if wg_iface ~= "" and not wg_iface:match("^[%w_%-]+$") then
        print(json.stringify({ success = false, error = "Invalid WireGuard interface name" }))
        os.exit(1)
    end

    local dm_port = tonumber(uci:get("dhcp", "@dnsmasq[0]", "port") or "53") or 53
    if enabled and dns_port == dm_port and (dns_ip == "127.0.0.1" or dns_ip == lan_ip) then
        print(json.stringify({
            success = false,
            error = "DNS loop prevented: dnsmasq already listens on port " .. dm_port .. ". Run local AdGuard Home DNS on port 5353."
        }))
        os.exit(1)
    end

    local new_cfg = {
        enabled = enabled,
        mode = mode,
        dashboard_url = dash_url,
        web_port = web_port,
        dns_ip = dns_ip,
        dns_port = dns_port,
        wg_iface = wg_iface,
        username = username,
        password = password
    }
    save_json_file(CFG_FILE, new_cfg, "600")
    os.remove(CACHE_FILE)

    local dm_sec = nil
    uci:foreach("dhcp", "dnsmasq", function(s) if not dm_sec then dm_sec = s[".name"] end end)

local function ensure_wg_firewall_zone(wg_iface)
    if not wg_iface or wg_iface == "" then return end
    local already_zoned = false
    uci:foreach("firewall", "zone", function(z)
        local nets = z.network
        if type(nets) == "string" then
            for tok in nets:gmatch("%S+") do
                if tok == wg_iface then already_zoned = true end
            end
        elseif type(nets) == "table" then
            for _, tok in ipairs(nets) do
                if tok == wg_iface then already_zoned = true end
            end
        end
    end)
    if not already_zoned then
        uci:set("firewall", "vpn", "zone")
        uci:set("firewall", "vpn", "name", "vpn")
        uci:set("firewall", "vpn", "input", "ACCEPT")
        uci:set("firewall", "vpn", "output", "ACCEPT")
        uci:set("firewall", "vpn", "forward", "ACCEPT")
        uci:set("firewall", "vpn", "masq", "1")
        uci:set("firewall", "vpn", "mtu_fix", "1")
        local existing = uci:get("firewall", "vpn", "network")
        local list = {}
        local seen = {}
        if type(existing) == "string" then
            for tok in existing:gmatch("%S+") do
                if not seen[tok] then seen[tok] = true; table.insert(list, tok) end
            end
        elseif type(existing) == "table" then
            for _, tok in ipairs(existing) do
                if not seen[tok] then seen[tok] = true; table.insert(list, tok) end
            end
        end
        if not seen[wg_iface] then table.insert(list, wg_iface) end
        uci:set("firewall", "vpn", "network", list)

        uci:set("firewall", "vpn_to_lan", "forwarding")
        uci:set("firewall", "vpn_to_lan", "src", "vpn")
        uci:set("firewall", "vpn_to_lan", "dest", "lan")

        uci:set("firewall", "lan_to_vpn", "forwarding")
        uci:set("firewall", "lan_to_vpn", "src", "lan")
        uci:set("firewall", "lan_to_vpn", "dest", "vpn")

        uci:set("firewall", "masq_vpn_to_lan", "nat")
        uci:set("firewall", "masq_vpn_to_lan", "name", "masq-vpn-to-lan")
        uci:set("firewall", "masq_vpn_to_lan", "src", "vpn")
        uci:set("firewall", "masq_vpn_to_lan", "target", "MASQUERADE")
        uci:commit("firewall")
        os.execute("/etc/init.d/firewall reload >/dev/null 2>&1")
    end
end

local function set_intercept_dns_enabled(on)
    local val = on and "1" or "0"
    local dirty = false
    if uci:get("firewall", "intercept_dns") then
        uci:set("firewall", "intercept_dns", "enabled", val)
        dirty = true
    end
    if uci:get("firewall", "reject_dot_lan") then
        uci:set("firewall", "reject_dot_lan", "enabled", val)
        dirty = true
    end
    if dirty then
        uci:commit("firewall")
    end
end

    if enabled then
        if wg_iface ~= "" then
            ensure_wg_firewall_zone(wg_iface)
        end
        set_intercept_dns_enabled(false)

        if dm_sec then
            uci:set("dhcp", dm_sec, "noresolv", "1")
            uci:delete("dhcp", dm_sec, "server")
            uci:set("dhcp", dm_sec, "serversfile", SERVERS_FILE)
            uci:commit("dhcp")
        end

        local _, _, _, dns_ok = check_adguard_health(new_cfg)
        local f_srv = io.open(SERVERS_FILE, "w")
        if f_srv then
            if dns_ok then
                f_srv:write(dns_port == 53 and ("server=" .. dns_ip .. "\n") or ("server=" .. dns_ip .. "#" .. dns_port .. "\n"))
            else
                for _, ip in ipairs(get_isp_dns_list(dns_ip)) do
                    f_srv:write("server=" .. ip .. "\n")
                end
            end
            f_srv:close()
        end

        os.execute("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
        os.execute("/etc/init.d/wg-watchdog enable >/dev/null 2>&1; /etc/init.d/wg-watchdog restart >/dev/null 2>&1 || /etc/init.d/wg-watchdog start >/dev/null 2>&1")
        local clients_map = load_json_file(CLIENTS_FILE, {})
        sync_nftables(clients_map, nil)
        print(json.stringify({ success = true, enabled = true, adguard_dns_ok = dns_ok, dashboard_url = dash_url }))
    else
        os.execute("/etc/init.d/wg-watchdog stop >/dev/null 2>&1; /etc/init.d/wg-watchdog disable >/dev/null 2>&1")
        os.remove(SERVERS_FILE)
        set_intercept_dns_enabled(true)
        if dm_sec then
            uci:set("dhcp", dm_sec, "noresolv", "0")
            uci:delete("dhcp", dm_sec, "serversfile")
            uci:commit("dhcp")
        end
        os.execute("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
        sync_nftables({}, nil)
        print(json.stringify({ success = true, enabled = false }))
    end
    os.exit(0)
end

if action == "set_sqm" then
    local raw = io.read("*a")
    local req = json.parse(raw or "")
    if type(req) ~= "table" then
        print(json.stringify({ success = false, error = "Invalid JSON payload" }))
        os.exit(1)
    end
    local enabled = (req.enabled ~= false and req.enabled ~= "0" and req.enabled ~= 0)
    local down = math.max(1000, math.floor(tonumber(req.download_kbps) or 0))
    local up = math.max(500, math.floor(tonumber(req.upload_kbps) or 0))
    local overhead = tonumber(req.overhead) or 18

    local wan_if = uci:get("network", "wan", "device") or ""
    if wan_if == "" then
        local p = io.popen("ip -4 route show default 2>/dev/null | awk '{print $5; exit}'", "r")
        if p then wan_if = trim(p:read("*a")); p:close() end
    end
    if wan_if == "" then wan_if = "wan" end

    local sqm_sec = nil
    uci:foreach("sqm", "queue", function(s) if not sqm_sec then sqm_sec = s[".name"] end end)
    if not sqm_sec then
        sqm_sec = "eth1"
        uci:set("sqm", sqm_sec, "queue")
    end

    if enabled then
        uci:set("sqm", sqm_sec, "enabled", "1")
        uci:set("sqm", sqm_sec, "interface", wan_if)
        uci:set("sqm", sqm_sec, "download", tostring(down))
        uci:set("sqm", sqm_sec, "upload", tostring(up))
        uci:set("sqm", sqm_sec, "qdisc", "cake")
        uci:set("sqm", sqm_sec, "script", "layer_cake.qos")
        uci:set("sqm", sqm_sec, "linklayer", "ethernet")
        uci:set("sqm", sqm_sec, "overhead", tostring(overhead))
        uci:set("sqm", sqm_sec, "iqdisc_opts", "nat dual-dsthost ingress")
        uci:set("sqm", sqm_sec, "eqdisc_opts", "nat dual-srchost")
        uci:commit("sqm")
        os.execute("/etc/init.d/sqm enable >/dev/null 2>&1; /etc/init.d/sqm restart >/dev/null 2>&1")
    else
        uci:set("sqm", sqm_sec, "enabled", "0")
        uci:commit("sqm")
        os.execute("/etc/init.d/sqm stop >/dev/null 2>&1; /etc/init.d/sqm disable >/dev/null 2>&1")
    end
    print(json.stringify({ success = true, enabled = enabled, interface = wan_if, download_kbps = down, upload_kbps = up }))
    os.exit(0)
end

if action == "toggle" then
    local mac = (arg[2] or ""):lower()
    local ip = trim(arg[3])
    local name = trim(arg[4])
    local enable_arg = trim(arg[5])

    if not mac:match("^[%x:]+$") then
        print(json.stringify({ success = false, error = "Invalid MAC address" }))
        os.exit(1)
    end

    local clients_map = load_json_file(CLIENTS_FILE, {})
    local enable = (enable_arg == "1" or enable_arg == "true")

    if enable then
        local ok, err = bind_static_lease_in_uci(mac, ip, name)
        if not ok then
            print(json.stringify({ success = false, error = err }))
            os.exit(1)
        end
        uci:commit("dhcp")
        os.execute("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
        clients_map[mac] = { mac = mac, ip = ip, name = name, enabled = true, updated_at = os.time() }
    else
        if clients_map[mac] and ip == "" then ip = clients_map[mac].ip or "" end
        clients_map[mac] = nil
    end

    save_json_file(CLIENTS_FILE, clients_map)
    sync_nftables(clients_map, { ip })
    print(json.stringify({ success = true, mac = mac, ip = ip, enabled = enable }))
    os.exit(0)
end

if action == "enable_bulk" then
    local raw = io.read("*a")
    local req = json.parse(raw or "")
    if type(req) ~= "table" or type(req.devices) ~= "table" then
        print(json.stringify({ success = false, error = "Expected JSON devices list" }))
        os.exit(1)
    end

    local clients_map = load_json_file(CLIENTS_FILE, {})
    local changed_ips = {}
    local count = 0
    local uci_dirty = false

    for _, item in ipairs(req.devices) do
        local mac = tostring(item.mac or ""):lower()
        local ip = trim(item.ip)
        local name = trim(item.name)
        if mac:match("^[%x:]+$") and ip:match("^%d+%.%d+%.%d+%.%d+$") then
            if bind_static_lease_in_uci(mac, ip, name) then
                uci_dirty = true
                clients_map[mac] = { mac = mac, ip = ip, name = name, enabled = true, updated_at = os.time() }
                table.insert(changed_ips, ip)
                count = count + 1
            end
        end
    end

    if uci_dirty then
        uci:commit("dhcp")
        os.execute("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
    end

    save_json_file(CLIENTS_FILE, clients_map)
    sync_nftables(clients_map, changed_ips)
    print(json.stringify({ success = true, enabled_count = count }))
    os.exit(0)
end

if action == "disable_all" then
    local clients_map = load_json_file(CLIENTS_FILE, {})
    local changed_ips = {}
    for _, entry in pairs(clients_map) do
        if type(entry) == "table" and entry.ip then table.insert(changed_ips, entry.ip) end
    end
    save_json_file(CLIENTS_FILE, {})
    sync_nftables({}, changed_ips)
    print(json.stringify({ success = true }))
    os.exit(0)
end

if action == "sync" then
    local clients_map = load_json_file(CLIENTS_FILE, {})
    sync_nftables(clients_map, nil)
    print(json.stringify({ success = true }))
    os.exit(0)
end

print(json.stringify({ success = false, error = "Unknown action" }))
os.exit(1)
