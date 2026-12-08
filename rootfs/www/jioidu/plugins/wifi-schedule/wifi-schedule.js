// Jio Home OS Plugin: WiFi Schedule (Services -> Easy Sleep / Night Off Schedule)
export default {
  id: 'wifi-schedule',
  title: 'WiFi Schedule',
  group: 'Services',
  icon: 'i-wifi',
  order: 50,
  commands: [
    { label: 'WiFi Schedule (Auto Wi-Fi On/Off)', run: (api) => api.navigate('wifi-schedule') }
  ],

  mount(container, api) {
    const TAG = '# JIO_WIFI_SCHED';
    const dayMap = [
      { v: '1', l: 'Mon' }, { v: '2', l: 'Tue' }, { v: '3', l: 'Wed' },
      { v: '4', l: 'Thu' }, { v: '5', l: 'Fri' }, { v: '6', l: 'Sat' }, { v: '0', l: 'Sun' }
    ];
    let state = { enabled: false, offTime: '23:30', onTime: '06:30', days: ['1', '2', '3', '4', '5', '6', '0'], scope: 'all', otherLines: [] };
    let busy = false;

    const load = async () => {
      try {
        const res = await api.ubus.call('file', 'read', { path: '/etc/crontabs/root' });
        const lines = String(res?.data ?? '').split('\n');
        const kept = [];
        let foundOff = null;
        let foundOn = null;
        for (const l of lines) {
          if (l.includes(TAG)) {
            const m = l.trim().match(/^(\d+)\s+(\d+)\s+\*\s+\*\s+(\S+)\s+(.+)$/);
            if (m) {
              const hhmm = `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`;
              if (m[4].includes('down')) {
                foundOff = { time: hhmm, days: m[3], cmd: m[4] };
              } else if (m[4].includes('up')) {
                foundOn = { time: hhmm, days: m[3], cmd: m[4] };
              }
            }
          } else if (l.trim() !== '') {
            kept.push(l);
          }
        }
        state.otherLines = kept;
        if (foundOff && foundOn) {
          state.enabled = true;
          state.offTime = foundOff.time;
          state.onTime = foundOn.time;
          state.days = foundOff.days === '*' ? ['1', '2', '3', '4', '5', '6', '0'] : foundOff.days.split(',');
          if (foundOff.cmd.includes('radio1')) state.scope = '5g';
          else if (foundOff.cmd.includes('radio0')) state.scope = '2g';
          else state.scope = 'all';
        } else {
          state.enabled = false;
        }
        render();
      } catch (e) {
        api.toast('Could not read schedule: ' + (e?.message || e));
      }
    };

    const save = async () => {
      if (busy) return;
      busy = true;
      render();
      try {
        const next = [...state.otherLines];
        if (state.enabled) {
          const [offH, offM] = state.offTime.split(':').map((x) => parseInt(x, 10) || 0);
          const [onH, onM] = state.onTime.split(':').map((x) => parseInt(x, 10) || 0);
          const dStr = state.days.length === 7 || state.days.length === 0 ? '*' : state.days.join(',');
          const arg = state.scope === '5g' ? ' radio1' : (state.scope === '2g' ? ' radio0' : '');
          next.push(`${offM} ${offH} * * ${dStr} /sbin/wifi down${arg} >/dev/null 2>&1 ${TAG}`);
          next.push(`${onM} ${onH} * * ${dStr} /sbin/wifi up${arg} >/dev/null 2>&1 ${TAG}`);
        }
        await api.ubus.call('file', 'write', { path: '/etc/crontabs/root', data: next.join('\n') + '\n' });
        await api.ubus.call('file', 'exec', { command: '/etc/init.d/cron', params: ['restart'] });
        api.toast(state.enabled ? 'Wi-Fi schedule saved & enabled.' : 'Wi-Fi schedule disabled.');
        await load();
      } catch (e) {
        api.toast('Failed to save Wi-Fi schedule: ' + (e?.message || e));
      } finally {
        busy = false;
        render();
      }
    };

    const render = () => {
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · WiFi Schedule</div>
            <h1>WiFi Schedule</h1>
            <p>Automatically turn Wi-Fi radios off at night or on selected days to save power and reduce interference.</p>
          </div>
        </div>

        <div class="panel">
          <div class="panel-h"><h2>Sleep / Quiet Hours Schedule</h2></div>
          <div class="panel-b">
            <div class="form-row">
              <div class="lbl">Enable Wi-Fi Schedule</div>
              <div class="ctl">
                <label class="toggle">
                  <input type="checkbox" class="ws-enable" ${state.enabled ? 'checked' : ''} ${busy ? 'disabled' : ''} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
            </div>
            <div class="form-row">
              <div class="lbl">Turn Wi-Fi Off At</div>
              <div class="ctl"><input type="time" class="ws-off" value="${state.offTime}" /></div>
            </div>
            <div class="form-row">
              <div class="lbl">Turn Wi-Fi Back On At</div>
              <div class="ctl"><input type="time" class="ws-on" value="${state.onTime}" /></div>
            </div>
            <div class="form-row">
              <div class="lbl">Active Days</div>
              <div class="ctl" style="display:flex;flex-wrap:wrap;gap:6px">
                ${dayMap.map((d) => {
                  const on = state.days.includes(d.v);
                  return `<button type="button" class="btn ws-day ${on ? 'primary' : ''}" data-day="${d.v}" style="padding:5px 10px;font-size:12px">${d.l}</button>`;
                }).join('')}
              </div>
            </div>
            <div class="form-row">
              <div class="lbl">Radios to Schedule</div>
              <div class="ctl">
                <select class="ws-scope">
                  <option value="all" ${state.scope === 'all' ? 'selected' : ''}>All Wi-Fi Radios (2.4 GHz &amp; 5 GHz)</option>
                  <option value="5g" ${state.scope === '5g' ? 'selected' : ''}>5 GHz Radio Only</option>
                  <option value="2g" ${state.scope === '2g' ? 'selected' : ''}>2.4 GHz Radio Only</option>
                </select>
              </div>
            </div>
            <div class="form-actions">
              <button type="button" class="btn primary ws-save" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save &amp; Apply'}</button>
            </div>
          </div>
        </div>
      `;
    };

    const onClick = (ev) => {
      const dayBtn = ev.target.closest('.ws-day');
      if (dayBtn) {
        const d = dayBtn.dataset.day;
        state.days = state.days.includes(d) ? state.days.filter((x) => x !== d) : [...state.days, d];
        render();
        return;
      }
      if (ev.target.closest('.ws-save')) {
        state.offTime = container.querySelector('.ws-off')?.value || state.offTime;
        state.onTime = container.querySelector('.ws-on')?.value || state.onTime;
        state.scope = container.querySelector('.ws-scope')?.value || state.scope;
        save();
      }
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('ws-enable')) {
        state.enabled = ev.target.checked;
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
