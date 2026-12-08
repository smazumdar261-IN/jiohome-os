# Jio Home OS — Modern Router Frontend for OpenWrt

A clean, responsive, light & dark-mode web frontend and router optimization suite for **OpenWrt (`23.05` / `24.10` / `25.12+`)**. It replaces the default LuCI landing page (`/`) on **any LAN IP** with **Jio Home OS** while keeping stock LuCI untouched at `/cgi-bin/luci/` (Safe Mode).

> **Zero personal data & zero broken DNS:** Everything ships unconfigured with safe defaults. Your WAN, LAN IP, ISP DNS, and Wi-Fi SSID/passwords are untouched. Optional power features (**AdGuard Home**, **SQM QoS**, **WireGuard**) include quick in-UI configuration popups.

---

## Option 1: Install from Your Computer (Recommended for Fresh Offline Routers)

Use this when your computer has **Wi-Fi internet** and is plugged into your fresh OpenWrt router via **Ethernet** (even before the router has WAN internet!).

- Automatically pauses Ethernet during download if both Wi-Fi & Ethernet share `192.168.1.x`
- Pauses Wi-Fi while pushing over Ethernet SSH, then **always restores Wi-Fi & Ethernet**
- Press **Enter** for default router IP (`192.168.1.1`), SSH username (`root`), and empty password
- Replaces `/` with **Jio Home OS** immediately; **Auto-Heal** installs remaining packages (`lua`, `wireguard-tools`, `sqm-scripts`, `nlbwmon`, `watchcat`, `ttyd`) automatically the instant WAN comes online

### Linux / macOS
```sh
curl -fsSL https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/pc-install.sh | sh
```

### Windows (Open PowerShell as Administrator)
```powershell
irm https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/pc-install.ps1 | iex
```

---

## Option 2: Direct Router SSH Install (If Router Already Has Internet)

```sh
ssh root@192.168.1.1
wget -qO- https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/install.sh | sh
```

Open **`http://192.168.1.1/`** (or your router's LAN IP) in your browser.
Stock LuCI remains available anytime in Safe Mode at **`http://192.168.1.1/cgi-bin/luci/`**.

---

## Key Features
- **Auto-Heal (`jiohome-heal`):** Resolves `apk` / `opkg` package differences across OpenWrt versions (`23.05` / `24.10` / `25.12+`), auto-installs deferred packages when WAN connects, repairs `/` landing & `uhttpd` hooks if wiped by upgrades, and includes the `ttyd` SNAPSHOT fix.
- **AdGuard Home (Local Router OR Remote VPS):** Configure via an easy popup on **Overview** or **AdGuard LAN**, view live analytics with your own local IP or configured VPS URL, toggle per-device filtering, and fail over to live ISP DNS within ~1 second if AdGuard or WireGuard drops (zero DNS loops).
- **Client Monitor, Wi-Fi Channel Optimizer, SQM CAKE QoS, WireGuard VPN & More:** Auto-attaches `vpn` firewall zone for WireGuard tunnels, enforces LAN `Intercept-DNS` + `Reject-DoT-Port853`, and tunes network/VM sysctl buffers safely.

---

## Uninstall / Restore Default LuCI

```sh
wget -qO- https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/uninstall.sh | sh
```
