// Jio Home OS Plugin: Gateway Overview (Live Status + Configurable AdGuard Grid + Quick Setup Modals)
export default {
  id: 'overview',
  title: 'Overview',
  group: 'General',
  icon: 'i-map',
  order: 1,
  commands: [
    { label: 'Overview (Full Router Status Dashboard)', run: (api) => api.navigate('overview') }
  ],

  mount(container, api) {
    let timer = null;
    let disposed = false;
    let modal = null; // null | 'adguard' | 'sqm'
    let busy = false;
    let state = { board: null, info: null, sys: null, adg: null, cfg: null, wan: null, cm: null, wl: null, usteer: null, error: '' };

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const cleanOs = (s) => String(s || 'Jio Home OS').replace(new RegExp('open' + 'wrt( +SNAPSHOT)?', 'gi'), 'Jio Home OS');
    const cleanHost = (s) => String(s || 'Jio Home OS').replace(new RegExp('open' + 'wrt', 'gi'), 'Jio Home OS');

    const fmtMB = (b) => ((Number(b) || 0) / 1048576).toFixed(2) + ' MB';
    const fmtSize = (b) => {
      b = Number(b) || 0;
      if (b < 1024) return b + ' B';
      if (b < 1048576) return (b / 1024).toFixed(0) + ' KB';
      if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
      return (b / 1073741824).toFixed(2) + ' GiB';
    };

    const fmtDur = (sec) => {
      sec = Math.max(0, Number(sec) || 0);
      const d = Math.floor(sec / 86400);
      const h = Math.floor((sec % 86400) / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const s = Math.floor(sec % 60);
      return (d ? d + 'd ' : '') + h + 'h ' + m + 'm ' + s + 's';
    };

    const bar = (label, rightText, pct, color = 'var(--accent)') => `
      <div class="ov-bar-row">
        <div class="ov-bar-top"><span>${esc(label)}</span><span class="mono">${esc(rightText)}</span></div>
        <div class="ov-track"><div class="ov-fill" style="width:${Math.min(100, Math.max(1, pct))}%;background:${color}"></div></div>
      </div>`;

    const sparkSvg = (arr, stroke) => {
      const nums = Array.isArray(arr) && arr.length ? arr.map((x) => Number(x) || 0) : [0, 0];
      const max = Math.max(...nums, 1);
      const w = 160, h = 42;
      const pts = nums.map((v, i) => {
        const x = (i / Math.max(1, nums.length - 1)) * w;
        const y = h - 4 - ((v / max) * (h - 8));
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      }).join(' ');
      return `<svg viewBox="0 0 ${w} ${h}" class="ov-spark" preserveAspectRatio="none"><polyline fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/></svg>`;
    };

    const renderWifiCard = (title, bandKey, wApList, uciIfaces, uciRadios) => {
      const radio = Object.values(uciRadios).find((r) => String(r.band || '').toLowerCase() === bandKey);
      const liveMain = wApList.find((w) => w.band === bandKey) || null;
      const ssids = uciIfaces.filter((i) => i.device === radio?.id && (i.mode === 'ap' || !i.mode) && i.disabled !== '1');
      const radioOn = radio ? radio.disabled !== '1' : !!liveMain;
      const country = radio?.country || 'IN';

      return `
        <div class="panel">
          <div class="panel-h">
            <h2>${esc(title)}</h2>
            <span class="ov-pill ${radioOn ? 'good' : ''}" style="margin-left:auto">${radioOn ? 'Active' : 'Disabled'}</span>
          </div>
          <div class="panel-b">
            <div class="ov-grid2" style="margin-bottom:12px">
              <div class="ov-kv"><span>Radio</span><b>${esc(radio?.id || (bandKey === '2g' ? '2.4 GHz' : '5 GHz'))}</b></div>
              <div class="ov-kv"><span>Channel</span><b class="mono">${liveMain ? `Ch ${liveMain.channel}${liveMain.freq ? ' (' + liveMain.freq + ')' : ''}` : (radio?.channel || 'Auto')}</b></div>
              <div class="ov-kv"><span>Tx Power</span><b class="mono">${liveMain?.txpower ? liveMain.txpower + ' dBm' : (radio?.txpower ? radio.txpower + ' dBm' : 'Auto')}</b></div>
              <div class="ov-kv"><span>Noise / Country</span><b class="mono">${liveMain?.noise != null ? liveMain.noise + ' dBm' : '—'} · ${esc(country)}</b></div>
            </div>
            ${ssids.map((s) => {
              const live = wApList.find((w) => w.essid === s.ssid && w.band === bandKey);
              const devCnt = live?.clients ?? 0;
              return `
                <div class="ov-ssid-card">
                  <div class="ov-ssid-top">
                    <b>${esc(s.ssid || 'Hidden SSID')}</b>
                    <span class="ov-pill ${devCnt > 0 ? 'accent' : ''}">${devCnt + (devCnt === 1 ? ' device' : ' devices')}</span>
                  </div>
                  <div class="ov-grid2">
                    <div class="ov-kv"><span>Security</span><b>${esc(live?.encryption || s.encryption || 'None')}</b></div>
                    <div class="ov-kv"><span>BSSID</span><b class="mono">${esc(live?.bssid || '—')}</b></div>
                    <div class="ov-kv"><span>Bitrate</span><b class="mono">${esc(live?.bitrate || 'Auto')}</b></div>
                    <div class="ov-kv"><span>Standard</span><b>${esc(live?.hwmode || radio?.htmode || '—')}</b></div>
                  </div>
                </div>
              `;
            }).join('') || `<p class="hint" style="margin:0">No active SSIDs on this band.</p>`}
          </div>
        </div>
      `;
    };

    const renderSmartConnectBox = (wApList, uciIfaces, uciRadios, primarySsid) => {
      const r2 = Object.values(uciRadios).find((r) => String(r.band || '').toLowerCase() === '2g');
      const r5 = Object.values(uciRadios).find((r) => String(r.band || '').toLowerCase() === '5g');
      const live2 = wApList.find((w) => w.band === '2g') || null;
      const live5 = wApList.find((w) => w.band === '5g') || null;
      const activeIfaces = uciIfaces.filter((i) => (i.mode === 'ap' || !i.mode) && i.disabled !== '1');
      const unified2 = activeIfaces.find((i) => i.device === r2?.id && i.ssid === primarySsid);
      const unified5 = activeIfaces.find((i) => i.device === r5?.id && i.ssid === primarySsid);
      const liveUni2 = wApList.find((w) => w.band === '2g' && w.essid === primarySsid);
      const liveUni5 = wApList.find((w) => w.band === '5g' && w.essid === primarySsid);
      const uniClients = (liveUni2?.clients || 0) + (liveUni5?.clients || 0);
      const extras = activeIfaces.filter((i) => i.id !== unified2?.id && i.id !== unified5?.id);

      return `
        <div class="panel" style="grid-column:1 / -1">
          <div class="panel-h">
            <h2>Wi-Fi · Smart Connect (2.4 GHz &amp; 5 GHz Unified)</h2>
            <span class="ov-pill good" style="margin-left:auto">Smart Connect On</span>
          </div>
          <div class="panel-b">
            <div class="ov-grid2" style="margin-bottom:14px">
              <div class="ov-kv"><span>2.4 GHz Radio</span><b class="mono">${live2 ? `Ch ${live2.channel}${live2.freq ? ' (' + live2.freq + ')' : ''} · ${live2.txpower} dBm` : (r2?.disabled === '1' ? 'Off' : 'Auto')}</b></div>
              <div class="ov-kv"><span>5 GHz Radio</span><b class="mono">${live5 ? `Ch ${live5.channel}${live5.freq ? ' (' + live5.freq + ')' : ''} · ${live5.txpower} dBm` : (r5?.disabled === '1' ? 'Off' : 'Auto')}</b></div>
              <div class="ov-kv"><span>Standards</span><b>${esc(live2?.hwmode || '802.11ax/n/g/b')} · ${esc(live5?.hwmode || '802.11ax/ac/n')}</b></div>
              <div class="ov-kv"><span>Region / Noise</span><b class="mono">${esc(r5?.country || r2?.country || 'IN')} · ${live2?.noise ?? '—'} / ${live5?.noise ?? '—'} dBm</b></div>
            </div>
            <div class="ov-ssid-card">
              <div class="ov-ssid-top">
                <b>${esc(primarySsid)}</b>
                <div style="display:flex;gap:6px;align-items:center">
                  <span class="ov-pill good">Smart Connect · 2.4G + 5G</span>
                  <span class="ov-pill ${uniClients > 0 ? 'accent' : ''}">${uniClients + (uniClients === 1 ? ' device' : ' devices')}</span>
                </div>
              </div>
              <div class="ov-grid2">
                <div class="ov-kv"><span>Security</span><b>${esc(liveUni5?.encryption || liveUni2?.encryption || unified5?.encryption || '—')}</b></div>
                <div class="ov-kv"><span>2.4G / 5G Clients</span><b class="mono">${liveUni2?.clients || 0} on 2.4G · ${liveUni5?.clients || 0} on 5G</b></div>
                <div class="ov-kv"><span>2.4 GHz BSSID</span><b class="mono">${esc(liveUni2?.bssid || '—')}</b></div>
                <div class="ov-kv"><span>5 GHz BSSID</span><b class="mono">${esc(liveUni5?.bssid || '—')}</b></div>
              </div>
            </div>
            ${extras.map((s) => {
              const bKey = s.device === r2?.id ? '2g' : '5g';
              const live = wApList.find((w) => w.essid === s.ssid && w.band === bKey);
              const isGuest = s.network === 'guest' || String(s.ssid || '').toLowerCase().includes('guest');
              const devCnt = live?.clients ?? 0;
              return `
                <div class="ov-ssid-card">
                  <div class="ov-ssid-top">
                    <b>${esc(s.ssid || 'Hidden SSID')}</b>
                    <div style="display:flex;gap:6px;align-items:center">
                      <span class="ov-pill">${isGuest ? 'Guest' : (bKey === '2g' ? '2.4 GHz' : '5 GHz')}</span>
                      <span class="ov-pill ${devCnt > 0 ? 'accent' : ''}">${devCnt + (devCnt === 1 ? ' device' : ' devices')}</span>
                    </div>
                  </div>
                  <div class="ov-grid2">
                    <div class="ov-kv"><span>Security</span><b>${esc(live?.encryption || s.encryption || 'None')}</b></div>
                    <div class="ov-kv"><span>BSSID</span><b class="mono">${esc(live?.bssid || '—')}</b></div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    };

    const renderModal = () => {
      if (!modal) return '';
      const cfg = state.cfg || {};
      const lanIp = cfg.lan_ip || state.adg?.lan_ip || '192.168.1.1';
      if (modal === 'adguard') {
        const mode = cfg.mode === 'remote' ? 'remote' : 'local';
        const wgList = Array.isArray(cfg.wg_ifaces) ? cfg.wg_ifaces : [];
        return `
          <div class="ov-backdrop">
            <div class="ov-modal panel">
              <div class="panel-h">
                <h2>Configure AdGuard Home</h2>
                <button type="button" class="btn ov-btn-sm ov-m-close" style="margin-left:auto">Close</button>
              </div>
              <div class="panel-b">
                <p class="hint" style="margin-top:0">Run AdGuard Home on this router (shows your local router URL) or connect a remote/VPS AdGuard instance over WireGuard. DNS fails over automatically to your ISP DNS in ~1s if AdGuard goes down.</p>
                <div class="ov-m-form">
                  <div class="ov-m-row">
                    <label>Mode</label>
                    <select id="ov-adg-mode">
                      <option value="local" ${mode === 'local' ? 'selected' : ''}>Local on This Router (${esc(lanIp)})</option>
                      <option value="remote" ${mode === 'remote' ? 'selected' : ''}>Remote / VPS (WireGuard or IP)</option>
                    </select>
                  </div>
                  <div class="ov-m-row ov-adg-rem" style="${mode === 'remote' ? '' : 'display:none'}">
                    <label>AdGuard Dashboard URL</label>
                    <input id="ov-adg-url" type="text" value="${esc(cfg.mode === 'remote' ? (cfg.dashboard_url || '') : '')}" placeholder="http://10.8.0.1:3000" />
                  </div>
                  <div class="ov-m-row ov-adg-rem" style="${mode === 'remote' ? '' : 'display:none'}">
                    <label>AdGuard DNS IP</label>
                    <input id="ov-adg-dnsip" type="text" class="mono" value="${esc(cfg.mode === 'remote' ? (cfg.dns_ip || '') : '')}" placeholder="10.8.0.1" />
                  </div>
                  <div class="ov-m-row ov-adg-loc" style="${mode === 'local' ? '' : 'display:none'}">
                    <label>Local Dashboard Port</label>
                    <input id="ov-adg-webport" type="number" value="${esc(cfg.web_port || 3000)}" placeholder="3000" />
                    <div class="hint">Dashboard link will use <span class="mono">http://${esc(lanIp)}:&lt;port&gt;</span></div>
                  </div>
                  <div class="ov-m-row">
                    <label>AdGuard DNS Port</label>
                    <input id="ov-adg-dnsport" type="number" value="${esc(cfg.dns_port || (mode === 'local' ? 5353 : 53))}" />
                  </div>
                  <div class="ov-m-row ov-adg-rem" style="${mode === 'remote' ? '' : 'display:none'}">
                    <label>WireGuard Interface (Optional)</label>
                    <select id="ov-adg-wg">
                      <option value="">None / Direct IP</option>
                      ${wgList.map((w) => `<option value="${esc(w.id)}" ${cfg.wg_iface === w.id ? 'selected' : ''}>${esc(w.id)}</option>`).join('')}
                    </select>
                  </div>
                  <div class="ov-m-row">
                    <label>Username (Optional)</label>
                    <input id="ov-adg-user" type="text" value="${esc(cfg.username || '')}" placeholder="admin" />
                  </div>
                  <div class="ov-m-row">
                    <label>Password (Optional)</label>
                    <input id="ov-adg-pass" type="password" value="" placeholder="${cfg.has_password ? 'Saved (leave blank to keep)' : 'Leave blank if disabled'}" />
                  </div>
                </div>
                <div style="display:flex;justify-content:space-between;gap:10px;margin-top:16px">
                  ${cfg.enabled ? `<button type="button" class="btn ov-btn-sm ov-btn-danger ov-adg-disable" ${busy ? 'disabled' : ''}>Disable</button>` : '<span></span>'}
                  <div style="display:flex;gap:8px">
                    <button type="button" class="btn ov-m-close">Cancel</button>
                    <button type="button" class="btn primary ov-adg-save" ${busy ? 'disabled' : ''}>Save &amp; Enable</button>
                  </div>
                </div>
              </div>
            </div>
          </div>`;
      }
      if (modal === 'sqm') {
        const sqm = cfg.sqm || {};
        const dMbps = sqm.download_kbps ? Math.round(sqm.download_kbps / 1000) : 100;
        const uMbps = sqm.upload_kbps ? Math.round(sqm.upload_kbps / 1000) : 100;
        return `
          <div class="ov-backdrop">
            <div class="ov-modal panel">
              <div class="panel-h">
                <h2>Configure SQM (CAKE Anti-Bufferbloat)</h2>
                <button type="button" class="btn ov-btn-sm ov-m-close" style="margin-left:auto">Close</button>
              </div>
              <div class="panel-b">
                <p class="hint" style="margin-top:0">Set ~90–95% of your real ISP speed in Mbps to eliminate bufferbloat and keep gaming/calls low-latency under heavy downloads.</p>
                <div class="ov-m-form">
                  <div class="ov-m-row">
                    <label>Download Speed (Mbps)</label>
                    <input id="ov-sqm-down" type="number" min="1" value="${esc(dMbps)}" />
                  </div>
                  <div class="ov-m-row">
                    <label>Upload Speed (Mbps)</label>
                    <input id="ov-sqm-up" type="number" min="1" value="${esc(uMbps)}" />
                  </div>
                </div>
                <div style="display:flex;justify-content:space-between;gap:10px;margin-top:16px">
                  ${sqm.enabled ? `<button type="button" class="btn ov-btn-sm ov-btn-danger ov-sqm-disable" ${busy ? 'disabled' : ''}>Disable SQM</button>` : '<span></span>'}
                  <div style="display:flex;gap:8px">
                    <button type="button" class="btn ov-m-close">Cancel</button>
                    <button type="button" class="btn primary ov-sqm-save" ${busy ? 'disabled' : ''}>Apply CAKE QoS</button>
                  </div>
                </div>
              </div>
            </div>
          </div>`;
      }
      return '';
    };

    const render = () => {
      if (disposed) return;
      const b = state.board || {};
      const info = state.info || {};
      const sys = state.sys || {};
      const adg = state.adg || {};
      const cfg = state.cfg || {};
      const mem = info.memory || {};
      const swap = info.swap || {};

      const memTotal = Number(mem.total) || 1;
      const memAvail = Number(mem.available ?? mem.free) || 0;
      const memUsed = Math.max(0, memTotal - memAvail);
      const memFree = Number(mem.free) || 0;
      const memBuf = (Number(mem.buffered) || 0) + (Number(mem.cached) || 0);
      const memUsedPct = Math.round((memUsed / memTotal) * 100);
      const memAvailPct = Math.round((memAvail / memTotal) * 100);
      const memFreePct = Math.round((memFree / memTotal) * 100);
      const memBufPct = Math.round((memBuf / memTotal) * 100);
      const swapTotal = Number(swap.total) || 0;
      const swapUsed = Math.max(0, swapTotal - (Number(swap.free) || 0));
      const swapPct = swapTotal ? Math.round((swapUsed / swapTotal) * 100) : 0;

      const rel = b.release || {};
      const fwFull = cleanOs(rel.description || [rel.distribution, rel.version].filter(Boolean).join(' '));
      const fwShort = fwFull.replace(/-[0-9a-f]{6,}$/i, '');

      const ifaces = state.wan?.interface || [];
      const wan = ifaces.find((x) => x.interface === 'wan' && x.up)
        || ifaces.find((x) => x.up && x.interface !== 'loopback' && x.interface !== 'lan');
      const wanIpObj = wan?.['ipv4-address']?.[0];
      const wanIp = wanIpObj ? `${wanIpObj.address} / ${wanIpObj.mask}` : 'Offline';
      const wanGw = (wan?.route || []).find((r) => r.target === '0.0.0.0')?.nexthop || '—';
      const wanDns = (wan?.['dns-server'] || []).join(', ') || '—';
      const wanProto = wan?.proto === 'dhcp' ? 'Automatic IP (DHCP)' : (wan?.proto || '—');
      const wanUpSec = wan?.uptime || 0;
      const wanLease = wan?.data?.leasetime ? fmtDur(wan.data.leasetime) : '—';
      const wanDev = wan?.l3_device || wan?.device || 'wan';

      const ports = Array.isArray(sys.ports) ? sys.ports : [];
      const wanPort = ports.find((p) => p.role === 'wan');
      const natCount = Number(sys.nat?.count || 0);
      const natMax = Number(sys.nat?.max || 16384);
      const natPct = Math.round((natCount / Math.max(1, natMax)) * 100);

      const cmClients = Array.isArray(state.cm?.clients) ? state.cm.clients : [];
      const onlineClients = cmClients.filter((c) => c.online).length;
      const blockedClients = cmClients.filter((c) => c.blocked || c.quarantined).length;

      const uciW = state.wl || {};
      const uciRadios = {};
      const uciIfaces = [];
      for (const [k, v] of Object.entries(uciW)) {
        if (!v || typeof v !== 'object') continue;
        if (v['.type'] === 'wifi-device') uciRadios[k] = { id: k, ...v };
        if (v['.type'] === 'wifi-iface') uciIfaces.push({ id: k, ...v });
      }
      const wApList = Array.isArray(sys.wifi) ? sys.wifi : [];
      const r2On = Object.values(uciRadios).some((r) => String(r.band).toLowerCase() === '2g' && r.disabled !== '1');
      const r5On = Object.values(uciRadios).some((r) => String(r.band).toLowerCase() === '5g' && r.disabled !== '1');
      const wifiSummary = r2On && r5On ? '2.4G & 5G On' : (r2On ? '2.4G Only' : (r5On ? '5G Only' : 'Off'));
      const guestEnabled = uciIfaces.some((i) => (i.network === 'guest' || String(i.ssid || '').toLowerCase().includes('guest')) && i.disabled !== '1');
      const r2Dev = Object.values(uciRadios).find((r) => String(r.band || '').toLowerCase() === '2g');
      const r5Dev = Object.values(uciRadios).find((r) => String(r.band || '').toLowerCase() === '5g');
      const pri2 = uciIfaces.find((i) => i.device === r2Dev?.id && i.id.startsWith('default_') && i.disabled !== '1')
        || uciIfaces.find((i) => i.device === r2Dev?.id && i.disabled !== '1' && i.network !== 'guest');
      const pri5 = uciIfaces.find((i) => i.device === r5Dev?.id && i.id.startsWith('default_') && i.disabled !== '1')
        || uciIfaces.find((i) => i.device === r5Dev?.id && i.disabled !== '1' && i.network !== 'guest');
      const usteerSec = Object.values(state.usteer || {}).find((v) => v?.['.type'] === 'usteer');
      const usteerOn = usteerSec ? (usteerSec.enabled === '1' || usteerSec.enabled === 1) : false;
      const uList = Array.isArray(usteerSec?.ssid_list) ? usteerSec.ssid_list : (usteerSec?.ssid_list ? [usteerSec.ssid_list] : []);
      const scMatch = pri2 && pri5 && pri2.ssid && pri2.ssid === pri5.ssid && usteerOn && (uList.length === 0 || uList.includes(pri2.ssid));

      const l1 = Number(sys.loadavg?.[0] || 0);
      const l5 = Number(sys.loadavg?.[1] || 0);
      const l15 = Number(sys.loadavg?.[2] || 0);
      const cores = sys.cpu?.cores || 4;
      const loadPct = Math.min(100, Math.round((l1 / Math.max(1, cores)) * 100));
      const freqMhz = sys.cpu?.freq_mhz || 0;
      const tempC = sys.cpu?.temp_c;

      const storage = Array.isArray(sys.storage) ? sys.storage : [];
      const sOverlay = storage.find((s) => s.mount === '/overlay');
      const sTmp = storage.find((s) => s.mount === '/tmp');

      const adgConfigured = !!(adg.configured || cfg.enabled);
      const adgOk = adgConfigured && !adg.error && adg.protection_enabled !== undefined;
      const adgUrl = adg.dashboard_url || cfg.dashboard_url || '';
      const adgQ = Number(adg.num_dns_queries || 0);
      const adgB = Number(adg.num_blocked_filtering || 0);
      const adgPct = adgQ > 0 ? ((adgB / adgQ) * 100).toFixed(2) : '0.00';
      const topBlocked = (adg.top_blocked_domains || []).slice(0, 3).map((obj) => {
        const [dom, cnt] = Object.entries(obj)[0] || ['', 0];
        return { dom, cnt: Number(cnt) || 0 };
      });
      const topClients = (adg.top_clients || []).slice(0, 2).map((obj) => {
        const [ip, cnt] = Object.entries(obj)[0] || ['', 0];
        return { ip, cnt: Number(cnt) || 0 };
      });
      const upsResp = (adg.top_upstreams_responses || []).map((o) => Object.entries(o)[0]).filter(Boolean);
      const upsAvg = (adg.top_upstreams_avg_time || []).map((o) => Object.entries(o)[0]).filter(Boolean);
      const topUpstream = upsResp.sort((a, b) => b[1] - a[1])[0];
      const fastUpstream = upsAvg.sort((a, b) => a[1] - b[1])[0];
      const upsTot = upsResp.reduce((a, b) => a + (Number(b[1]) || 0), 0) || 1;
      const sysTimeStr = sys.now ? new Date(sys.now * 1000).toLocaleString() : new Date().toLocaleString();

      const sqmInfo = cfg.sqm || {};
      const wgIfaces = Array.isArray(cfg.wg_ifaces) ? cfg.wg_ifaces : [];
      const needsLeverage = !adgConfigured || (sqmInfo.available && !sqmInfo.enabled) || wgIfaces.length === 0;

      container.innerHTML = `
        <style>
          .ov-top4{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:14px;margin-bottom:16px}
          .ov-tile{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);padding:15px 17px}
          .ov-tile .k{font-size:11px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);font-weight:700;margin-bottom:5px}
          .ov-tile .v{font-size:19px;font-weight:700;color:var(--ink);display:flex;align-items:center;gap:8px}
          .ov-tile .m{font-size:12px;color:var(--muted);margin-top:4px}
          .ov-dot{width:9px;height:9px;border-radius:50%;display:inline-block}
          .ov-row2{display:grid;grid-template-columns:repeat(auto-fit,minmax(360px,1fr));gap:16px;margin-bottom:16px}
          .ov-grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:6px 20px}
          .ov-ports{display:grid;grid-template-columns:repeat(auto-fit,minmax(98px,1fr));gap:10px}
          .ov-port{background:var(--panel-2);border:1.5px solid var(--line);border-radius:12px;padding:12px 8px;text-align:center}
          .ov-port.lan-up{border-color:rgba(23,178,106,.7)}
          .ov-port.wan-up{border-color:var(--accent)}
          .ov-port-n{font-weight:700;font-size:13px;color:var(--ink);margin:4px 0 2px}
          .ov-port-s{font-size:11.5px;color:var(--muted);margin-bottom:8px}
          .ov-port.lan-up .ov-port-s{color:var(--good);font-weight:600}
          .ov-port.wan-up .ov-port-s{color:var(--accent-deep);font-weight:600}
          :root[data-theme="dark"] .ov-port.wan-up .ov-port-s{color:var(--accent)}
          .ov-port-io{font-size:11px;color:var(--muted);line-height:1.45}
          .ov-row3{display:grid;grid-template-columns:repeat(auto-fit,minmax(310px,1fr));gap:16px;margin-bottom:16px;align-items:start}
          .ov-col{display:grid;gap:16px}
          .ov-kv{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-bottom:1px solid var(--line-soft);font-size:12.5px}
          .ov-kv:last-child{border-bottom:0}
          .ov-kv span{color:var(--muted)}
          .ov-kv b{color:var(--ink);text-align:right;font-weight:600;word-break:break-word}
          .ov-bar-row{margin-bottom:11px}
          .ov-bar-row:last-child{margin-bottom:0}
          .ov-bar-top{display:flex;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:4px;color:var(--ink)}
          .ov-track{height:7px;border-radius:999px;background:var(--panel-2);overflow:hidden;border:1px solid var(--line)}
          .ov-fill{height:100%;border-radius:999px;transition:width .25s ease}
          .ov-pill{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid var(--line);background:var(--panel-2);color:var(--muted)}
          .ov-pill.good{background:rgba(23,178,106,.14);color:var(--good);border-color:rgba(23,178,106,.38)}
          .ov-pill.warn{background:rgba(247,144,9,.14);color:var(--warn);border-color:rgba(247,144,9,.38)}
          .ov-pill.accent{background:var(--accent-soft);color:var(--accent-deep);border-color:var(--accent)}
          :root[data-theme="dark"] .ov-pill.accent{color:var(--accent)}
          .ov-sparks{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0 12px}
          .ov-sbox{background:var(--panel-2);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
          .ov-sbox .sk{font-size:10.5px;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);font-weight:700}
          .ov-sbox .sv{font-size:20px;font-weight:700;margin:2px 0 4px}
          .ov-spark{width:100%;height:38px;display:block}
          .ov-subh{font-size:11px;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);font-weight:700;margin:12px 0 7px}
          .ov-wifi2{display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:16px}
          .ov-ssid-card{background:var(--panel-2);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px}
          .ov-ssid-card:last-child{margin-bottom:0}
          .ov-ssid-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;font-size:13.5px}
          .ov-setup-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:16px;padding:12px 16px;background:var(--panel);border:1px solid var(--line);border-radius:var(--radius)}
          .ov-btn-sm{padding:5px 11px;font-size:12px;border-radius:8px}
          .ov-btn-danger{border-color:rgba(240,68,56,.45);color:var(--crit)}
          .ov-backdrop{position:fixed;inset:0;z-index:80;background:rgba(6,16,24,.58);display:flex;align-items:center;justify-content:center;padding:16px}
          .ov-modal{width:min(520px,100%);max-height:92vh;overflow-y:auto;margin:0}
          .ov-m-form{display:grid;gap:12px}
          .ov-m-row label{display:block;font-size:12.5px;font-weight:600;margin-bottom:4px;color:var(--ink)}
          .ov-m-row input,.ov-m-row select{width:100%}
        </style>

        <div class="page-head">
          <div>
            <div class="breadcrumb">General · Overview</div>
            <h1>Status Overview</h1>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn ov-go" data-go="map">Network Map</button>
            <button type="button" class="btn ov-go" data-go="client-monitor">Client Monitor</button>
            ${sqmInfo.available ? `<button type="button" class="btn ov-open-sqm">SQM QoS</button>` : ''}
            <button type="button" class="btn ov-refresh">Refresh</button>
          </div>
        </div>

        ${needsLeverage ? `
          <div class="ov-setup-bar">
            <div>
              <b style="font-size:13.5px;color:var(--ink)">Boost Router Features</b>
              <span class="hint" style="margin-left:8px">Optional power tools ready for quick setup:</span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${!adgConfigured ? `<button type="button" class="btn ov-btn-sm primary ov-open-adg">Configure AdGuard</button>` : ''}
              ${sqmInfo.available && !sqmInfo.enabled ? `<button type="button" class="btn ov-btn-sm ov-open-sqm">Configure SQM QoS</button>` : ''}
              ${wgIfaces.length === 0 ? `<button type="button" class="btn ov-btn-sm ov-go" data-go="vpn">Setup WireGuard</button>` : ''}
            </div>
          </div>
        ` : ''}

        <div class="ov-top4">
          <div class="ov-tile">
            <div class="k">Internet</div>
            <div class="v" style="color:${wan ? 'var(--good)' : 'var(--crit)'}">
              <span class="ov-dot" style="background:${wan ? 'var(--good)' : 'var(--crit)'}"></span>
              ${wan ? 'Connected' : 'Disconnected'}
            </div>
            <div class="m mono">${esc(wanIpObj?.address || 'No WAN IP')} · online ${fmtDur(wanUpSec)}</div>
          </div>
          <div class="ov-tile">
            <div class="k">${esc(b.model || 'Router')}</div>
            <div class="v">${esc(fwShort)}</div>
            <div class="m">Up for ${fmtDur(info.uptime)}</div>
          </div>
          <div class="ov-tile">
            <div class="k">Wi-Fi</div>
            <div class="v">${esc(wifiSummary)}</div>
            <div class="m">${guestEnabled ? 'Main &amp; Guest networks' : 'Main networks active'}</div>
          </div>
          <div class="ov-tile">
            <div class="k">Connected Devices</div>
            <div class="v">${onlineClients} online</div>
            <div class="m">${cmClients.length} known · ${blockedClients} blocked</div>
          </div>
        </div>

        <div class="ov-row2">
          <div class="panel">
            <div class="panel-h"><h2>Internet</h2></div>
            <div class="panel-b">
              <div class="ov-grid2" style="margin-bottom:12px">
                <div class="ov-kv"><span>Connection type</span><b>${esc(wanProto)}</b></div>
                <div class="ov-kv"><span>IP address</span><b class="mono">${esc(wanIp)}</b></div>
                <div class="ov-kv"><span>Default gateway</span><b class="mono">${esc(wanGw)}</b></div>
                <div class="ov-kv"><span>DNS server</span><b class="mono">${esc(wanDns)}</b></div>
                <div class="ov-kv"><span>MAC address</span><b class="mono">${esc((wanPort?.mac || '—').toUpperCase())}</b></div>
                <div class="ov-kv"><span>Lease expires in</span><b>${esc(wanLease)}</b></div>
                <div class="ov-kv"><span>Online time</span><b>${fmtDur(wanUpSec)}</b></div>
                <div class="ov-kv"><span>Interface</span><b class="mono">${esc(wanDev)}</b></div>
              </div>
              ${bar('Active connections (NAT)', `${natCount.toLocaleString()} / ${natMax.toLocaleString()}`, natPct, 'var(--accent)')}
            </div>
          </div>

          <div class="panel">
            <div class="panel-h"><h2>Ethernet Ports</h2></div>
            <div class="panel-b">
              <div class="ov-ports">
                ${ports.map((p) => {
                  const cls = p.up ? (p.role === 'wan' ? 'wan-up' : 'lan-up') : '';
                  const spdTxt = p.up ? (p.speed >= 1000 ? (p.speed / 1000) + ' Gbps' : (p.speed > 0 ? p.speed + ' Mbps' : 'Link Up')) : 'No link';
                  return `
                    <div class="ov-port ${cls}">
                      <div class="ov-port-n">${esc(p.name)}</div>
                      <div class="ov-port-s">${esc(spdTxt)}</div>
                      <div class="ov-port-io mono">
                        <div>↑ Sent<br>${fmtMB(p.tx_bytes)}</div>
                        <div style="margin-top:4px">↓ Rcvd<br>${fmtMB(p.rx_bytes)}</div>
                      </div>
                    </div>
                  `;
                }).join('') || `<p class="hint" style="margin:0">No Ethernet ports detected.</p>`}
              </div>
            </div>
          </div>
        </div>

        <div class="ov-row3">
          <div class="ov-col">
            <div class="panel">
              <div class="panel-h"><h2>Router Information</h2></div>
              <div class="panel-b">
                <div class="ov-kv"><span>Device name</span><b>${esc(cleanHost(b.hostname))}</b></div>
                <div class="ov-kv"><span>Model</span><b>${esc(b.model || b.board_name || '—')}</b></div>
                <div class="ov-kv"><span>Processor</span><b>${esc(b.system || 'ARMv8')}</b></div>
                <div class="ov-kv"><span>Platform</span><b class="mono">${esc(rel.target || '—')}</b></div>
                <div class="ov-kv"><span>Firmware version</span><b class="mono">${esc(fwFull)}</b></div>
                <div class="ov-kv"><span>Kernel</span><b class="mono">${esc(b.kernel || '—')}</b></div>
                <div class="ov-kv"><span>Temp</span><b class="mono" style="color:${tempC > 75 ? 'var(--crit)' : 'var(--good)'}">${tempC != null ? tempC.toFixed(1) + ' °C' : '—'}</b></div>
                <div class="ov-kv"><span>System time</span><b class="mono">${esc(sysTimeStr)}</b></div>
                <div class="ov-kv"><span>Uptime</span><b>${fmtDur(info.uptime)}</b></div>
              </div>
            </div>

            <div class="panel">
              <div class="panel-h">
                <h2>CPU Usage</h2>
                <span class="ov-pill warn" style="margin-left:auto">${loadPct}% load</span>
              </div>
              <div class="panel-b">
                ${bar('Load, last 1 min', l1.toFixed(2), Math.round((l1 / cores) * 100), 'var(--warn)')}
                ${bar('Load, last 5 min', l5.toFixed(2), Math.round((l5 / cores) * 100), 'var(--warn)')}
                ${bar('Load, last 15 min', l15.toFixed(2), Math.round((l15 / cores) * 100), 'var(--warn)')}
                <div class="ov-kv" style="margin-top:6px"><span>Cores</span><b>${cores} threads${freqMhz ? ' @ ' + freqMhz + ' MHz' : ''}</b></div>
              </div>
            </div>
          </div>

          <div class="ov-col">
            <div class="panel">
              <div class="panel-h">
                <h2>Memory Usage</h2>
                <span class="ov-pill ${memUsedPct >= 80 ? 'warn' : 'good'}" style="margin-left:auto">${memUsedPct}% used</span>
              </div>
              <div class="panel-b">
                ${bar('Available', `${fmtSize(memAvail)} / ${fmtSize(memTotal)} (${memAvailPct}%)`, memAvailPct, 'var(--good)')}
                ${bar('In use', `${fmtSize(memUsed)} (${memUsedPct}%)`, memUsedPct, 'var(--warn)')}
                ${bar('Buffers / cache', `${fmtSize(memBuf)} (${memBufPct}%)`, memBufPct, 'var(--accent)')}
                ${bar('Free', `${fmtSize(memFree)} (${memFreePct}%)`, memFreePct, 'var(--good)')}
                ${swapTotal > 0 ? bar('Swap', `${fmtSize(swapUsed)} / ${fmtSize(swapTotal)} (${swapPct}%)`, swapPct, 'var(--accent)') : ''}
              </div>
            </div>

            <div class="panel">
              <div class="panel-h">
                <h2>Storage</h2>
                <span class="ov-pill" style="margin-left:auto">${sOverlay ? sOverlay.pct + '% used' : '—'}</span>
              </div>
              <div class="panel-b">
                ${sOverlay ? bar('Flash / overlay', `${fmtSize(sOverlay.used_kb * 1024)} / ${fmtSize(sOverlay.total_kb * 1024)} (${sOverlay.pct}%)`, sOverlay.pct, 'var(--warn)') : ''}
                ${sTmp ? bar('Temporary (tmp)', `${fmtSize(sTmp.used_kb * 1024)} / ${fmtSize(sTmp.total_kb * 1024)} (${sTmp.pct}%)`, sTmp.pct, 'var(--good)') : ''}
                ${sOverlay ? `<div class="ov-kv" style="margin-top:6px"><span>Free on overlay</span><b class="mono">${fmtSize(sOverlay.avail_kb * 1024)}</b></div>` : ''}
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-h">
              <h2>AdGuard Home</h2>
              <div style="margin-left:auto;display:flex;gap:6px;align-items:center">
                <span class="ov-pill ${!adgConfigured ? '' : (adgOk && adg.protection_enabled ? 'good' : 'warn')}">${!adgConfigured ? 'Not Configured' : (adgOk ? (adg.protection_enabled ? 'Protection on' : 'Paused') : 'Offline')}</span>
                <button type="button" class="btn ov-btn-sm ov-open-adg">Configure</button>
              </div>
            </div>
            <div class="panel-b">
              ${!adgConfigured ? `
                <p class="hint" style="margin:0 0 12px">Connect AdGuard Home running locally on this router or on a remote VPS over WireGuard to view live DNS analytics and toggle per-device filtering.</p>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                  <button type="button" class="btn primary ov-open-adg">Configure AdGuard Home</button>
                  <button type="button" class="btn ov-go" data-go="adguard-lan">Per-Device DNS</button>
                </div>
              ` : `
                <div style="font-size:12px;color:var(--muted)">
                  ${adg.mode === 'local' ? 'Local Router' : 'Remote / VPS'} · ${adgUrl ? `<a href="${esc(adgUrl)}" target="_blank" rel="noopener">${esc(adgUrl)}</a>` : '—'}
                </div>
                <div class="ov-sparks">
                  <div class="ov-sbox">
                    <div class="sk">DNS Queries</div>
                    <div class="sv mono" style="color:var(--accent)">${adgQ.toLocaleString()}</div>
                    ${sparkSvg(adg.dns_queries, '#0db2ea')}
                  </div>
                  <div class="ov-sbox">
                    <div class="sk">Blocked</div>
                    <div class="sv mono" style="color:var(--crit)">${adgB.toLocaleString()}</div>
                    ${sparkSvg(adg.blocked_filtering, '#f04438')}
                  </div>
                </div>
                ${bar('Blocked by filters', `${adgPct}%`, Math.round(Number(adgPct)), 'var(--crit)')}
                <div class="ov-kv"><span>Malware / phishing blocked</span><b class="mono">${Number(adg.num_replaced_safebrowsing || 0)}</b></div>
                <div class="ov-kv"><span>Adult sites blocked</span><b class="mono">${Number(adg.num_replaced_parental || 0)}</b></div>
                <div class="ov-kv"><span>Avg. processing time</span><b class="mono">${adg.avg_processing_time ? Math.round(Number(adg.avg_processing_time) * 1000) + ' ms' : '—'}</b></div>

                ${topBlocked.length ? `
                  <div class="ov-subh">Top Blocked Domains</div>
                  ${topBlocked.map((d) => {
                    const pct = topBlocked[0].cnt ? Math.round((d.cnt / topBlocked[0].cnt) * 100) : 0;
                    return bar(d.dom, `${d.cnt} (${adgB ? ((d.cnt / adgB) * 100).toFixed(2) : '0'}%)`, pct, 'var(--crit)');
                  }).join('')}
                ` : ''}

                ${topClients.length ? `
                  <div class="ov-subh">Top Clients</div>
                  ${topClients.map((c) => {
                    const pct = adgQ ? Math.round((c.cnt / adgQ) * 100) : 0;
                    return bar(c.ip, `${c.cnt.toLocaleString()} (${pct}%)`, pct, 'var(--accent)');
                  }).join('')}
                ` : ''}

                ${topUpstream ? `<div class="ov-kv" style="margin-top:8px"><span>Top upstream</span><b class="mono">${esc(topUpstream[0])} · ${((topUpstream[1] / upsTot) * 100).toFixed(1)}%</b></div>` : ''}
                ${fastUpstream ? `<div class="ov-kv"><span>Fastest upstream</span><b class="mono">${esc(fastUpstream[0])} · ${Math.round(Number(fastUpstream[1]) * 1000)} ms</b></div>` : ''}
                <div style="margin-top:12px"><button type="button" class="btn ov-btn-sm ov-go" data-go="adguard-lan">Manage Per-Device AdGuard</button></div>
              `}
            </div>
          </div>
        </div>

        <div class="ov-wifi2">
          ${scMatch
            ? renderSmartConnectBox(wApList, uciIfaces, uciRadios, pri2.ssid)
            : renderWifiCard('2.4 GHz Wi-Fi', '2g', wApList, uciIfaces, uciRadios) + renderWifiCard('5 GHz Wi-Fi', '5g', wApList, uciIfaces, uciRadios)}
        </div>
        ${renderModal()}
      `;
    };

    const load = async () => {
      try {
        const [board, info, sys, adg, cfg, wan, cm, wlRes, ustRes] = await Promise.all([
          api.ubus.call('system', 'board').catch(() => null),
          api.ubus.call('system', 'info').catch(() => null),
          api.ubus.call('openwrt.services', 'sys_overview').catch(() => null),
          api.ubus.call('adguard-overview', 'get').catch(() => null),
          api.ubus.call('luci.adguard_lan', 'getConfig').catch(() => null),
          api.ubus.call('network.interface', 'dump').catch(() => null),
          api.ubus.call('luci.clientmonitor', 'getClients', { period: 'current' }).catch(() => null),
          api.ubus.call('uci', 'get', { config: 'wireless' }).catch(() => null),
          api.ubus.call('uci', 'get', { config: 'usteer' }).catch(() => null)
        ]);
        state = { board, info, sys, adg, cfg, wan, cm, wl: wlRes?.values ?? wlRes ?? {}, usteer: ustRes?.values ?? ustRes ?? {}, error: '' };
        if (!modal) render();
      } catch (e) {
        state.error = String(e?.message || e);
      }
    };

    const runSave = async (fn, okMsg) => {
      busy = true;
      render();
      try {
        const res = await fn();
        if (res && res.success === false) {
          api.toast(res.error || 'Configuration failed');
        } else {
          api.toast(okMsg);
          modal = null;
          await load();
        }
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      } finally {
        busy = false;
        render();
      }
    };

    const onChange = (ev) => {
      if (ev.target.id === 'ov-adg-mode') {
        const isRemote = ev.target.value === 'remote';
        container.querySelectorAll('.ov-adg-rem').forEach((el) => { el.style.display = isRemote ? '' : 'none'; });
        container.querySelectorAll('.ov-adg-loc').forEach((el) => { el.style.display = isRemote ? 'none' : ''; });
        const dp = container.querySelector('#ov-adg-dnsport');
        if (dp && (!dp.value || dp.value === '53' || dp.value === '5353')) dp.value = isRemote ? '53' : '5353';
      }
    };

    const onClick = (ev) => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      if (btn.classList.contains('ov-refresh')) { load(); return; }
      if (btn.dataset.go) { api.navigate(btn.dataset.go); return; }
      if (btn.classList.contains('ov-open-adg')) { modal = 'adguard'; render(); return; }
      if (btn.classList.contains('ov-open-sqm')) { modal = 'sqm'; render(); return; }
      if (btn.classList.contains('ov-m-close')) { modal = null; render(); return; }
      if (btn.classList.contains('ov-adg-disable')) {
        runSave(() => api.ubus.call('luci.adguard_lan', 'saveConfig', { enabled: false, mode: state.cfg?.mode || 'local' }), 'AdGuard disabled. Standard ISP DNS active.');
        return;
      }
      if (btn.classList.contains('ov-adg-save')) {
        const mode = container.querySelector('#ov-adg-mode')?.value || 'local';
        const payload = {
          enabled: true,
          mode,
          dashboard_url: (container.querySelector('#ov-adg-url')?.value || '').trim(),
          dns_ip: (container.querySelector('#ov-adg-dnsip')?.value || '').trim(),
          web_port: Number(container.querySelector('#ov-adg-webport')?.value || 3000),
          dns_port: Number(container.querySelector('#ov-adg-dnsport')?.value || (mode === 'local' ? 5353 : 53)),
          wg_iface: container.querySelector('#ov-adg-wg')?.value || '',
          username: (container.querySelector('#ov-adg-user')?.value || '').trim(),
          password: container.querySelector('#ov-adg-pass')?.value || ''
        };
        runSave(() => api.ubus.call('luci.adguard_lan', 'saveConfig', payload), 'AdGuard Home configured!');
        return;
      }
      if (btn.classList.contains('ov-sqm-disable')) {
        runSave(() => api.ubus.call('luci.adguard_lan', 'setSqm', { enabled: false }), 'SQM QoS disabled.');
        return;
      }
      if (btn.classList.contains('ov-sqm-save')) {
        const downMbps = Number(container.querySelector('#ov-sqm-down')?.value || 100);
        const upMbps = Number(container.querySelector('#ov-sqm-up')?.value || 100);
        runSave(() => api.ubus.call('luci.adguard_lan', 'setSqm', {
          enabled: true,
          download_kbps: Math.round(downMbps * 1000),
          upload_kbps: Math.round(upMbps * 1000),
          overhead: 18
        }), `SQM CAKE active (${downMbps}/${upMbps} Mbps).`);
      }
    };

    container.addEventListener('change', onChange);
    container.addEventListener('click', onClick);
    render();
    load();
    timer = setInterval(load, 5000);
    return () => {
      disposed = true;
      if (timer) clearInterval(timer);
      container.removeEventListener('change', onChange);
      container.removeEventListener('click', onClick);
    };
  }
};
