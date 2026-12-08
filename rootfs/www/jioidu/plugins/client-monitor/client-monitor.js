// Jio Home OS Plugin: Client Monitor (hostapd ban + 20-clientmonitor-block.nft + auto-quarantine)
export default {
  id: 'client-monitor',
  title: 'Client Monitor',
  group: 'General',
  icon: 'i-clients',
  order: 80,
  commands: [
    { label: 'Client Monitor (Block & Quarantine)', run: () => { location.hash = 'client-monitor'; } }
  ],

  mount(container, api) {
    let alive = true;
    let state = { tab: 'devices', data: null, period: 'current', filter: 'active', sort: 'speed', search: '', busy: false, lastSample: {}, lastTs: Date.now() };
    let pollTimer = null;
    let embedCleanup = null;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const fmtBytes = (b) => {
      b = Number(b) || 0;
      if (b < 1024) return b + ' B';
      if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
      if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MB';
      return (b / 1073741824).toFixed(2) + ' GB';
    };

    const fmtSpeed = (bps) => {
      bps = Number(bps) || 0;
      if (bps <= 0) return '0 bps';
      const bits = bps * 8;
      if (bits < 1000) return bits.toFixed(0) + ' bps';
      if (bits < 1e6) return (bits / 1e3).toFixed(1) + ' Kbps';
      return (bits / 1e6).toFixed(2) + ' Mbps';
    };

    const computeRows = (clients, dtSec) => {
      const nextSample = {};
      const rows = (clients || []).map((c) => {
        const rx = Number(c.rx_bytes) || 0;
        const tx = Number(c.tx_bytes) || 0;
        const prev = state.lastSample[c.mac];
        let rxSpd = Number(c.rx_speed) || 0;
        let txSpd = Number(c.tx_speed) || 0;
        if (!rxSpd && !txSpd && prev && dtSec > 0.2) {
          rxSpd = Math.max(0, (rx - prev.rx) / dtSec);
          txSpd = Math.max(0, (tx - prev.tx) / dtSec);
        }
        nextSample[c.mac] = { rx, tx };
        return { ...c, rx_bytes: rx, tx_bytes: tx, rx_speed: rxSpd, tx_speed: txSpd };
      });
      state.lastSample = nextSample;
      return rows;
    };

    const render = () => {
      const tabBar = `
        <div class="seg" style="margin-bottom:16px">
          <button type="button" class="${state.tab === 'devices' ? 'active' : ''}" data-cm-tab="devices">Devices &amp; Protection</button>
          <button type="button" class="${state.tab === 'dhcp' ? 'active' : ''}" data-cm-tab="dhcp">Fixed IP &amp; Wake</button>
          <button type="button" class="${state.tab === 'usage' ? 'active' : ''}" data-cm-tab="usage">Usage History</button>
          <button type="button" class="${state.tab === 'schedule' ? 'active' : ''}" data-cm-tab="schedule">Blocked Days &amp; Hours</button>
        </div>`;

      if (state.tab !== 'devices') {
        if (embedCleanup) { try { embedCleanup(); } catch {} embedCleanup = null; }
        const subDesc = state.tab === 'dhcp'
          ? 'Reserve static DHCP IP addresses, toggle firewall internet blocks, or send Wake-on-LAN.'
          : (state.tab === 'usage'
            ? 'Daily & monthly router usage and per-device traffic totals.'
            : 'Schedule allowed hours and blocked days per device using firewall rules.');
        container.innerHTML = `
          <div class="page-head">
            <div>
              <div class="breadcrumb">General · Client Monitor</div>
              <h1>Client Monitor</h1>
              <p>${subDesc}</p>
            </div>
          </div>
          ${tabBar}
          <div class="cm-embed-slot ut-embed"></div>`;
        const slot = container.querySelector('.cm-embed-slot');
        const viewKey = state.tab === 'dhcp' ? 'devices' : (state.tab === 'usage' ? 'usage' : 'parental');
        if (slot && window.__ut?.mount) {
          embedCleanup = window.__ut.mount(viewKey, slot);
        }
        return;
      }

      if (embedCleanup) { try { embedCleanup(); } catch {} embedCleanup = null; }

      const d = state.data;
      if (!d) {
        container.innerHTML = `
          <div class="page-head"><div>
            <div class="breadcrumb">General · Client Monitor</div>
            <h1>Client Monitor</h1>
            <p>Loading connected clients, live speeds, and firewall/hostapd block rules…</p>
          </div></div>
          ${tabBar}`;
        return;
      }

      const rawClients = Array.isArray(d.clients) ? d.clients : [];
      const dtSec = Math.max(1, (Date.now() - state.lastTs) / 1000);
      const rows = computeRows(rawClients, dtSec);
      const autoQuar = (d.auto_quarantine === true || d.auto_quarantine === 'true' || d.auto_quarantine === 1);
      const onlineCnt = rows.filter((c) => c.online).length;
      const blockedCnt = rows.filter((c) => c.blocked).length;
      const quarCnt = rows.filter((c) => c.quarantined).length;
      const totRxSpd = rows.reduce((a, c) => a + (c.online ? c.rx_speed : 0), 0);
      const totTxSpd = rows.reduce((a, c) => a + (c.online ? c.tx_speed : 0), 0);
      const totBytes = rows.reduce((a, c) => a + c.rx_bytes + c.tx_bytes, 0);

      const ipNum = (ip) => {
        const parts = String(ip || '').split('.');
        if (parts.length !== 4) return 0xffffffff;
        return parts.reduce((acc, p) => ((acc << 8) | ((parseInt(p, 10) || 0) & 255)) >>> 0, 0);
      };

      const q = state.search.trim().toLowerCase();
      const filtered = rows.filter((c) => {
        if (state.filter === 'active' && !c.online) return false;
        if (state.filter === 'blocked' && !c.blocked && !c.quarantined) return false;
        if (q) {
          const hay = `${c.hostname || ''} ${c.ip || ''} ${c.mac || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      }).sort((a, b) => {
        if (a.quarantined !== b.quarantined) return a.quarantined ? -1 : 1;
        if (a.blocked !== b.blocked) return a.blocked ? -1 : 1;
        if (a.online !== b.online) return a.online ? -1 : 1;
        if (state.sort === 'total') {
          return (b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes);
        }
        if (state.sort === 'name') {
          return String(a.hostname || a.mac || '').localeCompare(String(b.hostname || b.mac || ''), undefined, { sensitivity: 'base' });
        }
        if (state.sort === 'ip') {
          return ipNum(a.ip) - ipNum(b.ip);
        }
        const spdDiff = (b.rx_speed + b.tx_speed) - (a.rx_speed + a.tx_speed);
        return spdDiff !== 0 ? spdDiff : ((b.rx_bytes + b.tx_bytes) - (a.rx_bytes + a.tx_bytes));
      });

      container.innerHTML = `
        <style>
          .cm-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:14px;margin-bottom:16px}
          .cm-tile{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius-sm);padding:14px 16px}
          .cm-k{font-size:11px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);font-weight:700}
          .cm-v{font-size:18px;font-weight:700;margin:4px 0;color:var(--ink)}
          .cm-m{font-size:12px;color:var(--muted)}
          .cm-quar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;margin-bottom:16px;border-left:4px solid var(--accent)}
          .cm-bar{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;margin-bottom:14px;align-items:center}
          .cm-grp{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
          .cm-badge{display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:600;border:1px solid var(--line)}
          .cm-badge.good{background:rgba(23,178,106,.14);color:var(--good);border-color:rgba(23,178,106,.35)}
          .cm-badge.crit{background:rgba(240,68,56,.14);color:var(--crit);border-color:rgba(240,68,56,.35)}
          .cm-badge.warn{background:rgba(247,144,9,.14);color:var(--warn);border-color:rgba(247,144,9,.35)}
          .cm-badge.muted{background:var(--panel-2);color:var(--muted)}
          .cm-btn-sm{padding:6px 11px;font-size:12px;border-radius:8px}
          .cm-btn-danger{border-color:rgba(240,68,56,.45);color:var(--crit)}
          .cm-btn-ok{border-color:rgba(23,178,106,.45);color:var(--good)}
          .cm-actions{display:inline-flex;align-items:center;justify-content:flex-end;gap:6px}
          .cm-ico-btn{width:30px;height:28px;padding:0;border-radius:8px;display:inline-grid;place-items:center;gap:6px;cursor:pointer;transition:background .15s,border-color .15s,color .15s}
          .cm-ico-btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
          .cm-ico-block{color:#dc2626;background:rgba(220,38,38,0.08);border:1px solid rgba(220,38,38,0.30)}
          .cm-ico-block:hover{background:rgba(220,38,38,0.16);border-color:#dc2626}
          [data-theme="dark"] .cm-ico-block{color:#f87171;background:rgba(248,113,113,0.12);border:1px solid rgba(248,113,113,0.32)}
          [data-theme="dark"] .cm-ico-block:hover{background:rgba(248,113,113,0.22);border-color:#f87171}
          .cm-ico-unblock{color:#059669;background:rgba(5,150,105,0.09);border:1px solid rgba(5,150,105,0.32)}
          .cm-ico-unblock:hover{background:rgba(5,150,105,0.17);border-color:#059669}
          [data-theme="dark"] .cm-ico-unblock{color:#34d399;background:rgba(52,211,153,0.12);border:1px solid rgba(52,211,153,0.32)}
          [data-theme="dark"] .cm-ico-unblock:hover{background:rgba(52,211,153,0.22);border-color:#34d399}
          .cm-ico-wake{color:#068fa4;background:rgba(6,143,164,0.09);border:1px solid rgba(6,143,164,0.30)}
          .cm-ico-wake:hover{background:rgba(6,143,164,0.18);border-color:#068fa4}
          [data-theme="dark"] .cm-ico-wake{color:#22dce8;background:rgba(34,220,232,0.12);border:1px solid rgba(34,220,232,0.32)}
          [data-theme="dark"] .cm-ico-wake:hover{background:rgba(34,220,232,0.22);border-color:#22dce8}
          .cm-ico-rename{color:#1f3a57;background:rgba(60,125,190,0.07);border:1px solid rgba(60,125,190,0.28)}
          .cm-ico-rename:hover{color:#0b2a5c;background:rgba(60,125,190,0.15);border-color:#0e8fd0}
          [data-theme="dark"] .cm-ico-rename{color:#d8edf9;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.16)}
          [data-theme="dark"] .cm-ico-rename:hover{color:#ffffff;background:rgba(47,208,224,0.14);border-color:#2fd0e0}
          .cm-wrap{overflow-x:auto}
          .cm-in{background:var(--panel-2);border:1px solid var(--line);border-radius:8px;padding:7px 11px;color:var(--ink);font-size:13px}
        </style>
        <div class="page-head">
          <div>
            <div class="breadcrumb">General · Client Monitor</div>
            <h1>Client Monitor</h1>
            <p>Two-tier hardware protection: <code>hostapd</code> Wi-Fi association bans + <code>20-clientmonitor-block.nft</code> firewall drops + automatic new-device quarantine.</p>
          </div>
          <div class="cm-grp">
            <button type="button" class="btn cm-reset-all" ${state.busy ? 'disabled' : ''}>Reset Counters</button>
            <button type="button" class="btn primary cm-apply" ${state.busy ? 'disabled' : ''}>Save &amp; Apply</button>
          </div>
        </div>
        ${tabBar}

        <div class="panel cm-quar">
          <div>
            <div style="font-weight:700;margin-bottom:4px">Auto-Quarantine for New Devices
              <span class="cm-badge ${autoQuar ? 'good' : 'muted'}" style="margin-left:8px">${autoQuar ? 'Enabled' : 'Disabled'}</span>
            </div>
            <div class="cm-m">${autoQuar ? 'New unknown devices or randomized MACs get 0 Kbps access until you click Approve.' : 'Currently off — new devices can access the network immediately.'}</div>
          </div>
          <button type="button" class="btn ${autoQuar ? 'cm-btn-danger' : 'primary'} cm-quar-toggle" data-target="${autoQuar ? 'false' : 'true'}" ${state.busy ? 'disabled' : ''}>
            ${autoQuar ? 'Disable Quarantine' : 'Enable Quarantine'}
          </button>
        </div>

        <div class="cm-tiles">
          <div class="cm-tile"><div class="cm-k">Online Clients</div><div class="cm-v">${onlineCnt} / ${rows.length}</div><div class="cm-m">Active / Known</div></div>
          <div class="cm-tile"><div class="cm-k">Live Speed</div><div class="cm-v">↓ ${fmtSpeed(totRxSpd)}</div><div class="cm-m">↑ ${fmtSpeed(totTxSpd)}</div></div>
          <div class="cm-tile"><div class="cm-k">Total Usage</div><div class="cm-v">${fmtBytes(totBytes)}</div><div class="cm-m">${esc(d.period_label || 'Current Session')}</div></div>
          <div class="cm-tile"><div class="cm-k">Blocked / Quarantined</div><div class="cm-v" style="color:${(blockedCnt + quarCnt) > 0 ? 'var(--crit)' : 'var(--ink)'}">${blockedCnt} · ${quarCnt}</div><div class="cm-m">Hardware + nftables</div></div>
        </div>

        <div class="panel">
          <div class="panel-h">
            <h2>Devices (${filtered.length})</h2>
            <div class="cm-grp" style="margin-left:auto">
              <button type="button" class="btn cm-btn-sm ${state.filter === 'active' ? 'primary' : ''}" data-filter="active">Online (${onlineCnt})</button>
              <button type="button" class="btn cm-btn-sm ${state.filter === 'all' ? 'primary' : ''}" data-filter="all">All (${rows.length})</button>
              <button type="button" class="btn cm-btn-sm ${state.filter === 'blocked' ? 'primary' : ''}" data-filter="blocked">Blocked (${blockedCnt + quarCnt})</button>
            </div>
          </div>
          <div class="panel-b">
            <div class="cm-bar">
              <input type="text" class="cm-in cm-search" placeholder="Filter by name, IP, or MAC…" value="${esc(state.search)}" style="min-width:240px;flex:1;max-width:360px" />
              <div class="cm-grp">
                <select class="cm-in cm-sort" aria-label="Sort devices">
                  <option value="speed" ${state.sort === 'speed' ? 'selected' : ''}>Sort: live speed (high to low)</option>
                  <option value="total" ${state.sort === 'total' ? 'selected' : ''}>Sort: total used</option>
                  <option value="name" ${state.sort === 'name' ? 'selected' : ''}>Sort: name</option>
                  <option value="ip" ${state.sort === 'ip' ? 'selected' : ''}>Sort: IP address</option>
                </select>
                <select class="cm-in cm-period" aria-label="Traffic window">
                  <option value="current" ${state.period === 'current' ? 'selected' : ''}>Current Session</option>
                  <option value="7d" ${state.period === '7d' ? 'selected' : ''}>Last 7 Days</option>
                  <option value="15d" ${state.period === '15d' ? 'selected' : ''}>Last 15 Days</option>
                  <option value="1m" ${state.period === '1m' ? 'selected' : ''}>Last 1 Month</option>
                  <option value="6m" ${state.period === '6m' ? 'selected' : ''}>Last 6 Months</option>
                </select>
                <button type="button" class="btn cm-btn-sm cm-refresh">Refresh</button>
              </div>
            </div>
            <div class="cm-wrap">
              <table class="clients">
                <thead>
                  <tr>
                    <th>Device</th>
                    <th>Network</th>
                    <th>Live Speed</th>
                    <th>Total Used</th>
                    <th>Status</th>
                    <th style="text-align:right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.length === 0 ? `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:24px">No devices match this filter.</td></tr>` : filtered.map((c) => {
                    const statusBadge = c.quarantined ? `<span class="cm-badge warn">Quarantined</span>`
                      : c.blocked ? `<span class="cm-badge crit">Blocked</span>`
                      : c.online ? `<span class="cm-badge good">Online</span>`
                      : `<span class="cm-badge muted">Offline</span>`;
                    return `
                    <tr>
                      <td>
                        <div style="font-weight:600">${esc(c.hostname || 'Unknown Device')}</div>
                        <div class="cm-m">${esc(c.conn_type || c.interface || 'LAN')}</div>
                      </td>
                      <td class="mono"><div>${esc(c.ip || '-')}</div><div class="cm-m">${esc(c.mac)}</div></td>
                      <td class="mono"><div>↓ ${fmtSpeed(c.rx_speed)}</div><div class="cm-m">↑ ${fmtSpeed(c.tx_speed)}</div></td>
                      <td class="mono"><div>↓ ${fmtBytes(c.rx_bytes)}</div><div class="cm-m">↑ ${fmtBytes(c.tx_bytes)}</div></td>
                      <td>${statusBadge}</td>
                      <td style="text-align:right;white-space:nowrap">
                        <div class="cm-actions">
                          ${c.quarantined ? `<button type="button" class="btn cm-btn-sm primary cm-approve" data-mac="${esc(c.mac)}" data-name="${esc(c.hostname || '')}" data-ip="${esc(c.ip || '')}">Approve</button>` : ''}
                          <button type="button" class="cm-ico-btn ${c.blocked ? 'cm-ico-unblock' : 'cm-ico-block'} cm-block"
                            title="${c.blocked ? 'Unblock device' : 'Block device'}" aria-label="${c.blocked ? 'Unblock device' : 'Block device'}"
                            data-mac="${esc(c.mac)}" data-name="${esc(c.hostname || '')}" data-ip="${esc(c.ip || '')}" data-state="${c.blocked ? 'unblock' : 'block'}">
                            ${c.blocked
                              ? '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
                              : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="5.6" y1="5.6" x2="18.4" y2="18.4"/></svg>'}
                          </button>
                          <button type="button" class="cm-ico-btn cm-ico-wake cm-wake"
                            title="Wake on LAN" aria-label="Wake on LAN"
                            data-mac="${esc(c.mac)}" data-name="${esc(c.hostname || '')}">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v9"/><path d="M18.36 6.64a9 9 0 1 1-12.73 0"/></svg>
                          </button>
                          <button type="button" class="cm-ico-btn cm-ico-rename cm-rename"
                            title="Rename device" aria-label="Rename device"
                            data-mac="${esc(c.mac)}" data-name="${esc(c.hostname || '')}" data-ip="${esc(c.ip || '')}">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                          </button>
                        </div>
                      </td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>`;
    };

    const load = async () => {
      if (!alive || state.tab !== 'devices') return;
      try {
        const res = await api.ubus.call('luci.clientmonitor', 'getClients', { period: state.period });
        if (!alive || state.tab !== 'devices') return;
        state.data = res;
        // Keep focus & open dropdowns uninterrupted during background polling
        const active = document.activeElement;
        if (!active || (!active.classList.contains('cm-search') && !active.classList.contains('cm-sort') && !active.classList.contains('cm-period'))) render();
        state.lastTs = Date.now();
      } catch (e) {
        if (alive && !state.data) api.toast('Failed to load Client Monitor: ' + (e && e.message ? e.message : e));
      }
    };

    const runAction = async (fn, msg) => {
      if (!alive) return;
      state.busy = true;
      try {
        await fn();
        if (alive && msg) api.toast(msg);
      } catch (e) {
        if (alive) api.toast('Error: ' + (e && e.message ? e.message : e));
      } finally {
        state.busy = false;
        if (alive) {
          await load();
          if (alive) render();
        }
      }
    };

    const onClick = (ev) => {
      const tb = ev.target.closest('button[data-cm-tab]');
      if (tb) {
        state.tab = tb.dataset.cmTab;
        render();
        if (state.tab === 'devices') load();
        return;
      }
      const b = ev.target.closest('button');
      if (!b || state.busy) return;
      if (b.dataset.filter) { state.filter = b.dataset.filter; render(); return; }
      if (b.classList.contains('cm-refresh')) { load().then(render); return; }
      if (b.classList.contains('cm-apply')) {
        runAction(() => api.ubus.call('luci.clientmonitor', 'applyRules', {}), 'Client Monitor firewall, hostapd bans, and quarantine rules applied.');
        return;
      }
      if (b.classList.contains('cm-reset-all')) {
        runAction(() => api.ubus.call('luci.clientmonitor', 'resetData', { mac: 'all' }), 'Session usage counters reset.');
        return;
      }
      if (b.classList.contains('cm-quar-toggle')) {
        const val = b.dataset.target;
        runAction(() => api.ubus.call('luci.clientmonitor', 'setSetting', { key: 'auto_quarantine', val }), `Auto-quarantine ${val === 'true' ? 'enabled' : 'disabled'}.`);
        return;
      }
      if (b.classList.contains('cm-approve')) {
        const { mac, name, ip } = b.dataset;
        runAction(() => api.ubus.call('luci.clientmonitor', 'approveClient', { mac, name, ip }), `Approved ${name || mac}.`);
        return;
      }
      if (b.classList.contains('cm-block')) {
        const { mac, name, ip, state: st } = b.dataset;
        runAction(() => api.ubus.call('luci.clientmonitor', 'toggleBlock', { mac, name, ip, state: st }), `${st === 'block' ? 'Blocked' : 'Unblocked'} ${name || mac}.`);
        return;
      }
      if (b.classList.contains('cm-wake')) {
        const { mac, name } = b.dataset;
        runAction(() => api.ubus.call('openwrt.services', 'wol_wake', { mac, iface: 'br-lan' }), `Wake packet sent to ${name || mac}.`);
        return;
      }
      if (b.classList.contains('cm-rename')) {
        const { mac, name, ip } = b.dataset;
        const next = window.prompt('Enter device name:', name || '');
        if (next && next.trim()) {
          runAction(() => api.ubus.call('luci.clientmonitor', 'setName', { mac, name: next.trim(), ip }), 'Device renamed.');
        }
      }
    };

    const onInput = (ev) => {
      if (ev.target.classList.contains('cm-search')) {
        state.search = ev.target.value;
        const pos = ev.target.selectionStart;
        render();
        const inp = container.querySelector('.cm-search');
        if (inp) { inp.focus(); inp.setSelectionRange(pos, pos); }
      }
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('cm-sort')) {
        state.sort = ev.target.value;
        render();
        return;
      }
      if (ev.target.classList.contains('cm-period')) {
        state.period = ev.target.value;
        load().then(render);
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('input', onInput);
    container.addEventListener('change', onChange);
    render();
    load();
    pollTimer = setInterval(load, 3000);

    return () => {
      alive = false;
      if (pollTimer) clearInterval(pollTimer);
      if (embedCleanup) { try { embedCleanup(); } catch {} }
      container.removeEventListener('click', onClick);
      container.removeEventListener('input', onInput);
      container.removeEventListener('change', onChange);
    };
  }
};
