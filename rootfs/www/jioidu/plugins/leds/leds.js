// Jio Home OS Plugin: LED Configuration (Advanced Settings)
export default {
  id: 'leds',
  title: 'LED Configuration',
  group: 'Advanced Settings',
  icon: 'i-sun',
  order: 55,
  commands: [
    { label: 'LED Configuration (Night Mode & Status LEDs)', run: (api) => api.navigate('leds') }
  ],

  mount(container, api) {
    let leds = [];
    let uciLeds = {};
    let draft = {};
    let busy = false;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const trigLabels = {
      none: 'Always Off',
      'default-on': 'Always On',
      timer: 'Timer Blink',
      heartbeat: 'Heartbeat',
      netdev: 'Network Activity',
      phy0rx: '2.4 GHz RX Activity',
      phy0tx: '2.4 GHz TX Activity',
      phy1rx: '5 GHz RX Activity',
      phy1tx: '5 GHz TX Activity'
    };

    const load = async () => {
      try {
        const [hw, uciSys] = await Promise.all([
          api.ubus.call('openwrt.services', 'led_list', {}),
          api.ubus.call('uci', 'get', { config: 'system' })
        ]);
        leds = Array.isArray(hw?.leds) ? hw.leds : [];
        uciLeds = {};
        const vals = uciSys?.values ?? uciSys ?? {};
        for (const [k, v] of Object.entries(vals)) {
          if (v?.['.type'] === 'led' && v.sysfs) {
            uciLeds[v.sysfs] = { id: k, ...v };
          }
        }
        draft = {};
        for (const l of leds) {
          const u = uciLeds[l.name];
          let trig = u?.trigger || l.active_trigger || 'none';
          if (trig === 'none' && ((u && u.default === '1') || (!u && l.brightness > 0))) {
            trig = 'default-on';
          }
          draft[l.name] = trig;
        }
        render();
      } catch (e) {
        api.toast('Could not load LEDs: ' + (e?.message || e));
      }
    };

    const applyMap = async (mapObj, msg) => {
      if (busy) return;
      busy = true;
      render();
      try {
        for (const [sysfs, trig] of Object.entries(mapObj)) {
          const existing = uciLeds[sysfs];
          const vals = {
            name: sysfs.replace(/[:_]/g, ' '),
            sysfs,
            trigger: trig === 'default-on' ? 'default-on' : trig,
            default: trig === 'none' ? '0' : '1'
          };
          if (trig === 'timer') {
            vals.delayon = '500';
            vals.delayoff = '500';
          }
          if (trig === 'netdev') {
            vals.dev = 'br-lan';
            vals.mode = ['link', 'tx', 'rx'];
          }
          if (existing) {
            await api.ubus.uciSet('system', existing.id, vals);
          } else {
            await api.ubus.uciAdd('system', 'led', undefined, vals);
          }
        }
        await api.ubus.uciApply();
        await api.ubus.call('openwrt.services', 'led_apply', {});
        api.toast(msg || 'LED settings applied.');
        await load();
      } catch (e) {
        api.toast('Error saving LED settings: ' + (e?.message || e));
      } finally {
        busy = false;
        render();
      }
    };

    const render = () => {
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Advanced Settings · LED Configuration</div>
            <h1>LED Configuration</h1>
            <p>Control front indicator lights easily — switch on Night Mode or customize individual status LEDs.</p>
          </div>
        </div>

        <div class="panel" style="margin-bottom:16px">
          <div class="panel-h"><h2>Quick Presets</h2></div>
          <div class="panel-b" style="display:flex;flex-wrap:wrap;gap:10px">
            <button type="button" class="btn led-preset" data-mode="off" ${busy ? 'disabled' : ''}>Night Mode (All LEDs Off)</button>
            <button type="button" class="btn led-preset" data-mode="status" ${busy ? 'disabled' : ''}>Standard (Green Status On)</button>
            <button type="button" class="btn led-preset" data-mode="activity" ${busy ? 'disabled' : ''}>Network &amp; Wi-Fi Blink</button>
          </div>
        </div>

        <div class="panel">
          <div class="panel-h"><h2>Hardware LEDs (${leds.length})</h2></div>
          <div class="panel-b">
            ${leds.length === 0 ? `<p class="hint" style="margin:0">Loading hardware LEDs…</p>` : leds.map((l) => {
              const opts = Array.from(new Set(['none', 'default-on', ...(l.triggers || [])])).filter((x) => x !== 'network');
              const cur = draft[l.name] || 'none';
              return `
                <div class="form-row">
                  <div class="lbl">
                    <b>${esc(l.name)}</b>
                    <span class="hint">Currently brightness ${l.brightness}/${l.max_brightness} · trigger ${esc(l.active_trigger)}</span>
                  </div>
                  <div class="ctl">
                    <select class="led-sel" data-sysfs="${esc(l.name)}" ${busy ? 'disabled' : ''}>
                      ${opts.map((o) => `<option value="${esc(o)}" ${cur === o ? 'selected' : ''}>${esc(trigLabels[o] || o)}</option>`).join('')}
                    </select>
                  </div>
                </div>
              `;
            }).join('')}
            <div class="form-actions" style="margin-top:14px">
              <button type="button" class="btn primary led-save" ${busy || leds.length === 0 ? 'disabled' : ''}>${busy ? 'Applying…' : 'Save &amp; Apply'}</button>
            </div>
          </div>
        </div>
      `;
    };

    const onClick = (ev) => {
      const pre = ev.target.closest('.led-preset');
      if (pre) {
        const mode = pre.dataset.mode;
        const next = {};
        for (const l of leds) {
          if (mode === 'off') next[l.name] = 'none';
          else if (mode === 'status') next[l.name] = l.name.includes('green') ? 'default-on' : 'none';
          else if (mode === 'activity') next[l.name] = l.name.includes('green') ? 'netdev' : (l.name.includes('blue') ? 'phy1rx' : 'none');
        }
        applyMap(next, mode === 'off' ? 'All LEDs turned off (Night Mode).' : 'Preset applied.');
        return;
      }
      if (ev.target.closest('.led-save')) {
        applyMap(draft, 'Custom LED rules saved & applied.');
      }
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('led-sel')) {
        draft[ev.target.dataset.sysfs] = ev.target.value;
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
