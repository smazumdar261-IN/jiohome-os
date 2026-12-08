// Jio Home OS Plugin: Router Terminal (SYSTEM & TOOLS -> Embedded LuCI ttyd + Quick Shell Console)
export default {
  id: 'terminal',
  title: 'Terminal',
  group: 'SYSTEM & TOOLS',
  icon: 'jio-nav-terminal',
  order: 34,
  commands: [
    { label: 'Terminal (Router Shell)', run: (api) => api.navigate('terminal') }
  ],

  mount(container, api) {
    let alive = true;
    let mode = 'ttyd'; // 'ttyd' (embedded interactive PTY matching LuCI) | 'console' (RPCD term_exec)
    let ttydUrl = `${location.protocol === 'https:' ? 'https' : 'http'}://${location.hostname}:7681/`;
    let probeState = 'checking'; // 'checking' | 'ok' | 'untrusted' | 'mixed'
    let frameKey = 1;

    let history = [];
    let histIdx = -1;
    let lines = ['Quick shell console ready. Switch to "Live Terminal (ttyd)" for full interactive PTY login.'];
    let busy = false;

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const presets = [
      'uname -a',
      'uptime',
      'wg show',
      'free -m',
      'df -h /overlay /tmp',
      'logread -l 25'
    ];

    const probeTtyd = async () => {
      if (location.protocol === 'https:' && ttydUrl.startsWith('http://')) {
        probeState = 'mixed';
        if (alive) render();
        return;
      }
      probeState = 'checking';
      try {
        await fetch(ttydUrl, { mode: 'no-cors', cache: 'no-store' });
        probeState = 'ok';
      } catch {
        probeState = 'untrusted';
      }
      if (alive) render();
    };

    const initConfig = async () => {
      try {
        const res = await api.ubus.call('uci', 'get', { config: 'ttyd' });
        const vals = Object.values(res?.values || {}).find((v) => v?.['.type'] === 'ttyd') || {};
        const port = String(vals.port || '7681');
        const ssl = String(vals.ssl || '0') === '1';
        const override = vals.url_override ? String(vals.url_override) : '';
        if (override) {
          ttydUrl = override;
        } else {
          const scheme = ssl ? 'https' : 'http';
          ttydUrl = `${scheme}://${location.hostname}:${port}/`;
        }
      } catch {
        // Keep default protocol + :7681 fallback
      }
      if (alive) probeTtyd();
    };

    const runCmd = async (rawCmd) => {
      const cmd = String(rawCmd || '').trim();
      if (!cmd || busy) return;
      if (cmd === 'clear') {
        lines = [];
        render();
        return;
      }
      history = [cmd, ...history.filter((x) => x !== cmd)].slice(0, 50);
      histIdx = -1;
      lines.push(`root@router:~# ${cmd}`);
      busy = true;
      render();
      try {
        const res = await api.ubus.call('openwrt.services', 'term_exec', { cmd });
        if (!alive) return;
        const out = String(res?.output ?? '').replace(/\s+$/, '');
        if (out) lines.push(out);
        if (res && res.ok === false && res.code != null) {
          lines.push(`[exit ${res.code}]`);
        }
      } catch (e) {
        if (alive) lines.push(`Error: ${e?.message || e}`);
      } finally {
        busy = false;
        if (alive) {
          render();
          const outEl = container.querySelector('.term-out');
          if (outEl) outEl.scrollTop = outEl.scrollHeight;
          const inp = container.querySelector('.term-in');
          if (inp) inp.focus();
        }
      }
    };

    const render = () => {
      if (!alive) return;
      const seg = `
        <div class="seg" style="margin-bottom:16px">
          <button type="button" class="${mode === 'ttyd' ? 'active' : ''}" data-term-mode="ttyd">Live Terminal (ttyd)</button>
          <button type="button" class="${mode === 'console' ? 'active' : ''}" data-term-mode="console">Quick Shell Console</button>
        </div>`;

      if (mode === 'ttyd') {
        const helperBanner = probeState === 'untrusted' ? `
          <div class="panel" style="margin-bottom:14px;border-color:rgba(245,158,11,.45)">
            <div class="panel-b" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
              <div style="font-size:13px;line-height:1.45">
                <strong>Browser SSL trust required for port 7681:</strong> Click <b>Open &amp; Trust Terminal</b> once to accept the router certificate on port 7681, then click <b>Reload Embed</b>.
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <a class="btn primary" style="text-decoration:none" href="${esc(ttydUrl)}" target="_blank" rel="noopener">Open &amp; Trust Terminal</a>
                <button type="button" class="btn term-retry">Reload Embed</button>
              </div>
            </div>
          </div>` : (probeState === 'mixed' ? `
          <div class="panel" style="margin-bottom:14px;border-color:rgba(245,158,11,.45)">
            <div class="panel-b" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
              <div style="font-size:13px;line-height:1.45">
                Terminal service is running over HTTP while this UI uses HTTPS. Open it in a new tab or use <b>Quick Shell Console</b>.
              </div>
              <a class="btn primary" style="text-decoration:none" href="${esc(ttydUrl)}" target="_blank" rel="noopener">Open Live Terminal</a>
            </div>
          </div>` : '');

        container.innerHTML = `
          <style>
            a.btn,a.btn:hover{text-decoration:none}
            .term-frame-wrap{background:#06131f;border:1px solid rgba(47,208,224,.28);border-radius:var(--radius);overflow:hidden;box-shadow:0 12px 32px rgba(0,0,0,.18)}
            .term-iframe{width:100%;height:62vh;min-height:500px;border:0;display:block;background:#000}
          </style>
          <div class="page-head">
            <div>
              <div class="breadcrumb">System &amp; Tools · Terminal</div>
              <h1>Terminal</h1>
              <p>Interactive router PTY terminal session powered by ttyd.</p>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="button" class="btn term-retry">Reload</button>
              <a class="btn primary" style="text-decoration:none" href="${esc(ttydUrl)}" target="_blank" rel="noopener">Open in New Tab</a>
            </div>
          </div>
          ${seg}
          ${helperBanner}
          ${probeState !== 'mixed' ? `
          <div class="term-frame-wrap">
            <iframe class="term-iframe" key="${frameKey}" src="${esc(ttydUrl)}" title="Router Terminal" allow="clipboard-read; clipboard-write"></iframe>
          </div>` : ''}`;
        return;
      }

      container.innerHTML = `
        <style>
          .term-box{background:#06131f;color:#d8edf9;border:1px solid rgba(47,208,224,.28);border-radius:var(--radius);overflow:hidden}
          .term-out{padding:14px 16px;min-height:320px;max-height:58vh;overflow-y:auto;margin:0;font-size:12.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
          .term-bar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-top:1px solid rgba(47,208,224,.2);background:#04101a}
          .term-in{flex:1;background:transparent;border:0;color:#ffffff;font-size:13px;outline:none}
          .term-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px}
          .term-chip{padding:4px 10px;border-radius:999px;font-size:11.5px;cursor:pointer;border:1px solid var(--line);background:var(--panel-2);color:var(--ink-dim)}
          .term-chip:hover{border-color:var(--accent);color:var(--ink)}
          a.btn,a.btn:hover{text-decoration:none}
        </style>
        <div class="page-head">
          <div>
            <div class="breadcrumb">System &amp; Tools · Terminal</div>
            <h1>Terminal</h1>
            <p>Quick command runner or switch to Live Terminal for interactive PTY access.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn term-clear">Clear</button>
            <a class="btn primary" style="text-decoration:none" href="${esc(ttydUrl)}" target="_blank" rel="noopener">Open in New Tab</a>
          </div>
        </div>
        ${seg}
        <div class="term-chips">
          ${presets.map((c) => `<button type="button" class="term-chip mono" data-cmd="${esc(c)}" ${busy ? 'disabled' : ''}>${esc(c)}</button>`).join('')}
        </div>
        <div class="term-box">
          <pre class="term-out mono">${esc(lines.join('\n'))}</pre>
          <form class="term-bar">
            <span class="mono" style="color:#22dce8;font-weight:700">root@gateway:~#</span>
            <input type="text" class="term-in mono" placeholder="Enter command (press Enter to run, Up/Down for history)…" autocomplete="off" autocapitalize="none" spellcheck="false" ${busy ? 'disabled' : ''} />
            <button type="submit" class="btn primary" style="padding:6px 14px;font-size:12.5px" ${busy ? 'disabled' : ''}>${busy ? 'Running…' : 'Run'}</button>
          </form>
        </div>
      `;
    };

    const onClick = (ev) => {
      const mBtn = ev.target.closest('button[data-term-mode]');
      if (mBtn) {
        mode = mBtn.dataset.termMode;
        render();
        if (mode === 'ttyd') probeTtyd();
        return;
      }
      if (ev.target.closest('.term-retry')) {
        frameKey++;
        probeTtyd();
        return;
      }
      if (ev.target.closest('.term-clear')) {
        lines = [];
        render();
        return;
      }
      const chip = ev.target.closest('.term-chip');
      if (chip) {
        runCmd(chip.dataset.cmd);
      }
    };

    const onSubmit = (ev) => {
      if (ev.target.classList.contains('term-bar')) {
        ev.preventDefault();
        const inp = container.querySelector('.term-in');
        runCmd(inp?.value || '');
      }
    };

    const onKeyDown = (ev) => {
      if (!ev.target.classList.contains('term-in')) return;
      if (ev.key === 'ArrowUp' && history.length) {
        ev.preventDefault();
        histIdx = Math.min(history.length - 1, histIdx + 1);
        ev.target.value = history[histIdx] || '';
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        histIdx = histIdx - 1;
        ev.target.value = histIdx >= 0 ? (history[histIdx] || '') : '';
      } else if (ev.ctrlKey && ev.key.toLowerCase() === 'l') {
        ev.preventDefault();
        lines = [];
        render();
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('submit', onSubmit);
    container.addEventListener('keydown', onKeyDown);
    render();
    initConfig();

    return () => {
      alive = false;
      container.removeEventListener('click', onClick);
      container.removeEventListener('submit', onSubmit);
      container.removeEventListener('keydown', onKeyDown);
    };
  }
};
