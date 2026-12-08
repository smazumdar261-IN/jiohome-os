// Jio Home OS Plugin: Wake on LAN (Services -> WoL)
export default {
  id: 'wol',
  title: 'Wake on LAN',
  group: 'Services',
  icon: 'i-lan',
  order: 40,
  commands: [
    { label: 'Wake on LAN (Send Magic Packet)', run: (api) => api.navigate('wol') }
  ],

  mount(container, api) {
    let hosts = [];
    let selectedMac = '';
    let iface = 'br-lan';
    let busy = false;
    let lastOut = '';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const load = async () => {
      try {
        const [hints, leases] = await Promise.all([
          api.ubus.call('luci-rpc', 'getHostHints').catch(() => ({})),
          api.ubus.call('luci-rpc', 'getDHCPLeases').catch(() => ({}))
        ]);
        const map = new Map();
        for (const [mac, info] of Object.entries(hints || {})) {
          if (!mac || mac === '00:00:00:00:00:00') continue;
          map.set(mac.toUpperCase(), {
            mac: mac.toUpperCase(),
            name: info?.name || info?.ipaddrs?.[0] || mac.toUpperCase(),
            ip: info?.ipaddrs?.[0] || ''
          });
        }
        for (const l of (leases?.dhcp_leases || [])) {
          const mac = String(l.macaddr || '').toUpperCase();
          if (!mac) continue;
          const prev = map.get(mac) || { mac, name: '', ip: '' };
          map.set(mac, {
            mac,
            name: (l.hostname && l.hostname !== '*') ? l.hostname : (prev.name || mac),
            ip: l.ipaddr || prev.ip
          });
        }
        hosts = Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
        if (!selectedMac && hosts[0]) selectedMac = hosts[0].mac;
        render();
      } catch {}
    };

    const wake = async (macVal) => {
      const mac = String(macVal || '').trim().toUpperCase();
      if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
        api.toast('Enter a valid MAC address (AA:BB:CC:DD:EE:FF)');
        return;
      }
      busy = true;
      render();
      try {
        const res = await api.ubus.call('openwrt.services', 'wol_wake', { mac, iface });
        lastOut = res?.output || `Magic packet sent to ${mac} on ${iface}`;
        api.toast(`Wake-on-LAN packet sent to ${mac}`);
      } catch (e) {
        api.toast('Wake failed: ' + (e?.message || e));
      } finally {
        busy = false;
        render();
      }
    };

    const render = () => {
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · Wake on LAN</div>
            <h1>Wake on LAN</h1>
            <p>Turn on sleeping PCs or NAS devices remotely by sending a Wake-on-LAN magic packet.</p>
          </div>
        </div>

        <div class="panel" style="margin-bottom:16px">
          <div class="panel-h"><h2>Send Magic Packet</h2></div>
          <div class="panel-b">
            <div class="form-row">
              <div class="lbl">Choose Known Device</div>
              <div class="ctl">
                <select class="wol-pick">
                  <option value="">Select a known device…</option>
                  ${hosts.map((h) => `<option value="${esc(h.mac)}" ${selectedMac === h.mac ? 'selected' : ''}>${esc(h.name)}${h.ip ? ' (' + esc(h.ip) + ')' : ''} · ${esc(h.mac)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="lbl">Target MAC Address</div>
              <div class="ctl"><input type="text" class="wol-mac mono" value="${esc(selectedMac)}" placeholder="AA:BB:CC:DD:EE:FF" /></div>
            </div>
            <div class="form-row">
              <div class="lbl">Network Interface</div>
              <div class="ctl"><input type="text" class="wol-iface mono" value="${esc(iface)}" /></div>
            </div>
            <div class="form-actions">
              <button type="button" class="btn primary wol-send" ${busy ? 'disabled' : ''}>${busy ? 'Sending…' : 'Wake Device Now'}</button>
            </div>
            ${lastOut ? `<p class="hint mono" style="margin:12px 0 0">${esc(lastOut)}</p>` : ''}
          </div>
        </div>
      `;
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('wol-pick') && ev.target.value) {
        selectedMac = ev.target.value;
        const inp = container.querySelector('.wol-mac');
        if (inp) inp.value = selectedMac;
      }
    };

    const onClick = (ev) => {
      if (ev.target.closest('.wol-send')) {
        selectedMac = container.querySelector('.wol-mac')?.value || selectedMac;
        iface = container.querySelector('.wol-iface')?.value || 'br-lan';
        wake(selectedMac);
      }
    };

    container.addEventListener('change', onChange);
    container.addEventListener('click', onClick);
    render();
    load();

    return () => {
      container.removeEventListener('change', onChange);
      container.removeEventListener('click', onClick);
    };
  }
};
