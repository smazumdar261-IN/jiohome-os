// Jio Home OS Plugin: Scheduled Tasks (Services -> cron)
export default {
  id: 'cron',
  title: 'Scheduled Tasks',
  group: 'Services',
  icon: 'i-clock',
  order: 20,
  commands: [
    { label: 'Scheduled Tasks (Cron)', run: (api) => api.navigate('cron') }
  ],

  mount(container, api) {
    let lines = [];
    let busy = false;
    let rawMode = false;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const load = async () => {
      try {
        const res = await api.ubus.call('file', 'read', { path: '/etc/crontabs/root' });
        lines = String(res?.data ?? '').split('\n');
        while (lines.length && lines[lines.length - 1] === '') lines.pop();
        render();
      } catch (e) {
        api.toast('Could not read crontab: ' + (e?.message || e));
      }
    };

    const saveText = async (content, msg = 'Scheduled tasks saved & cron restarted.') => {
      if (busy) return;
      busy = true;
      render();
      try {
        const out = content.endsWith('\n') || content === '' ? content : content + '\n';
        await api.ubus.call('file', 'write', { path: '/etc/crontabs/root', data: out });
        await api.ubus.call('file', 'exec', { command: '/etc/init.d/cron', params: ['restart'] });
        api.toast(msg);
        await load();
      } catch (e) {
        api.toast('Failed to save crontab: ' + (e?.message || e));
      } finally {
        busy = false;
        render();
      }
    };

    const parseJob = (line, idx) => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return null;
      const m = t.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/);
      if (!m) return null;
      return { idx, sched: m[1], cmd: m[2], raw: line };
    };

    const render = () => {
      const jobs = lines.map(parseJob).filter(Boolean);
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · Scheduled Tasks</div>
            <h1>Scheduled Tasks</h1>
            <p>Run commands automatically on a schedule without editing configuration files by hand.</p>
          </div>
          <div style="display:flex;gap:8px">
            <button type="button" class="btn cron-toggle-raw">${rawMode ? 'Guided View' : 'Edit Raw Crontab'}</button>
          </div>
        </div>

        ${rawMode ? `
          <div class="panel">
            <div class="panel-h"><h2>Raw Crontab (/etc/crontabs/root)</h2></div>
            <div class="panel-b">
              <textarea class="cron-raw mono" rows="10" style="width:100%">${esc(lines.join('\n'))}</textarea>
              <div class="form-actions" style="margin-top:12px">
                <button type="button" class="btn primary cron-save-raw" ${busy ? 'disabled' : ''}>${busy ? 'Saving…' : 'Save &amp; Apply'}</button>
              </div>
            </div>
          </div>
        ` : `
          <div class="panel" style="margin-bottom:16px">
            <div class="panel-h"><h2>Add Quick Task</h2></div>
            <div class="panel-b">
              <div class="form-row">
                <div class="lbl">Frequency</div>
                <div class="ctl" style="display:flex;gap:8px;flex-wrap:wrap">
                  <select class="cron-preset">
                    <option value="*/15 * * * *">Every 15 minutes</option>
                    <option value="0 * * * *">Every hour</option>
                    <option value="0 */6 * * *">Every 6 hours</option>
                    <option value="0 3 * * *">Daily at 03:00 AM</option>
                    <option value="custom">Custom expression…</option>
                  </select>
                  <input type="text" class="cron-expr mono" value="*/15 * * * *" placeholder="m h dom mon dow" style="max-width:190px" />
                </div>
              </div>
              <div class="form-row">
                <div class="lbl">Command</div>
                <div class="ctl"><input type="text" class="cron-cmd mono" placeholder="e.g. /usr/sbin/wifi-channel-optimizer auto >/dev/null 2>&1" /></div>
              </div>
              <div class="form-actions">
                <button type="button" class="btn primary cron-add" ${busy ? 'disabled' : ''}>Add Scheduled Task</button>
              </div>
            </div>
          </div>

          <div class="panel">
            <div class="panel-h"><h2>Active Tasks (${jobs.length})</h2></div>
            <div class="panel-b" style="overflow-x:auto">
              ${jobs.length === 0 ? `<p class="hint" style="margin:0">No scheduled tasks configured.</p>` : `
                <table class="clients">
                  <thead><tr><th>Schedule</th><th>Command</th><th style="text-align:right">Action</th></tr></thead>
                  <tbody>
                    ${jobs.map((j) => `
                      <tr>
                        <td class="mono" style="white-space:nowrap">${esc(j.sched)}</td>
                        <td class="mono" style="font-size:12px">${esc(j.cmd)}</td>
                        <td style="text-align:right"><button type="button" class="btn cron-del" data-idx="${j.idx}" style="color:var(--crit);padding:5px 10px;font-size:12px" ${busy ? 'disabled' : ''}>Remove</button></td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              `}
            </div>
          </div>
        `}
      `;
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('cron-preset')) {
        const expr = container.querySelector('.cron-expr');
        if (expr && ev.target.value !== 'custom') expr.value = ev.target.value;
      }
    };

    const onClick = (ev) => {
      if (ev.target.closest('.cron-toggle-raw')) {
        rawMode = !rawMode;
        render();
        return;
      }
      if (ev.target.closest('.cron-save-raw')) {
        const txt = container.querySelector('.cron-raw')?.value ?? '';
        saveText(txt);
        return;
      }
      if (ev.target.closest('.cron-add')) {
        const expr = (container.querySelector('.cron-expr')?.value || '').trim();
        const cmd = (container.querySelector('.cron-cmd')?.value || '').trim();
        if (!expr || expr.split(/\s+/).length !== 5) { api.toast('Enter a 5-field cron schedule'); return; }
        if (!cmd) { api.toast('Enter a command to run'); return; }
        saveText([...lines, `${expr} ${cmd}`].join('\n'), 'Scheduled task added.');
        return;
      }
      const del = ev.target.closest('.cron-del');
      if (del) {
        const idx = Number(del.dataset.idx);
        const next = lines.filter((_, i) => i !== idx);
        saveText(next.join('\n'), 'Scheduled task removed.');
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
