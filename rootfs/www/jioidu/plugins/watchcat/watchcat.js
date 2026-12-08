// Jio Home OS Plugin: Watchcat (Services -> Automatic Connectivity Recovery)
export default {
  id: 'watchcat',
  title: 'Watchcat',
  group: 'Services',
  icon: 'i-shield',
  order: 80,
  commands: [
    { label: 'Watchcat (Auto Recovery)', run: (api) => api.navigate('watchcat') }
  ],

  mount(container, api) {
    let sectionId = null;
    let cfg = { mode: 'ping_reboot', period: '6h', pinghosts: '8.8.8.8', forcedelay: '30', interface: '' };
    let busy = false;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const load = async () => {
      try {
        const res = await api.ubus.call('uci', 'get', { config: 'watchcat' });
        const vals = res?.values ?? res ?? {};
        const entry = Object.entries(vals).find(([, v]) => v?.['.type'] === 'watchcat');
        if (entry) {
          sectionId = entry[0];
          const v = entry[1];
          cfg = {
            mode: v.mode || 'ping_reboot',
            period: v.period || '6h',
            pinghosts: v.pinghosts || '8.8.8.8',
            forcedelay: String(v.forcedelay ?? '30'),
            interface: v.interface || ''
          };
        }
        render();
      } catch (e) {
        api.toast('Could not read Watchcat config: ' + (e?.message || e));
      }
    };

    const save = async () => {
      if (busy) return;
      cfg = {
        mode: container.querySelector('.wc-mode')?.value || cfg.mode,
        period: (container.querySelector('.wc-period')?.value || '6h').trim(),
        pinghosts: (container.querySelector('.wc-host')?.value || '8.8.8.8').trim(),
        forcedelay: (container.querySelector('.wc-delay')?.value || '30').trim(),
        interface: (container.querySelector('.wc-iface')?.value || '').trim()
      };
      busy = true;
      render();
      try {
        const vals = {
          mode: cfg.mode,
          period: cfg.period,
          pinghosts: cfg.pinghosts,
          forcedelay: cfg.forcedelay
        };
        if (cfg.mode === 'restart_iface' && cfg.interface) vals.interface = cfg.interface;
        if (sectionId) await api.ubus.uciSet('watchcat', sectionId, vals);
        else await api.ubus.uciAdd('watchcat', 'watchcat', undefined, vals);
        await api.ubus.uciApply();
        await api.ubus.call('openwrt.services', 'watchcat_apply', {});
        api.toast('Watchcat settings saved & restarted.');
        await load();
      } catch (e) {
        api.toast('Error saving Watchcat: ' + (e?.message || e));
      } finally {
        busy = false;
        render();
      }
    };

    const render = () => {
      const isPing = cfg.mode !== 'allways';
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · Watchcat</div>
            <h1>Watchcat</h1>
            <p>Automatically reboot the router or restart WAN if internet connectivity stays unreachable.</p>
          </div>
        </div>

        <div class="panel">
          <div class="panel-h"><h2>Connectivity Recovery Policy</h2></div>
          <div class="panel-b">
            <div class="form-row">
              <div class="lbl">Recovery Mode</div>
              <div class="ctl">
                <select class="wc-mode">
                  <option value="ping_reboot" ${cfg.mode === 'ping_reboot' ? 'selected' : ''}>Reboot router when ping fails</option>
                  <option value="restart_iface" ${cfg.mode === 'restart_iface' ? 'selected' : ''}>Restart network interface when ping fails</option>
                  <option value="allways" ${cfg.mode === 'allways' ? 'selected' : ''}>Periodic scheduled reboot</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="lbl">Offline Timeout Period
                <span class="hint">How long internet must fail before recovery triggers (e.g. 15m, 1h, 6h).</span>
              </div>
              <div class="ctl"><input type="text" class="wc-period mono" value="${esc(cfg.period)}" placeholder="6h" /></div>
            </div>
            ${isPing ? `
              <div class="form-row">
                <div class="lbl">Ping Target Host</div>
                <div class="ctl"><input type="text" class="wc-host mono" value="${esc(cfg.pinghosts)}" placeholder="8.8.8.8" /></div>
              </div>
            ` : ''}
            ${cfg.mode === 'restart_iface' ? `
              <div class="form-row">
                <div class="lbl">Interface Name</div>
                <div class="ctl"><input type="text" class="wc-iface mono" value="${esc(cfg.interface || 'wan')}" placeholder="wan" /></div>
              </div>
            ` : ''}
            <div class="form-row">
              <div class="lbl">Forced Reboot Delay (sec)</div>
              <div class="ctl"><input type="number" min="0" class="wc-delay mono" value="${esc(cfg.forcedelay)}" /></div>
            </div>
            <div class="form-actions">
              <button type="button" class="btn primary wc-save" ${busy ? 'disabled' : ''}>${busy ? 'Applying…' : 'Save &amp; Apply'}</button>
            </div>
          </div>
        </div>
      `;
    };

    const onClick = (ev) => {
      if (ev.target.closest('.wc-save')) save();
    };
    const onChange = (ev) => {
      if (ev.target.classList.contains('wc-mode')) {
        cfg.mode = ev.target.value;
        render();
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    render();
    load();

    return () => {
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
    };
  }
};
