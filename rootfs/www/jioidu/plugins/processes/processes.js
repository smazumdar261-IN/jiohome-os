// Jio Home OS Plugin: Processes (Services -> Live Processes)
export default {
  id: 'processes',
  title: 'Processes',
  group: 'Services',
  icon: 'i-cpu',
  order: 70,
  commands: [
    { label: 'Running Processes', run: (api) => api.navigate('processes') }
  ],

  mount(container, api) {
    let procs = [];
    let search = '';
    let autoRefresh = true;
    let timer = null;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const load = async () => {
      try {
        const res = await api.ubus.call('openwrt.services', 'proc_list', {});
        procs = (res?.processes || []).filter((p) => !p.cmd.startsWith('[') || search.trim() !== '');
        const act = document.activeElement;
        if (!act || !act.classList.contains('pr-search')) render();
      } catch {}
    };

    const signal = async (pid, sig) => {
      try {
        const res = await api.ubus.call('openwrt.services', 'proc_signal', { pid: Number(pid), sig });
        api.toast(res?.ok ? `Sent SIG${sig} to PID ${pid}` : (res?.error || 'Signal failed'));
        await load();
        render();
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      }
    };

    const render = () => {
      const q = search.trim().toLowerCase();
      const rows = procs.filter((p) => !q || String(p.pid).includes(q) || p.cmd.toLowerCase().includes(q) || p.user.toLowerCase().includes(q));
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · Processes</div>
            <h1>Processes</h1>
            <p>View running system processes and memory allocation, or terminate hung tasks cleanly.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer">
              <input type="checkbox" class="pr-auto" ${autoRefresh ? 'checked' : ''} /> Auto-refresh
            </label>
            <button type="button" class="btn pr-refresh">Refresh</button>
          </div>
        </div>

        <div class="panel">
          <div class="panel-h">
            <h2>Processes (${rows.length})</h2>
            <input type="search" class="pr-search tsearch" placeholder="Filter by PID, user, or command…" value="${esc(search)}" style="margin-left:auto" />
          </div>
          <div class="panel-b" style="overflow-x:auto">
            <table class="clients">
              <thead><tr><th>PID</th><th>User</th><th>VSZ</th><th>Stat</th><th>Command</th><th style="text-align:right">Signal</th></tr></thead>
              <tbody>
                ${rows.map((p) => `
                  <tr>
                    <td class="mono">${p.pid}</td>
                    <td>${esc(p.user)}</td>
                    <td class="mono">${esc(p.vsz)} KB</td>
                    <td class="mono">${esc(p.stat)}</td>
                    <td class="mono" style="font-size:12px;max-width:460px;word-break:break-word">${esc(p.cmd)}</td>
                    <td style="text-align:right;white-space:nowrap">
                      ${p.pid > 1 && !p.cmd.startsWith('[') ? `
                        <button type="button" class="btn pr-sig" data-pid="${p.pid}" data-sig="TERM" style="padding:4px 8px;font-size:11.5px">Terminate</button>
                        <button type="button" class="btn pr-sig" data-pid="${p.pid}" data-sig="KILL" style="padding:4px 8px;font-size:11.5px;color:var(--crit)">Kill</button>
                      ` : ''}
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    };

    const resetTimer = () => {
      if (timer) { clearInterval(timer); timer = null; }
      if (autoRefresh) timer = setInterval(load, 4000);
    };

    const onClick = (ev) => {
      if (ev.target.closest('.pr-refresh')) { load(); return; }
      const b = ev.target.closest('.pr-sig');
      if (b) signal(b.dataset.pid, b.dataset.sig);
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('pr-auto')) {
        autoRefresh = ev.target.checked;
        resetTimer();
      }
    };

    const onInput = (ev) => {
      if (ev.target.classList.contains('pr-search')) {
        search = ev.target.value;
        const pos = ev.target.selectionStart;
        render();
        const el = container.querySelector('.pr-search');
        if (el) { el.focus(); el.setSelectionRange(pos, pos); }
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    container.addEventListener('input', onInput);
    render();
    load();
    resetTimer();

    return () => {
      if (timer) clearInterval(timer);
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
      container.removeEventListener('input', onInput);
    };
  }
};
