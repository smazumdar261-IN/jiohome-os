// Jio Home OS Plugin: AdGuard LAN Control (Dynamic Local/VPS AdGuard + Per-Device DNS Routing + Instant ISP Failover)
export default {
  id: 'adguard-lan',
  title: 'AdGuard LAN',
  group: 'SECURITY & VPN',
  icon: 'jio-nav-adguard-lan',
  order: 85,
  commands: [
    { label: 'AdGuard LAN Control (Per-Device DNS)', run: (api) => api.navigate('adguard-lan') }
  ],

  mount(container, api) {
    let alive = true;
    let state = { data: null, cfg: null, filter: 'all', selected: {}, busy: false, modalOpen: false };

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const openModal = async () => {
      try {
        state.cfg = await api.ubus.call('luci.adguard_lan', 'getConfig', {});
      } catch {
        state.cfg = state.cfg || { enabled: false, mode: 'local', web_port: 3000, dns_port: 5353, lan_ip: state.data?.lan_ip || '192.168.1.1', wg_ifaces: [] };
      }
      state.modalOpen = true;
      render();
    };

    const renderModal = () => {
      if (!state.modalOpen) return '';
      const c = state.cfg || {};
      const lanIp = c.lan_ip || state.data?.lan_ip || '192.168.1.1';
      const mode = c.mode === 'remote' ? 'remote' : 'local';
      const wgList = Array.isArray(c.wg_ifaces) ? c.wg_ifaces : [];
      return `
        <div class="agl-backdrop">
          <div class="agl-modal panel">
            <div class="panel-h">
              <h2>Configure AdGuard Home</h2>
              <button type="button" class="btn agl-btn-sm agl-modal-close" style="margin-left:auto">Close</button>
            </div>
            <div class="panel-b">
              <p class="hint" style="margin-top:0">Run AdGuard Home directly on this router or connect a remote/VPS AdGuard instance. If AdGuard or WireGuard drops, DNS fails over to your ISP DNS within ~1 second without looping.</p>
              <div class="agl-form">
                <div class="agl-row">
                  <label>Deployment Mode</label>
                  <select id="agl-m-mode">
                    <option value="local" ${mode === 'local' ? 'selected' : ''}>Local on This Router (${esc(lanIp)})</option>
                    <option value="remote" ${mode === 'remote' ? 'selected' : ''}>Remote / VPS (WireGuard or IP)</option>
                  </select>
                </div>
                <div class="agl-row agl-remote-only" style="${mode === 'remote' ? '' : 'display:none'}">
                  <label>AdGuard Dashboard URL</label>
                  <input id="agl-m-url" type="text" value="${esc(c.mode === 'remote' ? (c.dashboard_url || '') : '')}" placeholder="http://10.8.0.1:3000" />
                </div>
                <div class="agl-row agl-remote-only" style="${mode === 'remote' ? '' : 'display:none'}">
                  <label>AdGuard DNS IP</label>
                  <input id="agl-m-dnsip" type="text" class="mono" value="${esc(c.mode === 'remote' ? (c.dns_ip || '') : '')}" placeholder="10.8.0.1" />
                </div>
                <div class="agl-row agl-local-only" style="${mode === 'local' ? '' : 'display:none'}">
                  <label>Local Web Port</label>
                  <input id="agl-m-webport" type="number" value="${esc(c.web_port || 3000)}" placeholder="3000" />
                  <div class="hint">Dashboard link will open <span class="mono">http://${esc(lanIp)}:&lt;port&gt;</span></div>
                </div>
                <div class="agl-row">
                  <label>AdGuard DNS Port</label>
                  <input id="agl-m-dnsport" type="number" value="${esc(c.dns_port || (mode === 'local' ? 5353 : 53))}" placeholder="${mode === 'local' ? '5353' : '53'}" />
                  <div class="hint">${mode === 'local' ? 'Use 5353 on the router so dnsmasq on port 53 can fail over to ISP DNS cleanly.' : 'Usually 53 over WireGuard.'}</div>
                </div>
                <div class="agl-row agl-remote-only" style="${mode === 'remote' ? '' : 'display:none'}">
                  <label>WireGuard Interface (Optional)</label>
                  <select id="agl-m-wg">
                    <option value="">None / Direct IP</option>
                    ${wgList.map((w) => `<option value="${esc(w.id)}" ${c.wg_iface === w.id ? 'selected' : ''}>${esc(w.id)}</option>`).join('')}
                  </select>
                </div>
                <div class="agl-row">
                  <label>AdGuard Username (Optional)</label>
                  <input id="agl-m-user" type="text" value="${esc(c.username || '')}" placeholder="admin" />
                </div>
                <div class="agl-row">
                  <label>AdGuard Password (Optional)</label>
                  <input id="agl-m-pass" type="password" value="" placeholder="${c.has_password ? 'Saved (leave blank to keep)' : 'Leave empty if no auth'}" />
                </div>
              </div>
              <div class="agl-bar" style="margin-top:16px;margin-bottom:0">
                ${c.enabled ? `<button type="button" class="btn agl-btn-danger agl-modal-disable" ${state.busy ? 'disabled' : ''}>Disable AdGuard</button>` : '<span></span>'}
                <div class="agl-grp">
                  <button type="button" class="btn agl-modal-close">Cancel</button>
                  <button type="button" class="btn primary agl-modal-save" ${state.busy ? 'disabled' : ''}>Save &amp; Enable</button>
                </div>
              </div>
            </div>
          </div>
        </div>`;
    };

    const render = () => {
      if (!alive) return;
      const d = state.data;
      if (!d) {
        container.innerHTML = `
          <div class="page-head"><div>
            <div class="breadcrumb">Security &amp; VPN · AdGuard LAN</div>
            <h1>AdGuard LAN Control</h1>
            <p>Loading AdGuard configuration, DNS failover status, and LAN devices…</p>
          </div></div>`;
        return;
      }

      const devices = Array.isArray(d.devices) ? d.devices : [];
      const onlineCount = devices.filter((x) => x.online).length;
      const enabledCount = devices.filter((x) => x.adguard_enabled).length;
      const visible = devices.filter((x) => {
        if (state.filter === 'online') return x.online;
        if (state.filter === 'enabled') return x.adguard_enabled;
        return true;
      });
      const configured = !!d.configured;
      const modeLabel = d.mode === 'local' ? 'Local Router' : (d.wg_iface ? `WireGuard (${d.wg_iface})` : 'Remote IP');

      container.innerHTML = `
        <style>
          .agl-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px;margin-bottom:18px}
          .agl-tile{background:var(--panel);border:1px solid var(--line);border-radius:var(--radius-sm);padding:14px 16px}
          .agl-k{font-size:11px;text-transform:uppercase;letter-spacing:.7px;color:var(--muted);font-weight:700}
          .agl-v{font-size:18px;font-weight:700;margin:4px 0;color:var(--ink)}
          .agl-v.good{color:var(--good)}.agl-v.crit{color:var(--crit)}.agl-v.warn{color:var(--warn)}
          .agl-m{font-size:12px;color:var(--muted)}
          .agl-bar{display:flex;flex-wrap:wrap;justify-content:space-between;gap:10px;margin-bottom:14px}
          .agl-grp{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
          .agl-badge{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font-size:11.5px;font-weight:600;border:1px solid var(--line)}
          .agl-badge.good{background:rgba(23,178,106,.14);color:var(--good);border-color:rgba(23,178,106,.35)}
          .agl-badge.accent{background:var(--accent-soft);color:var(--accent);border-color:var(--accent)}
          .agl-badge.warn{background:rgba(247,144,9,.14);color:var(--warn);border-color:rgba(247,144,9,.35)}
          .agl-badge.muted{background:var(--panel-2);color:var(--muted)}
          .agl-btn-sm{padding:6px 12px;font-size:12px;border-radius:8px}
          .agl-btn-danger{border-color:rgba(240,68,56,.45);color:var(--crit)}
          .agl-wrap{overflow-x:auto}
          .agl-backdrop{position:fixed;inset:0;z-index:80;background:rgba(6,16,24,.58);display:flex;align-items:center;justify-content:center;padding:16px}
          .agl-modal{width:min(540px,100%);max-height:92vh;overflow-y:auto;margin:0}
          .agl-form{display:grid;gap:12px}
          .agl-row label{display:block;font-size:12.5px;font-weight:600;margin-bottom:4px;color:var(--ink)}
          .agl-row input,.agl-row select{width:100%}
        </style>
        <div class="page-head">
          <div>
            <div class="breadcrumb">Security &amp; VPN · AdGuard LAN</div>
            <h1>AdGuard LAN Control</h1>
            <p>${configured
              ? `Choose which LAN devices route DNS through AdGuard (${esc(d.dns_ip)}:${esc(d.dns_port)}). Disabled devices bypass AdGuard directly via ISP DNS.`
              : 'Configure local or remote/VPS AdGuard Home to enable live dashboard stats and per-device DNS filtering with automatic ISP fallback.'}</p>
          </div>
          <div class="agl-grp">
            <button type="button" class="btn agl-open-cfg" ${state.busy ? 'disabled' : ''}>Configure AdGuard</button>
            ${configured ? `<button type="button" class="btn primary agl-save" ${state.busy ? 'disabled' : ''}>Save &amp; Apply</button>` : ''}
          </div>
        </div>

        <div class="agl-tiles">
          <div class="agl-tile">
            <div class="agl-k">AdGuard Mode</div>
            <div class="agl-v ${!configured ? 'warn' : (d.wg_up ? 'good' : 'crit')}">${!configured ? 'Not Configured' : (d.wg_up ? 'Ready' : 'Link Down')}</div>
            <div class="agl-m">${configured ? `${esc(modeLabel)}${d.handshake_age_sec != null ? ` · Handshake ${d.handshake_age_sec}s ago` : ''}` : 'Click Configure AdGuard to connect'}</div>
          </div>
          <div class="agl-tile">
            <div class="agl-k">AdGuard DNS</div>
            <div class="agl-v ${!configured ? 'warn' : (d.adguard_dns_ok ? 'good' : 'crit')}">${!configured ? 'Inactive' : (d.adguard_dns_ok ? 'Healthy' : 'Unreachable')}</div>
            <div class="agl-m">${!configured ? 'Using standard ISP DNS' : (d.router_using_adguard ? `Active (${esc(d.dns_ip)}:${esc(d.dns_port)})` : 'ISP DNS failover active')}</div>
          </div>
          <div class="agl-tile">
            <div class="agl-k">ISP / Direct DNS</div>
            <div class="agl-v mono">${esc(d.ont_dns || 'Auto')}</div>
            <div class="agl-m">Instant failover &amp; bypassed devices</div>
          </div>
          <div class="agl-tile">
            <div class="agl-k">LAN Devices</div>
            <div class="agl-v">${enabledCount} / ${onlineCount}</div>
            <div class="agl-m">AdGuard Enabled / Online Now</div>
          </div>
        </div>

        ${!configured ? `
          <div class="panel">
            <div class="panel-b" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px">
              <div>
                <h2 style="margin:0 0 4px;font-size:16px">AdGuard Home is not configured yet</h2>
                <p class="hint" style="margin:0">Connect either a local AdGuard Home running on this router (<span class="mono">http://${esc(d.lan_ip)}:3000</span>) or a remote VPS instance over WireGuard. Your ISP DNS continues working normally until enabled.</p>
              </div>
              <button type="button" class="btn primary agl-open-cfg">Configure AdGuard Home</button>
            </div>
          </div>
        ` : `
          <div class="panel">
            <div class="panel-h">
              <h2>LAN Devices (${visible.length})</h2>
              <div class="agl-grp" style="margin-left:auto">
                <button type="button" class="btn agl-btn-sm ${state.filter === 'all' ? 'primary' : ''}" data-filter="all">All (${devices.length})</button>
                <button type="button" class="btn agl-btn-sm ${state.filter === 'online' ? 'primary' : ''}" data-filter="online">Online (${onlineCount})</button>
                <button type="button" class="btn agl-btn-sm ${state.filter === 'enabled' ? 'primary' : ''}" data-filter="enabled">Enabled (${enabledCount})</button>
              </div>
            </div>
            <div class="panel-b">
              <div class="agl-bar">
                <div class="agl-grp">
                  <button type="button" class="btn agl-btn-sm agl-mark-online" ${state.busy ? 'disabled' : ''}>Mark All Online</button>
                  <button type="button" class="btn agl-btn-sm primary agl-enable-marked" ${state.busy ? 'disabled' : ''}>Enable Marked (Bind Static + AdGuard)</button>
                  <button type="button" class="btn agl-btn-sm agl-btn-danger agl-disable-all" ${state.busy ? 'disabled' : ''}>Disable All</button>
                </div>
                <button type="button" class="btn agl-btn-sm agl-refresh" ${state.busy ? 'disabled' : ''}>Refresh</button>
              </div>
              <div class="agl-wrap">
                <table class="clients">
                  <thead>
                    <tr>
                      <th>Mark</th>
                      <th>State</th>
                      <th>Device</th>
                      <th>IP / MAC</th>
                      <th>DHCP Lease</th>
                      <th>DNS Route</th>
                      <th style="text-align:right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${visible.length === 0 ? `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:24px">No matching LAN devices found.</td></tr>` : visible.map((dev) => `
                      <tr>
                        <td><input type="checkbox" class="agl-chk" data-mac="${esc(dev.mac)}" ${state.selected[dev.mac] ? 'checked' : ''} ${!dev.ip ? 'disabled' : ''} /></td>
                        <td><span class="agl-badge ${dev.online ? 'good' : 'muted'}">${dev.online ? 'Online' : 'Offline'}</span></td>
                        <td><div style="font-weight:600">${esc(dev.hostname || 'Unknown Device')}</div><div class="agl-m">${esc(dev.conn_type || 'LAN')}</div></td>
                        <td class="mono"><div>${esc(dev.ip || '-')}</div><div class="agl-m">${esc(dev.mac)}</div></td>
                        <td><span class="agl-badge ${dev.is_static ? 'accent' : 'warn'}">${dev.is_static ? 'Static Bound' : 'Dynamic'}</span></td>
                        <td><span class="agl-badge ${dev.adguard_enabled ? 'good' : 'muted'}">${dev.adguard_enabled ? 'AdGuard DNS' : 'ISP / Direct'}</span></td>
                        <td style="text-align:right">
                          <button type="button" class="btn agl-btn-sm ${dev.adguard_enabled ? 'agl-btn-danger' : 'primary'} agl-toggle"
                            data-mac="${esc(dev.mac)}" data-ip="${esc(dev.ip || '')}" data-name="${esc(dev.hostname || '')}" data-enable="${dev.adguard_enabled ? '0' : '1'}" ${state.busy ? 'disabled' : ''}>
                            ${dev.adguard_enabled ? 'Disable' : 'Enable'}
                          </button>
                        </td>
                      </tr>`).join('')}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        `}
        ${renderModal()}`;
    };

    const load = async () => {
      try {
        state.data = await api.ubus.call('luci.adguard_lan', 'getStatus', {});
        if (!state.modalOpen) render();
      } catch (e) {
        api.toast('Failed to load AdGuard LAN status: ' + (e?.message || e));
      }
    };

    const runAction = async (fn, msg) => {
      state.busy = true;
      render();
      try {
        const res = await fn();
        if (res && res.success === false) {
          api.toast(res.error || 'Action failed');
        } else if (msg) {
          api.toast(msg);
        }
        await load();
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      } finally {
        state.busy = false;
        render();
      }
    };

    const onChange = (ev) => {
      if (ev.target.id === 'agl-m-mode') {
        const isRemote = ev.target.value === 'remote';
        container.querySelectorAll('.agl-remote-only').forEach((el) => { el.style.display = isRemote ? '' : 'none'; });
        container.querySelectorAll('.agl-local-only').forEach((el) => { el.style.display = isRemote ? 'none' : ''; });
        const dp = container.querySelector('#agl-m-dnsport');
        if (dp && (!dp.value || dp.value === '53' || dp.value === '5353')) dp.value = isRemote ? '53' : '5353';
        return;
      }
      const chk = ev.target.closest('.agl-chk');
      if (chk) state.selected[chk.dataset.mac] = chk.checked;
    };

    const onClick = (ev) => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      if (btn.classList.contains('agl-open-cfg')) { openModal(); return; }
      if (btn.classList.contains('agl-modal-close')) { state.modalOpen = false; render(); return; }
      if (btn.classList.contains('agl-modal-disable')) {
        state.modalOpen = false;
        runAction(() => api.ubus.call('luci.adguard_lan', 'saveConfig', { enabled: false, mode: state.cfg?.mode || 'local' }), 'AdGuard disabled. Standard ISP DNS restored.');
        return;
      }
      if (btn.classList.contains('agl-modal-save')) {
        const mode = container.querySelector('#agl-m-mode')?.value || 'local';
        const payload = {
          enabled: true,
          mode,
          dashboard_url: (container.querySelector('#agl-m-url')?.value || '').trim(),
          dns_ip: (container.querySelector('#agl-m-dnsip')?.value || '').trim(),
          web_port: Number(container.querySelector('#agl-m-webport')?.value || 3000),
          dns_port: Number(container.querySelector('#agl-m-dnsport')?.value || (mode === 'local' ? 5353 : 53)),
          wg_iface: container.querySelector('#agl-m-wg')?.value || '',
          username: (container.querySelector('#agl-m-user')?.value || '').trim(),
          password: container.querySelector('#agl-m-pass')?.value || ''
        };
        state.modalOpen = false;
        runAction(() => api.ubus.call('luci.adguard_lan', 'saveConfig', payload), 'AdGuard Home configuration saved and activated.');
        return;
      }
      if (btn.dataset.filter) { state.filter = btn.dataset.filter; render(); return; }
      if (btn.classList.contains('agl-refresh')) { load(); return; }
      if (btn.classList.contains('agl-mark-online')) {
        (state.data?.devices || []).forEach((x) => { if (x.online && x.ip) state.selected[x.mac] = true; });
        render(); return;
      }
      if (btn.classList.contains('agl-enable-marked')) {
        const list = (state.data?.devices || []).filter((x) => state.selected[x.mac] && x.ip).map((x) => ({ mac: x.mac, ip: x.ip, name: x.hostname }));
        if (!list.length) { api.toast('Select at least one device with an IP address.'); return; }
        runAction(() => api.ubus.call('luci.adguard_lan', 'enableBulk', { devices: list }), `AdGuard enabled for ${list.length} device(s).`);
        return;
      }
      if (btn.classList.contains('agl-disable-all')) {
        runAction(() => api.ubus.call('luci.adguard_lan', 'disableAll', {}), 'All devices switched to ISP / Direct DNS.');
        return;
      }
      if (btn.classList.contains('agl-save')) {
        runAction(() => api.ubus.call('luci.adguard_lan', 'sync', {}), 'AdGuard LAN firewall rules synced.');
        return;
      }
      if (btn.classList.contains('agl-toggle')) {
        const { mac, ip, name, enable } = btn.dataset;
        runAction(() => api.ubus.call('luci.adguard_lan', 'toggleDevice', { mac, ip, name, enable }), enable === '1' ? `AdGuard enabled for ${name || mac}` : `AdGuard disabled for ${name || mac}`);
      }
    };

    container.addEventListener('change', onChange);
    container.addEventListener('click', onClick);
    render();
    load();
    return () => {
      alive = false;
      container.removeEventListener('change', onChange);
      container.removeEventListener('click', onClick);
    };
  }
};
