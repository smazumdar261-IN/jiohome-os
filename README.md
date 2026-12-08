# Jio Home OS — Modern Router Frontend for OpenWrt

A clean, responsive, light & dark-mode web frontend and router optimization suite for **OpenWrt (`23.05` / `24.10` / `25.12+`)**. It replaces the default LuCI landing page (`/`) with **Jio Home OS** while keeping stock LuCI untouched at `/cgi-bin/luci/` (Recovery Mode).

> **Zero personal data & zero broken DNS:** Everything ships unconfigured with safe defaults. Your WAN, LAN IP, ISP DNS, and Wi-Fi SSID/passwords are untouched. Optional power features (**AdGuard Home**, **SQM QoS**, **WireGuard**) include quick in-UI configuration popups.

---

## One-Line SSH Install (On Your OpenWrt Router)

1. Flash and boot OpenWrt for your router model with internet connectivity.
2. SSH into your router:
   ```sh
   ssh root@192.168.1.1
   ```
3. Run the installer:
   ```sh
   wget -qO- https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/install.sh | sh
   ```
   *(Or with `curl`:)*
   ```sh
   curl -fsSL https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/install.sh | sh
   ```
4. Open **`http://192.168.1.1/`** in your browser and sign in with your router `root` password.
   - Stock LuCI remains available anytime at **`http://192.168.1.1/cgi-bin/luci/`**.

---

## What Gets Configured Automatically vs. Via Popup

### Automatic Safe Defaults (Zero Config Needed)
- **Jio Home OS UI** at `/` + Light/Dark theme + mobile/desktop responsive layout
- **Client Monitor:** Real-time devices, live traffic, per-device blocking (`nftables` + `hostapd`), and optional new-device quarantine
- **Wi-Fi Channel Optimizer** + 6-hour background channel audit
- **Sysctl network & VM buffers**, **dnsmasq tuning**, **nlbwmon** traffic history, **Watchcat**, and **Web Terminal (`ttyd`)** (when flash space >= 12 MB)
- **WireGuard, SQM CAKE, and AdGuard backends** pre-installed and ready

### Easy In-UI Popups (When You Want Extra Leverage)
- **AdGuard Home (Local Router OR Remote VPS):**
  - Click **Configure AdGuard** right on **Overview** or **AdGuard LAN**.
  - Choose **Local on This Router** (shows your router's own local IP link, e.g. `http://192.168.1.1:3000`) or **Remote / VPS** (over WireGuard or direct IP, using your own configured URL).
  - Toggle **per-device AdGuard DNS** in **AdGuard LAN** (`@adguard_lan_ips`) while unselected devices use your ISP DNS directly.
  - **Loop-free ~1s ISP DNS Failover:** If AdGuard or your WireGuard tunnel ever goes down, DNS automatically falls back to your router's live ISP/WAN DNS within ~1 second with zero DNS loops.
- **SQM CAKE QoS (Anti-Bufferbloat):** Click **Configure SQM** on Overview and enter your ISP download/upload Mbps.
- **WireGuard VPN:** Click **Setup WireGuard** on Overview (or open **VPN**) to import your own `.conf` or create peers.

---

## Uninstall / Restore Default LuCI

```sh
wget -qO- https://raw.githubusercontent.com/smazumdar261-IN/jiohome-os/main/uninstall.sh | sh
```
