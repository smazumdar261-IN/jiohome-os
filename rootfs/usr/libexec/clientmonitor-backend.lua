#!/usr/bin/lua
local json = require "luci.jsonc"
local uci = require("uci").cursor()

local action = arg[1]
local target_mac = arg[2]
local requested_period = "current"
if action == "list" then
    requested_period = arg[2] or "current"
elseif not action or action == "" then
    requested_period = "current"
elseif action == "7d" or action == "15d" or action == "1m" or action == "6m" or action == "current" then
    requested_period = action
end
if requested_period == "" then requested_period = "current" end

local BASELINE_FILE = "/etc/clientmonitor_baseline.json"
local BLOCKED_FILE  = "/etc/clientmonitor_blocked.json"
local SETTINGS_FILE = "/etc/clientmonitor_settings.json"
local APPROVED_FILE = "/etc/clientmonitor_approved.json"
local HISTORY_FILE  = "/etc/clientmonitor_history.json"
local NAMES_FILE    = "/etc/clientmonitor_names.json"
local CACHE_FILE    = "/tmp/clientmonitor_cache.json"


-- Dynamically detect ALL local MACs, WAN devices, WAN IPs, WAN subnets, WAN gateway MACs, and router interface IPs
local local_macs = {}
local p_if = io.popen("cat /sys/class/net/*/address 2>/dev/null", "r")
if p_if then
    for lmac in p_if:lines() do
        local clean = lmac:match("^([%x:]+)$")
        if clean then
            local_macs[clean:lower()] = true
        end
    end
    p_if:close()
end

local wan_devs = { wan = true }
local wan_ips = {}
local wan_subnets = {}
local wan_macs = {}
local router_ips = {}

local p_route = io.popen("ip -4 route 2>/dev/null", "r")
if p_route then
    for line in p_route:lines() do
        local gw, dev = line:match("^default via (%d+%.%d+%.%d+%.%d+) dev (%S+)")
        if gw and dev then
            wan_devs[dev] = true
            wan_ips[gw] = true
        end
        local subnet, sdev = line:match("^(%d+%.%d+%.%d+)%.%d+/%d+ dev (%S+)")
        if subnet and sdev and (wan_devs[sdev] or sdev == "wan") then
            wan_subnets[subnet] = true
        end
    end
    p_route:close()
end

local p_addr = io.popen("ip -4 addr 2>/dev/null", "r")
if p_addr then
    for line in p_addr:lines() do
        local ip, dev = line:match("inet (%d+%.%d+%.%d+%.%d+)/%d+.*scope.- (%S+)")
        if ip then
            router_ips[ip] = true
            if dev and wan_devs[dev] then
                wan_ips[ip] = true
                local prefix = ip:match("^(%d+%.%d+%.%d+)%.")
                if prefix then wan_subnets[prefix] = true end
            end
        end
    end
    p_addr:close()
end

local p_arp_wan = io.popen("cat /proc/net/arp 2>/dev/null", "r")
if p_arp_wan then
    for line in p_arp_wan:lines() do
        local a_ip, a_flags, a_mac, a_dev = line:match("(%d+%.%d+%.%d+%.%d+)%s+%w+%s+(%w+)%s+([%x:]+)%s+[%*%s]+%s+(%S+)")
        if a_ip and a_mac and (wan_devs[a_dev] or wan_ips[a_ip]) then
            wan_macs[a_mac:lower()] = true
            wan_ips[a_ip] = true
        end
    end
    p_arp_wan:close()
end

local function is_wan_or_router(ip, mac)
    if mac then
        local cm = mac:lower()
        if local_macs[cm] or wan_macs[cm] then
            return true
        end
    end
    if ip and ip ~= "" and ip ~= "-" then
        if router_ips[ip] or wan_ips[ip] then
            return true
        end
        if ip:find("^fd") or ip:find("^fe80") or ip:find("^127%.") or ip:find("^169%.254%.") then
            return true
        end
        local prefix = ip:match("^(%d+%.%d+%.%d+)%.")
        if prefix and wan_subnets[prefix] then
            return true
        end
    end
    return false
end

local function load_history()
    local f = io.open(CACHE_FILE, "r")
    if not f then
        f = io.open(HISTORY_FILE, "r")
    end
    local hist = { daily = {}, last_raw = {}, last_disk_save = 0 }
    if f then
        local content = f:read("*a")
        f:close()
        if content and content ~= "" then
            local parsed = json.parse(content)
            if parsed and type(parsed.daily) == "table" then
                hist = parsed
                hist.daily = hist.daily or {}
                hist.last_raw = hist.last_raw or {}
                hist.last_disk_save = tonumber(hist.last_disk_save) or 0
            end
        end
    end
    return hist
end

local function save_history(hist, force_disk)
    local now = os.time()
    local str = json.stringify(hist)
    local f_cache = io.open(CACHE_FILE, "w")
    if f_cache then
        f_cache:write(str)
        f_cache:close()
    end

    if force_disk or (now - (hist.last_disk_save or 0) >= 300) then
        hist.last_disk_save = now
        local cutoff_time = now - (185 * 86400)
        local cutoff_date = os.date("%Y-%m-%d", cutoff_time)
        for date_str, _ in pairs(hist.daily) do
            if date_str < cutoff_date then
                hist.daily[date_str] = nil
            end
        end
        local f_disk = io.open(HISTORY_FILE, "w")
        if f_disk then
            f_disk:write(json.stringify(hist))
            f_disk:close()
        end
    end
end

local function update_history_with_raw(hist, raw_counters)
    local today = os.date("%Y-%m-%d")
    hist.daily[today] = hist.daily[today] or {}
    local is_first_run = (next(hist.last_raw) == nil and next(hist.daily[today]) == nil)

    for mac, cur in pairs(raw_counters) do
        local prev = hist.last_raw[mac]
        local delta_rx = 0
        local delta_tx = 0

        if is_first_run then
            delta_rx = cur.rx
            delta_tx = cur.tx
        elseif prev then
            if cur.rx >= prev.rx and cur.tx >= prev.tx then
                delta_rx = cur.rx - prev.rx
                delta_tx = cur.tx - prev.tx
            else
                delta_rx = cur.rx
                delta_tx = cur.tx
            end
        else
            delta_rx = cur.rx
            delta_tx = cur.tx
        end

        if delta_rx > 0 or delta_tx > 0 then
            hist.daily[today][mac] = hist.daily[today][mac] or { rx = 0, tx = 0 }
            hist.daily[today][mac].rx = (hist.daily[today][mac].rx or 0) + delta_rx
            hist.daily[today][mac].tx = (hist.daily[today][mac].tx or 0) + delta_tx
        end
    end

    hist.last_raw = raw_counters
    save_history(hist, false)
end

local function parse_date_to_time(date_str)
    if not date_str then return nil end
    local y, m, d = date_str:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
    if y and m and d then
        return os.time({ year = tonumber(y), month = tonumber(m), day = tonumber(d), hour = 0, min = 0, sec = 0 })
    end
    return nil
end

local function get_period_totals(hist, period, raw_counters, baseline, day0_date)
    local period_stats = {}
    local period_label = "Current Session"
    local period_completed = true
    local elapsed_days = 1
    local now = os.time()

    day0_date = day0_date or os.date("%Y-%m-01")
    local day0_time = parse_date_to_time(day0_date) or (now - 86400 * 30)
    elapsed_days = math.max(1, math.floor((now - day0_time) / 86400) + 1)

    if period == "7d" or period == "15d" or period == "1m" or period == "6m" then
        local target_days = 7
        if period == "7d" then
            target_days = 7
            if elapsed_days < 7 then
                period_label = string.format("Last 7 Days (Day %d of 7)", elapsed_days)
                period_completed = false
            else
                period_label = "Last 7 Days (Completed ✔️)"
                period_completed = true
            end
        elseif period == "15d" then
            target_days = 15
            if elapsed_days < 15 then
                period_label = string.format("Last 15 Days (Day %d of 15)", elapsed_days)
                period_completed = false
            else
                period_label = "Last 15 Days (Completed ✔️)"
                period_completed = true
            end
        elseif period == "1m" then
            target_days = 30
            if elapsed_days < 30 then
                period_label = string.format("Last 1 Month (Day %d of 30)", elapsed_days)
                period_completed = false
            else
                period_label = "Last 1 Month (Completed ✔️)"
                period_completed = true
            end
        elseif period == "6m" then
            target_days = 180
            if elapsed_days < 180 then
                local cur_m = math.min(6, math.ceil(elapsed_days / 30))
                period_label = string.format("Last 6 Months (Month %d of 6 · Day %d/180)", cur_m, elapsed_days)
                period_completed = false
            else
                period_label = "Last 6 Months (Completed ✔️)"
                period_completed = true
            end
        end

        local num_days = math.min(elapsed_days, target_days)
        for i = 0, num_days - 1 do
            local day_str = os.date("%Y-%m-%d", now - (i * 86400))
            if day_str >= day0_date then
                local day_data = hist.daily[day_str]
                if day_data then
                    for mac, d in pairs(day_data) do
                        if not period_stats[mac] then
                            period_stats[mac] = { rx = 0, tx = 0 }
                        end
                        period_stats[mac].rx = period_stats[mac].rx + (d.rx or 0)
                        period_stats[mac].tx = period_stats[mac].tx + (d.tx or 0)
                    end
                end
            end
        end
    else
        period = "current"
        period_label = "Current Session"
        for mac, cur in pairs(raw_counters) do
            local base_rx = (baseline[mac] and baseline[mac].rx) or 0
            local base_tx = (baseline[mac] and baseline[mac].tx) or 0
            period_stats[mac] = {
                rx = math.max(0, cur.rx - base_rx),
                tx = math.max(0, cur.tx - base_tx)
            }
        end
    end

    return period_stats, period, period_label, period_completed, elapsed_days, day0_date
end

local function load_settings()
    local s = { auto_quarantine = false, day0_date = os.date("%Y-%m-01") }
    local f = io.open(SETTINGS_FILE, "r")
    if f then
        local content = f:read("*a")
        f:close()
        if content and content ~= "" then
            local parsed = json.parse(content)
            if parsed then
                if parsed.auto_quarantine ~= nil then
                    s.auto_quarantine = (parsed.auto_quarantine == true or parsed.auto_quarantine == "true" or parsed.auto_quarantine == "1" or parsed.auto_quarantine == 1)
                end
                if parsed.day0_date and type(parsed.day0_date) == "string" and parsed.day0_date:match("^%d%d%d%d%-%d%d%-%d%d$") then
                    s.day0_date = parsed.day0_date
                end
            end
        end
    end
    if not s.day0_date or s.day0_date == "" then
        s.day0_date = os.date("%Y-%m-01")
    end
    return s
end

local function save_settings(s)
    local f = io.open(SETTINGS_FILE, "w")
    if f then
        f:write(json.stringify(s))
        f:close()
    end
end

local function load_approved_map()
    local map = {}
    local f = io.open(APPROVED_FILE, "r")
    if f then
        local content = f:read("*a")
        f:close()
        if content and content ~= "" then
            map = json.parse(content) or {}
        end
    end
    return map
end

local function save_approved_map(map)
    local f = io.open(APPROVED_FILE, "w")
    if f then
        f:write(json.stringify(map))
        f:close()
    end
end

-- Helpers: Load and save custom display names (without touching UCI static DHCP leases)
local function load_names_map()
    local map = {}
    local f = io.open(NAMES_FILE, "r")
    if f then
        local content = f:read("*a")
        f:close()
        if content and content ~= "" then
            local parsed = json.parse(content)
            if type(parsed) == "table" then
                for k, v in pairs(parsed) do
                    if type(v) == "string" and v ~= "" then
                        map[tostring(k):lower()] = v
                    end
                end
            end
        end
    end
    return map
end

local function save_names_map(map)
    local f = io.open(NAMES_FILE, "w")
    if f then
        f:write(json.stringify(map))
        f:close()
    end
end

-- Helpers: Load and save blocked map
local function load_blocked_map()
    local map = {}
    local f = io.open(BLOCKED_FILE, "r")
    if f then
        local content = f:read("*a")
        f:close()
        if content and content ~= "" then
            map = json.parse(content) or {}
        end
    end
    -- Also sync with existing UCI firewall DROP rules
    uci:foreach("firewall", "rule", function(s)
        if s.target == "DROP" and s.src_mac then
            for smac in s.src_mac:gmatch("[%x:]+") do
                smac = smac:lower()
                if not map[smac] then
                    map[smac] = {
                        mac = smac,
                        name = s.name and s.name:gsub("^Block_", ""):gsub("^BlockInput_", "") or "",
                        ip = "",
                        blocked_at = os.time()
                    }
                end
            end
        end
    end)
    return map
end

local function save_blocked_map(map)
    local f = io.open(BLOCKED_FILE, "w")
    if f then
        f:write(json.stringify(map))
        f:close()
    end
end

-- Synchronize persistent /etc/nftables.d/20-clientmonitor-block.nft with current blocked map
-- Discover all IPs (IPv4 and IPv6) associated with a MAC
local function get_all_ips_for_mac(mac)
    local ips = {}
    mac = mac:lower()

    local f = io.open("/tmp/dhcp.leases", "r")
    if f then
        for line in f:lines() do
            local _, l_mac, l_ip = line:match("^(%d+)%s+([%x:]+)%s+([%d%.]+)")
            if l_mac and l_mac:lower() == mac and l_ip then
                ips[l_ip] = true
            end
        end
        f:close()
    end

    f = io.open("/proc/net/arp", "r")
    if f then
        for line in f:lines() do
            local l_ip, _, _, l_mac = line:match("^([%d%.]+)%s+([%w]+)%s+([%w]+)%s+([%x:]+)")
            if l_mac and l_mac:lower() == mac and l_ip then
                ips[l_ip] = true
            end
        end
        f:close()
    end

    local p = io.popen("ip neigh show dev br-lan 2>/dev/null")
    if p then
        for line in p:lines() do
            local l_ip, l_mac = line:match("^([%w%.:]+)%s+dev%s+br%-lan%s+lladdr%s+([%x:]+)")
            if l_mac and l_mac:lower() == mac and l_ip then
                ips[l_ip] = true
            end
        end
        p:close()
    end

    return ips
end

-- Deauth and ban/unban on all hostapd APs (TP-Link instant drop / connect behavior)
local function hostapd_manage_sta(mac, is_block)
    mac = mac:lower()
    local p = io.popen("ubus list 'hostapd.*' 2>/dev/null")
    if p then
        for ap in p:lines() do
            ap = ap:match("^%s*(.-)%s*$")
            if ap and ap ~= "" then
                if is_block then
                    os.execute(string.format("ubus call %s del_client '{\"addr\":\"%s\", \"reason\":1, \"deauth\":true, \"ban_time\":86400000}' >/dev/null 2>&1", ap, mac))
                else
                    os.execute(string.format("ubus call %s del_client '{\"addr\":\"%s\", \"ban_time\":0}' >/dev/null 2>&1", ap, mac))
                    os.execute(string.format("ubus call %s del_client '{\"addr\":\"%s\", \"reason\":1, \"deauth\":true}' >/dev/null 2>&1", ap, mac))
                end
            end
        end
        p:close()
    end
end

-- Synchronize persistent /etc/nftables.d/20-clientmonitor-block.nft with current blocked map
local function sync_nftables_file(blocked_map)
    local elements = {}
    local ip_elements = {}
    local ip6_elements = {}

    for mac, data in pairs(blocked_map) do
        table.insert(elements, "        " .. mac:lower())
        local ips = get_all_ips_for_mac(mac)
        if data.ip and data.ip ~= "" and data.ip ~= "-" then
            ips[data.ip] = true
        end
        for tip, _ in pairs(ips) do
            if tip:find(":") then
                table.insert(ip6_elements, "        " .. tip)
            else
                table.insert(ip_elements, "        " .. tip)
            end
        end
    end

    local f = io.open("/etc/nftables.d/20-clientmonitor-block.nft", "w")
    if f then
        f:write("set clientmonitor_blocked {\n")
        f:write("    type ether_addr\n")
        f:write("    flags interval\n")
        if #elements > 0 then
            f:write("    elements = {\n")
            f:write(table.concat(elements, ",\n") .. "\n")
            f:write("    }\n")
        end
        f:write("}\n\n")

        f:write("set clientmonitor_blocked_ips {\n")
        f:write("    type ipv4_addr\n")
        f:write("    flags interval\n")
        if #ip_elements > 0 then
            f:write("    elements = {\n")
            f:write(table.concat(ip_elements, ",\n") .. "\n")
            f:write("    }\n")
        end
        f:write("}\n\n")

        f:write("set clientmonitor_blocked_ip6s {\n")
        f:write("    type ipv6_addr\n")
        f:write("    flags interval\n")
        if #ip6_elements > 0 then
            f:write("    elements = {\n")
            f:write(table.concat(ip6_elements, ",\n") .. "\n")
            f:write("    }\n")
        end
        f:write("}\n\n")

        f:write("chain clientmonitor_block_input {\n")
        f:write("    type filter hook input priority -10; policy accept;\n")
        f:write("    meta l4proto tcp ether saddr @clientmonitor_blocked reject with tcp reset\n")
        f:write("    meta l4proto tcp ip saddr @clientmonitor_blocked_ips reject with tcp reset\n")
        f:write("    meta l4proto tcp ip6 saddr @clientmonitor_blocked_ip6s reject with tcp reset\n")
        f:write("    ether saddr @clientmonitor_blocked reject with icmpx type admin-prohibited\n")
        f:write("    ip saddr @clientmonitor_blocked_ips reject with icmpx type admin-prohibited\n")
        f:write("    ip6 saddr @clientmonitor_blocked_ip6s reject with icmpx type admin-prohibited\n")
        f:write("}\n\n")

        f:write("chain clientmonitor_block_forward {\n")
        f:write("    type filter hook forward priority -10; policy accept;\n")
        f:write("    meta l4proto tcp ether saddr @clientmonitor_blocked reject with tcp reset\n")
        f:write("    meta l4proto tcp ether daddr @clientmonitor_blocked reject with tcp reset\n")
        f:write("    meta l4proto tcp ip saddr @clientmonitor_blocked_ips reject with tcp reset\n")
        f:write("    meta l4proto tcp ip daddr @clientmonitor_blocked_ips reject with tcp reset\n")
        f:write("    meta l4proto tcp ip6 saddr @clientmonitor_blocked_ip6s reject with tcp reset\n")
        f:write("    meta l4proto tcp ip6 daddr @clientmonitor_blocked_ip6s reject with tcp reset\n")
        f:write("    ether saddr @clientmonitor_blocked reject with icmpx type admin-prohibited\n")
        f:write("    ether daddr @clientmonitor_blocked reject with icmpx type admin-prohibited\n")
        f:write("    ip saddr @clientmonitor_blocked_ips reject with icmpx type admin-prohibited\n")
        f:write("    ip daddr @clientmonitor_blocked_ips reject with icmpx type admin-prohibited\n")
        f:write("    ip6 saddr @clientmonitor_blocked_ip6s reject with icmpx type admin-prohibited\n")
        f:write("    ip6 daddr @clientmonitor_blocked_ip6s reject with icmpx type admin-prohibited\n")
        f:write("}\n")
        f:close()
    end
end

-- Fast instant kernel reject via nftables and instant Wi-Fi kick/ban (Priority -10, instantaneous)
local function nft_block_mac(mac, block, ip)
    mac = mac:lower()
    local ips = get_all_ips_for_mac(mac)
    if ip and ip ~= "" and ip ~= "-" then
        ips[ip] = true
    end

    if block then
        os.execute(string.format("nft add element inet fw4 clientmonitor_blocked '{ %s }' 2>/dev/null", mac))
        for tip, _ in pairs(ips) do
            if tip:find(":") then
                os.execute(string.format("nft add element inet fw4 clientmonitor_blocked_ip6s '{ %s }' 2>/dev/null", tip))
            else
                os.execute(string.format("nft add element inet fw4 clientmonitor_blocked_ips '{ %s }' 2>/dev/null", tip))
            end
        end
    else
        os.execute(string.format("nft delete element inet fw4 clientmonitor_blocked '{ %s }' 2>/dev/null", mac))
        for tip, _ in pairs(ips) do
            if tip:find(":") then
                os.execute(string.format("nft delete element inet fw4 clientmonitor_blocked_ip6s '{ %s }' 2>/dev/null", tip))
            else
                os.execute(string.format("nft delete element inet fw4 clientmonitor_blocked_ips '{ %s }' 2>/dev/null", tip))
            end
        end
    end

    -- Destroy conntrack flows and ARP cache entries so sockets drop/restore instantly
    for tip, _ in pairs(ips) do
        os.execute(string.format("conntrack -D -s %s >/dev/null 2>&1; conntrack -D -d %s >/dev/null 2>&1", tip, tip))
        os.execute(string.format("ip neigh del %s dev br-lan >/dev/null 2>&1", tip))
    end

    -- Trigger hostapd kick & ban / unban
    hostapd_manage_sta(mac, block)
end

-- Action: Set Setting (e.g. auto_quarantine)
if action == "set_setting" then
    local key = arg[2]
    local val = arg[3]
    local settings = load_settings()
    if key == "day0_date" then
        if val and val:match("^%d%d%d%d%-%d%d%-%d%d$") then
            settings.day0_date = val
            save_settings(settings)
            print(json.stringify({ success = true, day0_date = settings.day0_date }))
            os.exit(0)
        else
            print(json.stringify({ error = "Invalid date format, expected YYYY-MM-DD" }))
            os.exit(1)
        end
    elseif key == "auto_quarantine" then
        local enable = (val == "true" or val == "1" or val == true)
        settings.auto_quarantine = enable
        save_settings(settings)

        if enable then
            -- Seed approved map with all currently known active devices and LAN hosts
            local approved_map = load_approved_map()
            local p_leases = io.open("/tmp/dhcp.leases", "r")
            if p_leases then
                for line in p_leases:lines() do
                    local exp, mac, ip, name = line:match("(%d+)%s+([%x:]+)%s+([%d%.]+)%s+([%S]+)")
                    if mac then
                        mac = mac:lower()
                        if not approved_map[mac] then
                            approved_map[mac] = { mac = mac, name = (name ~= "*" and name) or "Approved Device", ip = ip, approved_at = os.time() }
                        end
                    end
                end
                p_leases:close()
            end
            local p_arp = io.open("/proc/net/arp", "r")
            if p_arp then
                for line in p_arp:lines() do
                    local ip, hw, flags, mac = line:match("^(%d+%.%d+%.%d+%.%d+)%s+0x%x+%s+0x(%x+)%s+([%x:]+)")
                    if mac and mac ~= "00:00:00:00:00:00" and flags ~= "0" then
                        mac = mac:lower()
                        if not approved_map[mac] then
                            approved_map[mac] = { mac = mac, name = "Approved Device", ip = ip, approved_at = os.time() }
                        end
                    end
                end
                p_arp:close()
            end
            save_approved_map(approved_map)
        end
        print(json.stringify({ success = true, auto_quarantine = settings.auto_quarantine }))
        os.exit(0)
    end
    print(json.stringify({ error = "Unknown setting key" }))
    os.exit(1)
end

-- Action: Apply / Sync all block & quarantine rules
if action == "apply" then
    local blocked_map = load_blocked_map()
    sync_nftables_file(blocked_map)
    os.execute("/etc/init.d/firewall reload >/dev/null 2>&1")
    for mac, _ in pairs(blocked_map) do
        hostapd_manage_sta(mac, true)
    end
    print(json.stringify({ success = true, applied = true }))
    os.exit(0)
end

-- Action: Approve Device
if action == "approve" and target_mac and target_mac:match("^[%x:]+$") then
    target_mac = target_mac:lower()
    local name = arg[3] or "Approved Device"
    local ip = arg[4] or ""

    local approved_map = load_approved_map()
    approved_map[target_mac] = {
        mac = target_mac,
        name = name,
        ip = ip,
        approved_at = os.time()
    }
    save_approved_map(approved_map)

    local blocked_map = load_blocked_map()
    if blocked_map[target_mac] then
        blocked_map[target_mac] = nil
        save_blocked_map(blocked_map)
        sync_nftables_file(blocked_map)
        nft_block_mac(target_mac, false, ip)
    end

    print(json.stringify({ success = true, mac = target_mac, approved = true, action = "approved" }))
    os.exit(0)
end

-- Action: Check single MAC for DHCP hotplug auto-quarantine
if action == "check_mac" and target_mac and target_mac:match("^[%x:]+$") then
    target_mac = target_mac:lower()
    local name = arg[3] or "New Device"
    local ip = arg[4] or ""
    local settings = load_settings()
    if settings.auto_quarantine then
        local approved_map = load_approved_map()
        local blocked_map = load_blocked_map()
        if not approved_map[target_mac] and not blocked_map[target_mac] then
            blocked_map[target_mac] = {
                mac = target_mac,
                name = name,
                ip = ip,
                quarantined = true,
                blocked_at = os.time()
            }
            save_blocked_map(blocked_map)
            sync_nftables_file(blocked_map)
            nft_block_mac(target_mac, true, ip)
            if ip and ip ~= "" and ip ~= "-" then
                os.execute(string.format("conntrack -D -s %s >/dev/null 2>&1; conntrack -D -d %s >/dev/null 2>&1", ip, ip))
                os.execute(string.format("ip neigh del %s dev br-lan >/dev/null 2>&1", ip))
            end
            print(json.stringify({ quarantined = true, mac = target_mac }))
            os.exit(0)
        end
    end
    print(json.stringify({ quarantined = false, mac = target_mac }))
    os.exit(0)
end

-- Action: Reset Data Consumption
if action == "reset" then
    local target_mac = arg[2]

    if target_mac and target_mac ~= "" and target_mac ~= "all" and target_mac:match("^[%x:]+$") then
        target_mac = target_mac:lower()

        local baseline = {}
        local f_base_read = io.open(BASELINE_FILE, "r")
        if f_base_read then
            local content = f_base_read:read("*a")
            f_base_read:close()
            if content and content ~= "" then
                baseline = json.parse(content) or {}
            end
        end

        local cur_rx = 0
        local cur_tx = 0
        local p_nlbw = io.popen("nlbw -c json -g mac 2>/dev/null", "r")
        if p_nlbw then
            local content = p_nlbw:read("*a")
            p_nlbw:close()
            local parsed = json.parse(content)
            if parsed and parsed.data then
                for _, row in ipairs(parsed.data) do
                    local mac = row[1]
                    if mac and mac:lower() == target_mac then
                        cur_rx = tonumber(row[3]) or 0
                        cur_tx = tonumber(row[5]) or 0
                        break
                    end
                end
            end
        end

        baseline[target_mac] = { rx = cur_rx, tx = cur_tx }

        local f_base = io.open(BASELINE_FILE, "w")
        if f_base then
            f_base:write(json.stringify(baseline))
            f_base:close()
        end

        print(json.stringify({ success = true, action = "reset_device", mac = target_mac }))
        os.exit(0)
    else
        local new_baseline = {}
        local p_nlbw = io.popen("nlbw -c json -g mac 2>/dev/null", "r")
        if p_nlbw then
            local content = p_nlbw:read("*a")
            p_nlbw:close()
            local parsed = json.parse(content)
            if parsed and parsed.data then
                for _, row in ipairs(parsed.data) do
                    local mac = row[1]
                    if mac and mac ~= "00:00:00:00:00:00" then
                        mac = mac:lower()
                        new_baseline[mac] = {
                            rx = tonumber(row[3]) or 0,
                            tx = tonumber(row[5]) or 0
                        }
                    end
                end
            end
        end

        local f_base = io.open(BASELINE_FILE, "w")
        if f_base then
            f_base:write(json.stringify(new_baseline))
            f_base:close()
        end

        print(json.stringify({ success = true, action = "reset_all" }))
        os.exit(0)
    end
end

-- Action: Toggle / Set Block or Unblock Rule
if action == "toggle" and target_mac and target_mac:match("^[%x:]+$") then
    target_mac = target_mac:lower()
    local name = arg[3] or ""
    local ip = arg[4] or ""
    local explicit_state = arg[5] -- "block" | "unblock" | nil

    local blocked_map = load_blocked_map()
    local is_currently_blocked = (blocked_map[target_mac] ~= nil)

    local new_blocked_state
    if explicit_state == "block" then
        new_blocked_state = true
    elseif explicit_state == "unblock" then
        new_blocked_state = false
    else
        new_blocked_state = not is_currently_blocked
    end

    -- Also check UCI firewall rules for existing DROP
    if not is_currently_blocked then
        uci:foreach("firewall", "rule", function(s)
            if s.src_mac and s.target == "DROP" then
                for m in s.src_mac:gmatch("[%x:]+") do
                    if m:lower() == target_mac then
                        is_currently_blocked = true
                        break
                    end
                end
            end
        end)
    end

    -- state set above

    if new_blocked_state then
        -- Find friendly hostname if not passed
        if name == "" or not name then
            local names_map = load_names_map()
            name = names_map[target_mac] or ""
        end
        if name == "" or not name then
            uci:foreach("dhcp", "host", function(s)
                if s.mac and s.mac:lower() == target_mac and s.name then
                    name = s.name
                end
            end)
        end
        if (name == "" or not name) and ip and ip ~= "" then
            name = "Device (" .. ip .. ")"
        end

        blocked_map[target_mac] = {
            mac = target_mac,
            name = name,
            ip = ip,
            blocked_at = os.time()
        }
        save_blocked_map(blocked_map)
        sync_nftables_file(blocked_map)

        -- 1. Instantaneous kernel drop (0.005 seconds)
        nft_block_mac(target_mac, true, ip)

        -- 2. Flush conntrack flows and ARP cache
        if ip and ip ~= "" and ip ~= "-" then
            os.execute(string.format("conntrack -D -s %s >/dev/null 2>&1; conntrack -D -d %s >/dev/null 2>&1", ip, ip))
            os.execute(string.format("ip neigh del %s dev br-lan >/dev/null 2>&1", ip))
        end

        print(json.stringify({ success = true, mac = target_mac, blocked = true, action = "blocked", name = name }))
    else
        blocked_map[target_mac] = nil
        save_blocked_map(blocked_map)
        sync_nftables_file(blocked_map)

        -- 1. Instantaneous kernel unblock (0.005 seconds)
        nft_block_mac(target_mac, false, ip)

        -- Ensure unblocked device is marked as approved so auto-quarantine does not re-quarantine it
        local approved_map = load_approved_map()
        if not approved_map[target_mac] then
            approved_map[target_mac] = {
                mac = target_mac,
                name = name or "Approved Device",
                ip = ip or "",
                approved_at = os.time()
            }
            save_approved_map(approved_map)
        end

        print(json.stringify({ success = true, mac = target_mac, blocked = false, action = "unblocked" }))
    end    os.exit(0)
end

-- Action: Rename / Set Custom Name (label only; never creates a static DHCP reservation)
if action == "rename" and target_mac and target_mac:match("^[%x:]+$") then
    local new_name = arg[3]
    if new_name and new_name ~= "" then
        target_mac = target_mac:lower()
        local names_map = load_names_map()
        names_map[target_mac] = new_name
        save_names_map(names_map)

        -- Never write invalid DNS characters (e.g. spaces) into UCI dhcp.@host; keep display label in NAMES_FILE
        local dns_safe = new_name:gsub("[^%w%-]+", "-"):gsub("^%-+", ""):gsub("%-+$", "")
        if dns_safe == "" then dns_safe = "dev-" .. target_mac:gsub(":", ""):sub(7, 12) end
        local updated_uci = false
        uci:foreach("dhcp", "host", function(s)
            if s.mac and s.mac:lower() == target_mac then
                uci:set("dhcp", s[".name"], "name", dns_safe)
                updated_uci = true
            elseif s.name and tostring(s.name) ~= "" and tostring(s.name):match("[^%w%-]") then
                local m = tostring(s.mac or ""):lower():gsub(":", ""):sub(7, 12)
                local safe = tostring(s.name):gsub("[^%w%-]+", "-"):gsub("^%-+", ""):gsub("%-+$", "")
                if safe == "" then safe = "dev-" .. (m ~= "" and m or "host") end
                uci:set("dhcp", s[".name"], "name", safe)
                updated_uci = true
            end
        end)
        if updated_uci then
            uci:commit("dhcp")
            os.execute("/etc/init.d/dnsmasq restart >/dev/null 2>&1")
        end

        -- Update name in approved / blocked maps if present
        local approved_map = load_approved_map()
        if approved_map[target_mac] then
            approved_map[target_mac].name = new_name
            save_approved_map(approved_map)
        end
        local blocked_map = load_blocked_map()
        if blocked_map[target_mac] then
            blocked_map[target_mac].name = new_name
            save_blocked_map(blocked_map)
        end

        print(json.stringify({ success = true, mac = target_mac, name = new_name }))
        os.exit(0)
    end
end

-- (local_macs & WAN info loaded globally at start)

-- Load baseline offsets
local baseline = {}
local f_base_read = io.open(BASELINE_FILE, "r")
if f_base_read then
    local content = f_base_read:read("*a")
    f_base_read:close()
    if content and content ~= "" then
        baseline = json.parse(content) or {}
    end
end

-- Active Wi-Fi stations and high-precision inactivity monitoring
local wifi_online = {}
local wifi_sta = {}
local p_iw = io.popen("for dev in $(iw dev 2>/dev/null | awk '/Interface/{i=$2} /type AP/{print i}'); do iw dev \"$dev\" station dump 2>/dev/null; done", "r")
if p_iw then
    local cur_mac = nil
    for line in p_iw:lines() do
        local m = line:match("^Station%s+([%x:]+)")
        if m then
            cur_mac = m:lower()
            wifi_sta[cur_mac] = { inactive_ms = 999999 }
            wifi_online[cur_mac] = true
        elseif cur_mac then
            local inact = line:match("inactive time:%s+(%d+)%s+ms")
            if inact then
                wifi_sta[cur_mac].inactive_ms = tonumber(inact) or 0
                cur_mac = nil
            end
        end
    end
    p_iw:close()
end

-- Fallback to hostapd get_clients to ensure any station seen by hostapd is captured
local p_wifi = io.popen("for ap in $(ubus list 'hostapd.*'); do ubus call $ap get_clients 2>/dev/null; done", "r")
if p_wifi then
    local wifi_str = p_wifi:read("*a")
    p_wifi:close()
    if wifi_str and wifi_str ~= "" then
        for block in wifi_str:gmatch("%b{}") do
            local res = json.parse(block)
            if res and res.clients then
                for wmac, _ in pairs(res.clients) do
                    local lwmac = wmac:lower()
                    wifi_online[lwmac] = true
                    if not wifi_sta[lwmac] then
                        wifi_sta[lwmac] = { inactive_ms = 0 }
                    end
                end
            end
        end
    end
end

-- Bridge FDB for wired LAN and active bridge MACs (ports 1-4 = lan1-lan4; ports 5-7 = Wi-Fi)
local br_sta = {}
local p_br = io.popen("brctl showmacs br-lan 2>/dev/null", "r")
if p_br then
    for line in p_br:lines() do
        local port, bmac, is_loc, age = line:match("^%s*(%d+)%s+([%x:]+)%s+(%a+)%s+([%d%.]+)")
        if bmac and is_loc == "no" then
            local p_num = tonumber(port) or 0
            br_sta[bmac:lower()] = {
                port = p_num,
                is_wired = (p_num >= 1 and p_num <= 4),
                age = tonumber(age) or 999
            }
        end
    end
    p_br:close()
end

-- Kernel IP neighbor table status
local neigh_online = {}
local neigh_failed = {}
local p_neigh = io.popen("ip -4 neigh show dev br-lan 2>/dev/null", "r")
if p_neigh then
    for line in p_neigh:lines() do
        local nip = line:match("^(%d+%.%d+%.%d+%.%d+)")
        local state = line:match("(%u+)%s*$")
        if nip and state then
            if state == "REACHABLE" or state == "DELAY" or state == "PROBE" then
                neigh_online[nip] = true
            elseif state == "FAILED" or state == "INCOMPLETE" then
                neigh_failed[nip] = true
            elseif state == "STALE" and nip:find("^192%.168%.1%.") then
                os.execute(string.format("ip neigh change %s dev br-lan nud probe >/dev/null 2>&1 &", nip))
            end
        end
    end
    p_neigh:close()
end

-- Active conntrack connection counts per IP
local ct_counts = {}
local p_ct = io.popen("conntrack -L 2>/dev/null", "r")
if p_ct then
    for line in p_ct:lines() do
        local src_ip = line:match("src=(%d+%.%d+%.%d+%.%d+)")
        if src_ip and not is_wan_or_router(src_ip, nil) then
            ct_counts[src_ip] = (ct_counts[src_ip] or 0) + 1
        end
    end
    p_ct:close()
end

-- ARP table lookup (filter out WAN interface and upstream ISP gateway)
local arp_table = {}
local arp_online = {}
local f_arp = io.open("/proc/net/arp", "r")
if f_arp then
    for line in f_arp:lines() do
        if not line:find("IP address") then
            local a_ip, a_flags, a_mac, a_dev = line:match("(%d+%.%d+%.%d+%.%d+)%s+%w+%s+(%w+)%s+([%x:]+)%s+[%*%s]+%s+(%S+)")
            if a_ip and a_mac and a_mac ~= "00:00:00:00:00:00" and not wan_devs[a_dev] and not is_wan_or_router(a_ip, a_mac) and not a_ip:find("^169%.254%.") then
                local clean_mac = a_mac:lower()
                arp_table[clean_mac] = a_ip
                if a_flags and a_flags ~= "0x0" then
                    arp_online[clean_mac] = a_ip
                end
            end
        end
    end
    f_arp:close()
end

local clients = {}

-- 1a. Parse active DHCP leases
local f_dhcp = io.open("/tmp/dhcp.leases", "r")
if f_dhcp then
    for line in f_dhcp:lines() do
        local expires, mac, ip, name = line:match("(%d+)%s+([%x:]+)%s+([%d%.]+)%s+(%S+)")
        if mac and ip and not is_wan_or_router(ip, mac) then
            mac = mac:lower()
            if not name or name == "*" or name == "" then
                name = "Unknown Client"
            end
            clients[mac] = {
                mac = mac,
                ip = ip,
                hostname = name,
                lease_expires = tonumber(expires) or 0,
                rx_bytes = 0,
                tx_bytes = 0,
                conns = 0,
                online = false,
                blocked = false
            }
        end
    end
    f_dhcp:close()
end

-- 1b. Static Devices in ARP table
for mac, ip in pairs(arp_table) do
    if not clients[mac] and not is_wan_or_router(ip, mac) then
        clients[mac] = {
            mac = mac,
            ip = ip,
            hostname = "Static Device (" .. ip .. ")",
            lease_expires = 0,
            rx_bytes = 0,
            tx_bytes = 0,
            conns = 0,
            online = false,
            blocked = false
        }
    end
end

-- 1c. Override with UCI Static Hostnames (/etc/config/dhcp) & Client Monitor custom names (/etc/clientmonitor_names.json)
uci:foreach("dhcp", "host", function(s)
    if s.mac and s.name and s.name ~= "" then
        for m in s.mac:gmatch("[%x:]+") do
            local clean_m = m:lower()
            if not is_wan_or_router(s.ip, clean_m) then
                if clients[clean_m] then
                    clients[clean_m].hostname = s.name
                else
                    clients[clean_m] = {
                        mac = clean_m,
                        ip = s.ip or "",
                        hostname = s.name,
                        lease_expires = 0,
                        rx_bytes = 0,
                        tx_bytes = 0,
                        conns = 0,
                        online = false,
                        blocked = false
                    }
                end
            end
        end
    end
end)

local names_map = load_names_map()
for clean_m, cname in pairs(names_map) do
    if not is_wan_or_router(nil, clean_m) and clients[clean_m] then
        clients[clean_m].hostname = cname
    end
end

-- 2. Parse Cumulative Traffic Counters from nlbwmon (nlbw -c json -g mac,ip)
local raw_counters = {}
local p_nlbw = io.popen("nlbw -c json -g mac,ip 2>/dev/null", "r")
if p_nlbw then
    local content = p_nlbw:read("*a")
    p_nlbw:close()
    local parsed = json.parse(content)
    if parsed and parsed.data then
        for _, row in ipairs(parsed.data) do
            local mac = row[1]
            local ip = row[2]
            local conns = tonumber(row[3]) or 0
            local rx = tonumber(row[4]) or 0
            local tx = tonumber(row[6]) or 0
            if mac and mac ~= "00:00:00:00:00:00" and not is_wan_or_router(ip, mac) then
                mac = mac:lower()
                if not raw_counters[mac] then
                    raw_counters[mac] = { rx = 0, tx = 0, conns = 0 }
                end
                raw_counters[mac].rx = raw_counters[mac].rx + rx
                raw_counters[mac].tx = raw_counters[mac].tx + tx
                raw_counters[mac].conns = raw_counters[mac].conns + conns

                if not clients[mac] and ip and ip ~= "" and not is_wan_or_router(ip, mac) then
                    clients[mac] = {
                        mac = mac,
                        ip = ip,
                        hostname = "Client (" .. ip .. ")",
                        lease_expires = 0,
                        rx_bytes = 0,
                        tx_bytes = 0,
                        conns = 0,
                        online = false,
                        blocked = false
                    }
                end
                if clients[mac] and (not clients[mac].ip or clients[mac].ip == "") and ip and ip ~= "" and not ip:find("^fd") and not ip:find("^fe80") then
                    clients[mac].ip = ip
                end
            end
        end
    end
end

-- Update rolling historical snapshots and calculate active period consumption
local settings = load_settings()
local hist = load_history()

-- Monotonicity safeguard: ensure raw_counters never drop below previously known raw counters in hist.last_raw
if hist and hist.last_raw then
    for mac, prev in pairs(hist.last_raw) do
        if not raw_counters[mac] then
            raw_counters[mac] = { rx = prev.rx or 0, tx = prev.tx or 0, conns = 0 }
        else
            if (raw_counters[mac].rx or 0) < (prev.rx or 0) then
                raw_counters[mac].rx = prev.rx
            end
            if (raw_counters[mac].tx or 0) < (prev.tx or 0) then
                raw_counters[mac].tx = prev.tx
            end
        end
    end
end

update_history_with_raw(hist, raw_counters)
local period_stats, active_period, period_label, period_completed, elapsed_days, day0_date = get_period_totals(hist, requested_period, raw_counters, baseline, settings.day0_date)

for mac, c in pairs(clients) do
    local stats = period_stats[mac] or { rx = 0, tx = 0 }
    c.rx_bytes = stats.rx
    c.tx_bytes = stats.tx
    c.raw_rx = (raw_counters[mac] and raw_counters[mac].rx) or 0
    c.raw_tx = (raw_counters[mac] and raw_counters[mac].tx) or 0
end

-- 3. Load Blocked Devices from /etc/clientmonitor_blocked.json and UCI Firewall
local blocked_map = load_blocked_map()
local approved_map = load_approved_map()
local settings = load_settings()

for b_mac, b_info in pairs(blocked_map) do
    b_mac = b_mac:lower()
    if not clients[b_mac] then
        clients[b_mac] = {
            mac = b_mac,
            ip = b_info.ip or "",
            hostname = (b_info.name and b_info.name ~= "") and b_info.name or ((b_info.quarantined and "Quarantined Device (" .. b_mac .. ")") or ("Blocked Client (" .. b_mac .. ")")),
            lease_expires = 0,
            rx_bytes = 0,
            tx_bytes = 0,
            conns = 0,
            online = false,
            blocked = true,
            quarantined = (b_info.quarantined == true),
            blocked_at = b_info.blocked_at or os.time()
        }
    else
        clients[b_mac].blocked = true
        clients[b_mac].quarantined = (b_info.quarantined == true)
        if b_info.name and b_info.name ~= "" and (clients[b_mac].hostname == "Unknown Client" or clients[b_mac].hostname:find("^Static") or clients[b_mac].hostname:find("^Client")) then
            clients[b_mac].hostname = b_info.name
        end
    end
end

-- If Auto-Quarantine is enabled, quarantine any active client that is neither approved nor blocked
if settings.auto_quarantine then
    local new_quarantines = false
    for mac, c in pairs(clients) do
        mac = mac:lower()
        local is_active = (wifi_online[mac] or (c.ip and neigh_online[c.ip]) or (br_sta[mac] and br_sta[mac].age < 45))
        if is_active and not approved_map[mac] and not blocked_map[mac] and not is_wan_or_router(c.ip, mac) then
            blocked_map[mac] = {
                mac = mac,
                name = c.hostname or "New Device",
                ip = c.ip or "",
                quarantined = true,
                blocked_at = os.time()
            }
            c.blocked = true
            c.quarantined = true
            nft_block_mac(mac, true, c.ip)
            if c.ip and c.ip ~= "" and c.ip ~= "-" then
                os.execute(string.format("conntrack -D -s %s >/dev/null 2>&1; conntrack -D -d %s >/dev/null 2>&1", c.ip, c.ip))
                os.execute(string.format("ip neigh del %s dev br-lan >/dev/null 2>&1", c.ip))
            end
            new_quarantines = true
        end
    end
    if new_quarantines then
        save_blocked_map(blocked_map)
        sync_nftables_file(blocked_map)
    end
end

-- 4. Calculate definitive Online status, Active Connections, and Apply Reset Baseline
local online_count = 0
local total_count = 0
local blocked_count = 0
local quarantined_count = 0
local list = {}

for mac, c in pairs(clients) do
    if not is_wan_or_router(c.ip, mac) then
        total_count = total_count + 1

        if c.blocked then
            blocked_count = blocked_count + 1
            if c.quarantined then
                quarantined_count = quarantined_count + 1
            end
            c.online = false
            c.conns = 0
        else
            local is_online = false
            local ip = c.ip

            -- Rule 1: Definitive OFFLINE if kernel ARP resolution failed or is incomplete
            if ip and ip ~= "" and neigh_failed[ip] then
                is_online = false

            -- Rule 2: Active Wi-Fi client (in station dump with recent traffic < 30 seconds)
            elseif wifi_sta[mac] and wifi_sta[mac].inactive_ms < 30000 then
                is_online = true

            -- Rule 3: Active Wired LAN client (in bridge FDB on wired port 1-4 with recent frame < 30 seconds)
            elseif br_sta[mac] and br_sta[mac].is_wired and br_sta[mac].age < 30 then
                is_online = true

            -- Rule 4: Kernel neighbor entry confirmed REACHABLE, DELAY, or PROBE
            elseif ip and ip ~= "" and neigh_online[ip] then
                -- Check for inactive Wi-Fi client that hostapd has not dropped yet
                if wifi_sta[mac] and wifi_sta[mac].inactive_ms >= 35000 then
                    is_online = false
                elseif br_sta[mac] and br_sta[mac].is_wired and br_sta[mac].age >= 45 then
                    is_online = false
                else
                    is_online = true
                end

            -- Rule 5: Wi-Fi client associated in hostapd and bridge seen frame in last 15s
            elseif wifi_online[mac] and br_sta[mac] and br_sta[mac].age < 15 then
                is_online = true

            else
                is_online = false
            end

            -- Trigger background ARP probe for any unverified or STALE IP so kernel neighbor table stays fresh
            if ip and ip ~= "" and not is_online and not neigh_failed[ip] then
                os.execute(string.format("ip neigh change %s dev br-lan lladdr %s nud probe >/dev/null 2>&1 &", ip, mac))
            end

            c.online = is_online
            c.conns = (is_online and ip and ct_counts[ip]) or 0

            if is_online then
                online_count = online_count + 1
            end
        end

        -- Baseline offset already calculated in get_period_totals for the requested period

        c.approved = (approved_map[mac] ~= nil)
        table.insert(list, c)
    end
end

-- Sort: Online clients first, then offline unblocked, then blocked clients at bottom
table.sort(list, function(a, b)
    if a.blocked ~= b.blocked then
        return not a.blocked
    end
    if a.online ~= b.online then
        return a.online and not b.online
    end
    return (a.rx_bytes or 0) > (b.rx_bytes or 0)
end)

print(json.stringify({
    clients = list,
    online_count = online_count,
    total_count = total_count,
    blocked_count = blocked_count,
    quarantined_count = quarantined_count,
    auto_quarantine = settings.auto_quarantine,
    period = active_period,
    period_label = period_label,
    period_completed = period_completed,
    elapsed_days = elapsed_days,
    day0_date = day0_date,
    timestamp = os.time()
}))
