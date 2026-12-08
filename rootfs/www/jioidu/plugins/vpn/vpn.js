// Jio Home OS Plugin: Unified VPN ([WireGuard | OpenVPN | Tailscale] — strictly separated per protocol)
export default {
  id: 'vpn',
  title: 'VPN',
  group: 'SECURITY & VPN',
  icon: 'jio-nav-vpn',
  order: 20,
  commands: [
    { label: 'VPN (WireGuard, OpenVPN, Tailscale)', run: (api) => api.navigate('vpn') }
  ],

  mount(container, api) {
    let alive = true;
    let tab = 'wireguard';
    let cleanup = null;
    let pollTimer = null;
    let busy = false;

    let wgLive = {};
    let wgConfigs = []; // { id, role, disabled, addresses, listenPort, peers: [...] }
    let ovpnConfigs = []; // { id, name, role, enabled, config }
    let loadErr = '';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const safeId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'vpn';
    const asList = (v) => Array.isArray(v) ? v : (v ? [v] : []);

    const ensureWgFirewallZone = async (ifName) => {
      if (!ifName) return;
      try {
        const fwRes = await api.ubus.call('uci', 'get', { config: 'firewall' });
        const fwVals = fwRes?.values || {};
        const hasZone = Object.values(fwVals).some((z) => {
          if (z?.['.type'] !== 'zone') return false;
          const nets = Array.isArray(z.network) ? z.network : String(z.network || '').split(/\s+/);
          return nets.includes(ifName);
        });
        if (!hasZone) {
          const curNets = Array.isArray(fwVals.vpn?.network)
            ? [...fwVals.vpn.network]
            : (fwVals.vpn?.network ? String(fwVals.vpn.network).split(/\s+/).filter(Boolean) : []);
          if (!curNets.includes(ifName)) curNets.push(ifName);
          await api.ubus.call('uci', 'set', {
            config: 'firewall',
            section: 'vpn',
            values: { name: 'vpn', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', masq: '1', mtu_fix: '1', network: curNets }
          }).catch(async () => {
            await api.ubus.call('uci', 'add', {
              config: 'firewall',
              type: 'zone',
              name: 'vpn',
              values: { name: 'vpn', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT', masq: '1', mtu_fix: '1', network: curNets }
            });
          });
          if (!fwVals.vpn_to_lan) {
            await api.ubus.call('uci', 'add', { config: 'firewall', type: 'forwarding', name: 'vpn_to_lan', values: { src: 'vpn', dest: 'lan' } }).catch(() => {});
          }
          if (!fwVals.lan_to_vpn) {
            await api.ubus.call('uci', 'add', { config: 'firewall', type: 'forwarding', name: 'lan_to_vpn', values: { src: 'lan', dest: 'vpn' } }).catch(() => {});
          }
          if (!fwVals.masq_vpn_to_lan) {
            await api.ubus.call('uci', 'add', { config: 'firewall', type: 'nat', name: 'masq_vpn_to_lan', values: { name: 'masq-vpn-to-lan', src: 'vpn', target: 'MASQUERADE' } }).catch(() => {});
          }
          await api.ubus.call('uci', 'commit', { config: 'firewall' });
          await api.ubus.call('file', 'exec', { command: '/etc/init.d/firewall', params: ['reload'] }).catch(() => {});
        }
      } catch {}
    };

    const fmtBytes = (b) => {
      b = Number(b) || 0;
      if (b < 1024) return b + ' B';
      if (b < 1048576) return (b / 1024).toFixed(2) + ' KiB';
      if (b < 1073741824) return (b / 1048576).toFixed(2) + ' MiB';
      return (b / 1073741824).toFixed(2) + ' GiB';
    };

    const fmtHandshake = (epochStr) => {
      const ts = Number(epochStr) || 0;
      if (!ts) return 'Never';
      const diff = Math.max(0, Math.floor(Date.now() / 1000) - ts);
      const ago = diff < 60 ? `${diff}s ago`
        : diff < 3600 ? `${Math.floor(diff / 60)}m ago`
        : diff < 86400 ? `${Math.floor(diff / 3600)}h ago`
        : `${Math.floor(diff / 86400)}d ago`;
      const d = new Date(ts * 1000);
      const stamp = isNaN(d.getTime()) ? '' : d.toLocaleString();
      return stamp ? `${stamp} (${ago})` : ago;
    };

    const shortKey = (k) => {
      const s = String(k || '');
      return s.length > 16 ? `${s.slice(0, 6)}...${s.slice(-6)}` : s;
    };

    const loadAll = async (silent = false) => {
      if (!alive || tab === 'tailscale') return;
      try {
        const [netRes, liveRes, ovpnRes] = await Promise.all([
          api.ubus.call('uci', 'get', { config: 'network' }).catch(() => ({})),
          api.ubus.call('luci.wireguard', 'getWgInstances', {}).catch(() => ({})),
          api.ubus.call('uci', 'get', { config: 'openvpn' }).catch(() => ({}))
        ]);
        if (!alive) return;

        const netVals = netRes?.values || {};
        const list = [];
        for (const [id, sec] of Object.entries(netVals)) {
          if (sec?.['.type'] === 'interface' && sec?.proto === 'wireguard') {
            list.push({
              id,
              role: 'server',
              disabled: String(sec.disabled || '0') === '1',
              addresses: asList(sec.addresses),
              listenPort: String(sec.listen_port || ''),
              peers: []
            });
          }
        }
        for (const [sid, sec] of Object.entries(netVals)) {
          const tp = String(sec?.['.type'] || '');
          if (!tp.startsWith('wireguard_')) continue;
          const iface = list.find((x) => x.id === tp.slice(10));
          if (iface) {
            const ep = sec.endpoint_host ? `${sec.endpoint_host}:${sec.endpoint_port || '51820'}` : '';
            if (ep) iface.role = 'client';
            iface.peers.push({
              sid,
              description: sec.description || '',
              publicKey: sec.public_key || '',
              endpoint: ep,
              allowedIps: asList(sec.allowed_ips)
            });
          }
        }
        wgConfigs = list;
        wgLive = (liveRes && typeof liveRes === 'object') ? liveRes : {};

        const ovVals = ovpnRes?.values || {};
        const oList = [];
        for (const [id, sec] of Object.entries(ovVals)) {
          if (sec?.['.type'] !== 'openvpn') continue;
          const role = (String(sec.client || '0') === '1' || sec.config) ? 'client' : ((sec.server || sec.server_bridge) ? 'server' : 'custom');
          oList.push({
            id,
            name: sec.name || id,
            role,
            enabled: String(sec.enabled ?? '1') !== '0',
            config: sec.config || ''
          });
        }
        ovpnConfigs = oList;
        loadErr = '';
      } catch (e) {
        if (!alive) return;
        loadErr = e?.message || String(e);
      }
      if (!silent || !container.querySelector('.vpn-dynamic input:focus, .vpn-dynamic textarea:focus')) {
        renderBody();
      }
    };

    const renderWireGuard = () => {
      const cards = wgConfigs.map((iface) => {
        const live = wgLive[iface.id] || {};
        const peers = Array.isArray(live.peers) && live.peers.length
          ? live.peers
          : iface.peers.map((p) => ({
              name: p.description || null,
              public_key: p.publicKey,
              endpoint: p.endpoint,
              allowed_ips: p.allowedIps,
              transfer_rx: 0,
              transfer_tx: 0,
              latest_handshake: 0
            }));
        const anyRecent = !iface.disabled && peers.some((p) => {
          const ts = Number(p.latest_handshake) || 0;
          return ts > 0 && (Math.floor(Date.now() / 1000) - ts) < 180;
        });
        const port = live.listen_port || iface.listenPort;
        const pubKey = live.public_key || '';
        const roleLabel = iface.role === 'client' ? 'Client (Outgoing Tunnel)' : 'Server (Incoming Devices)';
        const statusCls = iface.disabled ? '' : (anyRecent ? 'good' : '');
        const statusTxt = iface.disabled ? 'Disabled' : (anyRecent ? 'Handshake Active' : 'Enabled');

        return `
          <div class="panel" style="margin-bottom:16px">
            <div class="panel-h" style="flex-wrap:wrap;gap:10px">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <h2 style="margin:0">${esc(iface.id)}</h2>
                <span class="badge ${statusCls}">${statusTxt}</span>
                <span class="badge">${roleLabel}</span>
              </div>
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto">
                ${port ? `<span class="badge mono">Port ${esc(port)}</span>` : ''}
                ${pubKey ? `<span class="badge mono" title="${esc(pubKey)}">${esc(shortKey(pubKey))}</span>` : ''}
                <label class="switch" title="${iface.disabled ? 'Enable tunnel' : 'Disable tunnel'}">
                  <input type="checkbox" class="wg-toggle" data-id="${esc(iface.id)}" ${iface.disabled ? '' : 'checked'} ${busy ? 'disabled' : ''} />
                  <span class="slider"></span>
                </label>
                <button type="button" class="btn danger wg-remove" data-id="${esc(iface.id)}" style="padding:5px 12px;font-size:12px" ${busy ? 'disabled' : ''}>Remove</button>
              </div>
            </div>
            <div class="panel-b" style="padding:0;overflow-x:auto">
              ${peers.length ? `
                <table class="tbl" style="width:100%;border-collapse:collapse">
                  <thead>
                    <tr>
                      <th style="text-align:left;padding:10px 14px">Peer</th>
                      <th style="text-align:left;padding:10px 14px">Endpoint</th>
                      <th style="text-align:left;padding:10px 14px">Allowed IPs</th>
                      <th style="text-align:left;padding:10px 14px">Data Received</th>
                      <th style="text-align:left;padding:10px 14px">Data Transmitted</th>
                      <th style="text-align:left;padding:10px 14px">Latest Handshake</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${peers.map((p) => `
                      <tr>
                        <td style="padding:10px 14px">
                          <div style="font-weight:600">${esc(p.name || 'Untitled peer')}</div>
                          <div class="mono" style="font-size:11.5px;color:var(--muted)" title="${esc(p.public_key || '')}">${esc(shortKey(p.public_key))}</div>
                        </td>
                        <td class="mono" style="padding:10px 14px">${esc(p.endpoint || '—')}</td>
                        <td class="mono" style="padding:10px 14px;font-size:12px">${esc((p.allowed_ips || []).join(', ') || '—')}</td>
                        <td class="mono" style="padding:10px 14px">${esc(fmtBytes(p.transfer_rx))}</td>
                        <td class="mono" style="padding:10px 14px">${esc(fmtBytes(p.transfer_tx))}</td>
                        <td style="padding:10px 14px;font-size:12.5px">${esc(fmtHandshake(p.latest_handshake))}</td>
                      </tr>`).join('')}
                  </tbody>
                </table>` : `<div style="padding:14px;color:var(--muted)">No peers configured on ${esc(iface.id)}.</div>`}
            </div>
          </div>`;
      }).join('');

      return `
        <style>
          .vpn-form .row{display:grid;grid-template-columns:160px 1fr;gap:12px;align-items:start;margin-bottom:14px}
          @media (max-width:680px){.vpn-form .row{grid-template-columns:1fr}}
        </style>
        ${loadErr ? `<div class="panel" style="margin-bottom:16px"><div class="panel-b" style="color:var(--crit)">${esc(loadErr)}</div></div>` : ''}
        ${cards || `<div class="panel" style="margin-bottom:16px"><div class="panel-b" style="color:var(--muted)">No WireGuard interfaces configured yet.</div></div>`}
        <div class="panel">
          <div class="panel-h"><h2>Add WireGuard Client Tunnel (.conf)</h2></div>
          <div class="panel-b vpn-form">
            <div class="row">
              <label class="lbl" for="wg-add-name">Tunnel Name<span class="hint">Short UCI interface name</span></label>
              <input id="wg-add-name" type="text" placeholder="e.g. office_wg" style="max-width:320px" />
            </div>
            <div class="row">
              <label class="lbl" for="wg-add-conf">WireGuard Config<span class="hint">Import .conf or paste text</span></label>
              <div>
                <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
                  <label class="btn" style="margin:0;cursor:pointer">Import .conf file<input type="file" id="wg-add-file" accept=".conf,.txt" style="display:none" /></label>
                  <span style="font-size:12px;color:var(--muted)">Reads <code>[Interface]</code> &amp; <code>[Peer]</code> sections</span>
                </div>
                <textarea id="wg-add-conf" rows="6" class="mono" style="width:100%;font-size:12.5px" placeholder="[Interface]&#10;PrivateKey = ...&#10;Address = 10.0.0.2/24&#10;&#10;[Peer]&#10;PublicKey = ...&#10;Endpoint = vpn.example.com:51820&#10;AllowedIPs = 0.0.0.0/0"></textarea>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end">
              <button type="button" class="btn primary wg-add-submit" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Add WireGuard Tunnel'}</button>
            </div>
          </div>
        </div>`;
    };

    const renderOpenVpn = () => {
      const cards = ovpnConfigs.map((c) => `
        <div class="panel" style="margin-bottom:14px">
          <div class="panel-h" style="flex-wrap:wrap;gap:10px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <h2 style="margin:0">${esc(c.name)}</h2>
              <span class="badge ${c.enabled ? 'good' : ''}">${c.enabled ? 'Enabled' : 'Disabled'}</span>
              <span class="badge">OpenVPN · ${esc(c.role)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:10px;margin-left:auto">
              <label class="switch" title="${c.enabled ? 'Disable OpenVPN connection' : 'Enable OpenVPN connection'}">
                <input type="checkbox" class="ovpn-toggle" data-id="${esc(c.id)}" ${c.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                <span class="slider"></span>
              </label>
              <button type="button" class="btn danger ovpn-remove" data-id="${esc(c.id)}" style="padding:5px 12px;font-size:12px" ${busy ? 'disabled' : ''}>Remove</button>
            </div>
          </div>
          ${c.config ? `<div class="panel-b" style="padding:10px 16px;font-size:12.5px;color:var(--muted)">Config file: <code class="mono">${esc(c.config)}</code></div>` : ''}
        </div>`).join('');

      return `
        <style>
          .vpn-form .row{display:grid;grid-template-columns:160px 1fr;gap:12px;align-items:start;margin-bottom:14px}
          @media (max-width:680px){.vpn-form .row{grid-template-columns:1fr}}
        </style>
        ${cards || `<div class="panel" style="margin-bottom:16px"><div class="panel-b" style="color:var(--muted)">No OpenVPN profiles configured yet. Import an <code>.ovpn</code> file below to create one.</div></div>`}
        <div class="panel">
          <div class="panel-h"><h2>Add OpenVPN Connection (.ovpn)</h2></div>
          <div class="panel-b vpn-form">
            <div class="row">
              <label class="lbl" for="ovpn-add-name">Profile Name<span class="hint">Short OpenVPN instance name</span></label>
              <input id="ovpn-add-name" type="text" placeholder="e.g. office_vpn" style="max-width:320px" />
            </div>
            <div class="row">
              <label class="lbl" for="ovpn-add-conf">OpenVPN Config<span class="hint">Import .ovpn or paste text</span></label>
              <div>
                <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px;flex-wrap:wrap">
                  <label class="btn" style="margin:0;cursor:pointer">Import .ovpn file<input type="file" id="ovpn-add-file" accept=".ovpn,.conf,.txt" style="display:none" /></label>
                  <span style="font-size:12px;color:var(--muted)">Saved to <code>/etc/openvpn/</code></span>
                </div>
                <textarea id="ovpn-add-conf" rows="6" class="mono" style="width:100%;font-size:12.5px" placeholder="client&#10;dev tun&#10;remote vpn.example.com 1194&#10;..."></textarea>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end">
              <button type="button" class="btn primary ovpn-add-submit" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Add OpenVPN Profile'}</button>
            </div>
          </div>
        </div>`;
    };

    const mountTailscale = () => {
      if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
      const slot = container.querySelector('.vpn-slot');
      if (!slot) return;
      if (!window.__ut || typeof window.__ut.mount !== 'function') {
        slot.innerHTML = '<div class="panel"><div class="panel-b">Tailscale view unavailable.</div></div>';
        return;
      }
      cleanup = window.__ut.mount('tailscale', slot);
    };

    const renderBody = () => {
      if (!alive) return;
      const dyn = container.querySelector('.vpn-dynamic');
      const slot = container.querySelector('.vpn-slot');
      if (!dyn || !slot) return;
      if (tab === 'tailscale') {
        dyn.innerHTML = '';
        slot.style.display = '';
        mountTailscale();
      } else {
        if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
        slot.innerHTML = '';
        slot.style.display = 'none';
        dyn.innerHTML = tab === 'wireguard' ? renderWireGuard() : renderOpenVpn();
      }
    };

    const render = () => {
      if (!alive) return;
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Security &amp; VPN · VPN</div>
            <h1>VPN</h1>
            <p>Manage WireGuard tunnels, OpenVPN profiles, and Tailscale mesh networking independently.</p>
          </div>
        </div>
        <div class="seg jio-vpn-tabs" style="margin-bottom:16px">
          <button type="button" class="${tab === 'wireguard' ? 'active' : ''}" data-tab="wireguard">WireGuard</button>
          <button type="button" class="${tab === 'openvpn' ? 'active' : ''}" data-tab="openvpn">OpenVPN</button>
          <button type="button" class="${tab === 'tailscale' ? 'active' : ''}" data-tab="tailscale">Tailscale</button>
        </div>
        <div class="vpn-dynamic"></div>
        <div class="vpn-slot ut-embed"></div>
      `;
      renderBody();
    };

    const runUciAction = async (fn, msg) => {
      busy = true;
      renderBody();
      try {
        await fn();
        if (msg) api.toast(msg);
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      } finally {
        busy = false;
        await loadAll();
      }
    };

    const onClick = async (ev) => {
      const tBtn = ev.target.closest('button[data-tab]');
      if (tBtn) {
        tab = tBtn.dataset.tab;
        container.querySelectorAll('button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
        renderBody();
        if (tab !== 'tailscale') loadAll();
        return;
      }

      if (busy) return;

      const wgRem = ev.target.closest('.wg-remove');
      if (wgRem) {
        const id = wgRem.dataset.id;
        if (!confirm(`Remove WireGuard interface "${id}"?`)) return;
        await runUciAction(async () => {
          const netRes = await api.ubus.call('uci', 'get', { config: 'network' });
          const vals = netRes?.values || {};
          for (const [sid, sec] of Object.entries(vals)) {
            if (sec?.['.type'] === `wireguard_${id}`) {
              await api.ubus.call('uci', 'delete', { config: 'network', section: sid });
            }
          }
          await api.ubus.call('uci', 'delete', { config: 'network', section: id });
          await api.ubus.call('uci', 'commit', { config: 'network' });
          await api.ubus.call('network', 'reload', {}).catch(() => {});
        }, `Removed WireGuard tunnel ${id}.`);
        return;
      }

      if (ev.target.closest('.wg-add-submit')) {
        const rawName = (container.querySelector('#wg-add-name')?.value || '').trim();
        const conf = container.querySelector('#wg-add-conf')?.value || '';
        const pick = (re) => (conf.match(re)?.[1] || '').trim();
        const priv = pick(/PrivateKey\s*=\s*(.+)/i);
        const addr = pick(/Address\s*=\s*(.+)/i);
        const pub = pick(/PublicKey\s*=\s*(.+)/i);
        const ep = pick(/Endpoint\s*=\s*(.+)/i);
        const allowed = pick(/AllowedIPs\s*=\s*(.+)/i) || '0.0.0.0/0';
        if (!priv || !pub) { api.toast('Invalid WireGuard config: PrivateKey and PublicKey are required.'); return; }
        const ifName = `wg_${safeId(rawName || 'client')}`.slice(0, 15);
        const colon = ep.lastIndexOf(':');
        const epHost = (colon > 0 ? ep.slice(0, colon) : ep).replace(/^\[|\]$/g, '');
        const epPort = (colon > 0 ? ep.slice(colon + 1) : '') || '51820';

        await runUciAction(async () => {
          await api.ubus.call('uci', 'add', {
            config: 'network',
            type: 'interface',
            name: ifName,
            values: {
              proto: 'wireguard',
              private_key: priv,
              addresses: addr.split(',').map((s) => s.trim()).filter(Boolean)
            }
          });
          await api.ubus.call('uci', 'add', {
            config: 'network',
            type: `wireguard_${ifName}`,
            values: {
              description: rawName || ifName,
              public_key: pub,
              endpoint_host: epHost,
              endpoint_port: epPort,
              allowed_ips: allowed.split(',').map((s) => s.trim()).filter(Boolean),
              route_allowed_ips: '1',
              persistent_keepalive: '25'
            }
          });
          await api.ubus.call('uci', 'commit', { config: 'network' });
          await ensureWgFirewallZone(ifName);
          await api.ubus.call('network', 'reload', {}).catch(() => {});
        }, `Added WireGuard tunnel ${ifName}.`);
        return;
      }

      const ovRem = ev.target.closest('.ovpn-remove');
      if (ovRem) {
        const id = ovRem.dataset.id;
        if (!confirm(`Remove OpenVPN profile "${id}"?`)) return;
        await runUciAction(async () => {
          await api.ubus.call('uci', 'delete', { config: 'openvpn', section: id });
          await api.ubus.call('uci', 'commit', { config: 'openvpn' });
          await api.ubus.call('file', 'exec', { command: '/etc/init.d/openvpn', params: ['reload'] }).catch(() => {});
        }, `Removed OpenVPN profile ${id}.`);
        return;
      }

      if (ev.target.closest('.ovpn-add-submit')) {
        const rawName = (container.querySelector('#ovpn-add-name')?.value || '').trim();
        const conf = (container.querySelector('#ovpn-add-conf')?.value || '').trim();
        if (!conf) { api.toast('Paste or import an .ovpn config first.'); return; }
        const secId = safeId(rawName || 'client');
        const path = `/etc/openvpn/${secId}.ovpn`;
        await runUciAction(async () => {
          await api.ubus.call('file', 'write', { path, data: conf, mode: 384 });
          await api.ubus.call('uci', 'add', {
            config: 'openvpn',
            type: 'openvpn',
            name: secId,
            values: { enabled: '1', config: path }
          });
          await api.ubus.call('uci', 'commit', { config: 'openvpn' });
          await api.ubus.call('file', 'exec', { command: '/etc/init.d/openvpn', params: ['restart'] }).catch(() => {});
        }, `Added OpenVPN profile ${secId}.`);
      }
    };

    const onChange = async (ev) => {
      if (ev.target.id === 'wg-add-file' && ev.target.files?.[0]) {
        const f = ev.target.files[0];
        const txt = await f.text();
        const nameInp = container.querySelector('#wg-add-name');
        const confInp = container.querySelector('#wg-add-conf');
        if (nameInp && !nameInp.value) nameInp.value = f.name.replace(/\.(conf|txt)$/i, '');
        if (confInp) confInp.value = txt;
        return;
      }
      if (ev.target.id === 'ovpn-add-file' && ev.target.files?.[0]) {
        const f = ev.target.files[0];
        const txt = await f.text();
        const nameInp = container.querySelector('#ovpn-add-name');
        const confInp = container.querySelector('#ovpn-add-conf');
        if (nameInp && !nameInp.value) nameInp.value = f.name.replace(/\.(ovpn|conf|txt)$/i, '');
        if (confInp) confInp.value = txt;
        return;
      }
      if (busy) return;
      if (ev.target.classList.contains('wg-toggle')) {
        const id = ev.target.dataset.id;
        const on = ev.target.checked;
        await runUciAction(async () => {
          await api.ubus.call('uci', 'set', { config: 'network', section: id, values: { disabled: on ? '0' : '1' } });
          await api.ubus.call('uci', 'commit', { config: 'network' });
          if (on) await ensureWgFirewallZone(id);
          await api.ubus.call('network', 'reload', {}).catch(() => {});
        }, `${id} ${on ? 'enabled' : 'disabled'}.`);
        return;
      }
      if (ev.target.classList.contains('ovpn-toggle')) {
        const id = ev.target.dataset.id;
        const on = ev.target.checked;
        await runUciAction(async () => {
          await api.ubus.call('uci', 'set', { config: 'openvpn', section: id, values: { enabled: on ? '1' : '0' } });
          await api.ubus.call('uci', 'commit', { config: 'openvpn' });
          await api.ubus.call('file', 'exec', { command: '/etc/init.d/openvpn', params: ['reload'] }).catch(() => {});
        }, `OpenVPN ${id} ${on ? 'enabled' : 'disabled'}.`);
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    render();
    loadAll();
    pollTimer = setInterval(() => loadAll(true), 4000);

    return () => {
      alive = false;
      if (pollTimer) clearInterval(pollTimer);
      if (cleanup) { try { cleanup(); } catch {} }
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
    };
  }
};
