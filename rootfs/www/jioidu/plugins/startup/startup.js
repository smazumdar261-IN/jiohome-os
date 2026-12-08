// Jio Home OS Plugin: Startup Services (Services -> init.d manager)
export default {
  id: 'startup',
  title: 'Startup',
  group: 'Services',
  icon: 'i-power',
  order: 30,
  commands: [
    { label: 'Startup Services', run: (api) => api.navigate('startup') }
  ],

  mount(container, api) {
    let services = [];
    let search = '';
    let busyName = '';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const load = async () => {
      try {
        const res = await api.ubus.call('openwrt.services', 'init_list', {});
        services = Array.isArray(res?.services) ? res.services : [];
        render();
      } catch (e) {
        api.toast('Failed to load startup services: ' + (e?.message || e));
      }
    };

    const act = async (name, action) => {
      if (busyName) return;
      busyName = name;
      render();
      try {
        const res = await api.ubus.call('openwrt.services', 'init_action', { name, action });
        if (res?.ok === false) api.toast(res.error || 'Action failed');
        else api.toast(`Service "${name}" ${action} completed.`);
        await load();
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      } finally {
        busyName = '';
        render();
      }
    };

    const render = () => {
      const q = search.trim().toLowerCase();
      const filtered = services.filter((s) => !q || s.name.toLowerCase().includes(q));
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · Startup</div>
            <h1>Startup Services</h1>
            <p>Control which background services run at boot or restart services safely.</p>
          </div>
          <button type="button" class="btn st-refresh">Refresh</button>
        </div>

        <div class="panel">
          <div class="panel-h">
            <h2>Initscripts (${filtered.length})</h2>
            <input type="search" class="st-search tsearch" placeholder="Search service…" value="${esc(search)}" style="margin-left:auto" />
          </div>
          <div class="panel-b" style="overflow-x:auto">
            <table class="clients">
              <thead>
                <tr>
                  <th>Priority</th>
                  <th>Service</th>
                  <th>Status</th>
                  <th>Boot</th>
                  <th style="text-align:right">Actions</th>
                </tr>
              </thead>
              <tbody>
                ${filtered.length === 0 ? `<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:24px">No matching services.</td></tr>` : filtered.map((s) => {
                  const dis = busyName === s.name ? 'disabled' : '';
                  return `
                    <tr>
                      <td class="mono">${s.start}</td>
                      <td><b>${esc(s.name)}</b></td>
                      <td><span class="badge ${s.running ? 'good' : ''}">${s.running ? 'Running' : 'Stopped'}</span></td>
                      <td>
                        <button type="button" class="btn st-act" data-name="${esc(s.name)}" data-act="${s.enabled ? 'disable' : 'enable'}"
                          style="padding:4px 10px;font-size:12px;${s.enabled ? 'color:var(--good)' : ''}" ${dis || (s.protected && s.enabled ? 'disabled' : '')}>
                          ${s.enabled ? 'Enabled' : 'Disabled'}
                        </button>
                      </td>
                      <td style="text-align:right;white-space:nowrap">
                        <button type="button" class="btn st-act" data-name="${esc(s.name)}" data-act="start" style="padding:4px 9px;font-size:12px" ${dis}>Start</button>
                        <button type="button" class="btn st-act" data-name="${esc(s.name)}" data-act="restart" style="padding:4px 9px;font-size:12px" ${dis}>Restart</button>
                        ${s.protected ? '' : `<button type="button" class="btn st-act" data-name="${esc(s.name)}" data-act="stop" style="padding:4px 9px;font-size:12px;color:var(--crit)" ${dis}>Stop</button>`}
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    };

    const onClick = (ev) => {
      if (ev.target.closest('.st-refresh')) { load(); return; }
      const b = ev.target.closest('.st-act');
      if (b) act(b.dataset.name, b.dataset.act);
    };

    const onInput = (ev) => {
      if (ev.target.classList.contains('st-search')) {
        search = ev.target.value;
        const pos = ev.target.selectionStart;
        render();
        const el = container.querySelector('.st-search');
        if (el) { el.focus(); el.setSelectionRange(pos, pos); }
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('input', onInput);
    render();
    load();

    return () => {
      container.removeEventListener('click', onClick);
      container.removeEventListener('input', onInput);
    };
  }
};
