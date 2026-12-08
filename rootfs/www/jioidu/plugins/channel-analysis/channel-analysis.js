// Jio Home OS Plugin: Channel Analysis (LuCI-Parity Interactive SVG Spectrum + Optimizer)
export default {
  id: 'channel-analysis',
  title: 'Channel Analysis',
  group: 'Services',
  icon: 'i-qos',
  order: 60,
  commands: [
    { label: 'Channel Analysis (Live Wi-Fi Spectrum)', run: (api) => api.navigate('channel-analysis') }
  ],

  mount(container, api) {
    let radios = [];
    let activeDev = '';
    let scanByDev = {};
    let colorByBssid = {};
    let scanning = false;
    let optBusy = false;
    let optOut = '';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // Deterministic pleasant color per BSSID (matches LuCI's color spread)
    const colorFor = (bssid, isLocal) => {
      if (isLocal) return '#8ec07c';
      const key = String(bssid || '00:00:00:00:00:00').toUpperCase();
      if (colorByBssid[key]) return colorByBssid[key];
      let hash = 2166136261;
      for (let i = 0; i < key.length; i++) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const hue = Math.abs(hash) % 360;
      const col = `hsl(${hue}, 70%, 62%)`;
      colorByBssid[key] = col;
      return col;
    };

    const parseWidth = (res) => {
      let cw = 2; // units match LuCI's 2 = 20 MHz, 4 = 40 MHz, 8 = 80 MHz, 16 = 160 MHz
      let label = '20 MHz';
      let centers = [res.channel];
      const ht = res.ht_operation;
      const vht = res.vht_operation;
      const he = res.he_operation;

      if (ht) {
        if (ht.channel_width === 2040) {
          if (ht.secondary_channel_offset === 'below') {
            label = '40 MHz';
            cw = 4;
            centers = [res.channel - 2];
          } else if (ht.secondary_channel_offset === 'above') {
            label = '40 MHz';
            cw = 4;
            centers = [res.channel + 2];
          } else {
            label = '20 MHz (40 MHz Intolerant)';
          }
        } else if (ht.channel_width === 40) {
          label = '40 MHz';
          cw = 4;
        }
      }
      if (vht && vht.channel_width > 20) {
        if (vht.center_freq_1) centers = [vht.center_freq_1];
        cw = Math.max(2, vht.channel_width / 10);
        label = `${vht.channel_width} MHz`;
        if (vht.channel_width === 160 && vht.center_freq_2) centers.push(vht.center_freq_2);
      }
      if (he && he.channel_width > 20) {
        if (he.center_freq_1) centers = [he.center_freq_1];
        cw = Math.max(2, he.channel_width / 10);
        label = `${he.channel_width} MHz`;
        if (he.channel_width === 160 && he.center_freq_2) centers.push(he.center_freq_2);
      }
      if (res.htmode) {
        const m = String(res.htmode).match(/(\d+)/);
        if (m) {
          const mhz = Number(m[1]);
          if (mhz >= 40) { cw = mhz / 10; label = `${mhz} MHz`; }
        }
      }
      return { cw, label, centers };
    };

    const signalBarsSvg = (sig) => {
      const s = Number(sig) || -100;
      const q = s <= -100 ? 0 : (s >= -50 ? 100 : Math.round((s + 100) * 2));
      const bars = q >= 75 ? 4 : q >= 50 ? 3 : q >= 25 ? 2 : 1;
      return `<svg width="16" height="12" viewBox="0 0 16 12" style="vertical-align:middle;margin-right:5px">
        ${[0, 1, 2, 3].map((i) => {
          const h = 3 + i * 2.5;
          const active = i < bars;
          return `<rect x="${i * 4}" y="${12 - h}" width="2.5" height="${h}" rx="0.6" fill="${active ? 'var(--accent)' : 'var(--line)'}"/>`;
        }).join('')}
      </svg>`;
    };

    const buildGraphSvg = (radio, entries) => {
      const channels = radio.channels && radio.channels.length ? radio.channels : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
      const is2g = radio.band === 2;
      const W = 1000, H = 370;
      const cols = is2g ? channels.length + 3 : channels.length * 4;
      const step = (W - 2) / Math.max(1, cols);

      const offsetTbl = {};
      const gridLines = [];
      const chanTexts = [];
      let cur = step;

      gridLines.push(`<line x1="${cur.toFixed(1)}" y1="0" x2="${cur.toFixed(1)}" y2="${H}" stroke="currentColor" stroke-opacity="0.16" stroke-dasharray="2,3"/>`);
      for (let i = 0; i < channels.length; i++) {
        const ch = channels[i];
        offsetTbl[ch] = cur + step;
        const lineX = is2g ? cur + step : cur + step;
        gridLines.push(`<line x1="${lineX.toFixed(1)}" y1="0" x2="${lineX.toFixed(1)}" y2="${H}" stroke="currentColor" stroke-opacity="0.14" stroke-dasharray="2,3"/>`);
        const lblX = is2g ? (cur + step - 4) : (ch < 100 ? cur + step - 7 : cur + step - 11);
        chanTexts.push(`<text x="${lblX.toFixed(1)}" y="16" fill="var(--muted)" font-size="11.5" font-weight="600">${ch}</text>`);
        cur += is2g ? step : step * 4;
      }

      const yLines = [
        { pct: 0.25, label: '-25 dBm' },
        { pct: 0.50, label: '-50 dBm' },
        { pct: 0.75, label: '-75 dBm' },
        { pct: 0.90, label: '-90 dBm' }
      ];

      // Draw weak signals first so strong ones stack cleanly on top
      const sorted = [...entries].sort((a, b) => (Number(a.signal) || -100) - (Number(b.signal) || -100));
      const shapes = [];
      for (const ap of sorted) {
        const sig = Math.max(-99, Math.min(-5, Number(ap.signal) || -90));
        const topY = Math.max(24, Math.min(H - 6, Math.abs(sig) * 3.7));
        const col = ap._color;
        for (const cCh of ap._width.centers) {
          const cx = offsetTbl[cCh];
          if (cx == null) continue;
          const cw = ap._width.cw;
          const x0 = cx - step * cw;
          const x1 = cx - step * (cw - 1);
          const x2 = cx + step * (cw - 1);
          const x3 = cx + step * cw;
          const pts = `${x0.toFixed(1)},${H} ${x1.toFixed(1)},${topY.toFixed(1)} ${x2.toFixed(1)},${topY.toFixed(1)} ${x3.toFixed(1)},${H}`;
          shapes.push(`<polyline points="${pts}" fill="${col}" fill-opacity="0.28" stroke="${col}" stroke-width="1.2"/>`);

          if (cw > 2 && offsetTbl[ap.channel] != null) {
            const mx = offsetTbl[ap.channel];
            const mpts = `${(mx - step * 2).toFixed(1)},${H} ${(mx - step).toFixed(1)},${topY.toFixed(1)} ${(mx + step).toFixed(1)},${topY.toFixed(1)} ${(mx + step * 2).toFixed(1)},${H}`;
            shapes.push(`<polyline points="${mpts}" fill="${col}" fill-opacity="0.22"/>`);
          }
        }
        const tx = offsetTbl[ap.channel];
        if (tx != null) {
          shapes.push(`<text x="${Math.max(12, Math.min(W - 90, tx - step)).toFixed(1)}" y="${Math.max(18, topY - 4).toFixed(1)}" fill="${col}" font-size="11.5" font-weight="600" style="text-shadow:0 1px 2px rgba(0,0,0,.7)">${esc(ap.ssid || '(hidden)')}</text>`);
        }
      }

      return `
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:360px;display:block;color:var(--ink)" preserveAspectRatio="none">
          ${yLines.map((y) => {
            const yp = (y.pct * H).toFixed(1);
            return `<line x1="0" y1="${yp}" x2="${W}" y2="${yp}" stroke="currentColor" stroke-opacity="0.14"/>
                    <text x="8" y="${Number(yp) - 4}" fill="var(--muted)" font-size="11">${y.label}</text>`;
          }).join('')}
          ${gridLines.join('')}
          ${chanTexts.join('')}
          ${shapes.join('')}
        </svg>
      `;
    };

    const load = async (targetDev = activeDev) => {
      scanning = true;
      render();
      try {
        const res = await api.ubus.call('openwrt.services', 'wifi_scan', targetDev ? { device: targetDev } : {});
        const list = Array.isArray(res?.radios) ? res.radios : [];
        if (list.length) {
          radios = list;
          if (!activeDev || !radios.some((r) => r.dev === activeDev)) {
            activeDev = radios[0].dev;
          }
          for (const r of radios) {
            if (Array.isArray(r.results) && (r.results.length > 0 || r.dev === activeDev)) {
              scanByDev[r.dev] = r.results;
            }
          }
          // If first tab just loaded without results for activeDev, fetch that radio specifically
          const cur = radios.find((r) => r.dev === activeDev);
          if (cur && (!scanByDev[activeDev] || !scanByDev[activeDev].length) && targetDev !== activeDev) {
            const r2 = await api.ubus.call('openwrt.services', 'wifi_scan', { device: activeDev });
            const matched = (r2?.radios || []).find((x) => x.dev === activeDev);
            if (matched) scanByDev[activeDev] = matched.results || [];
          }
        }
      } catch (e) {
        api.toast('Scan error: ' + (e?.message || e));
      } finally {
        scanning = false;
        render();
      }
    };

    const optimize = async () => {
      if (optBusy) return;
      optBusy = true;
      render();
      try {
        const res = await api.ubus.call('openwrt.services', 'wifi_optimize', {});
        optOut = res?.output || res?.error || 'Channel optimization check finished.';
        api.toast(res?.ok ? 'Channels checked & optimized.' : optOut);
        await load(activeDev);
      } catch (e) {
        api.toast('Optimizer failed: ' + (e?.message || e));
      } finally {
        optBusy = false;
        render();
      }
    };

    const render = () => {
      const radio = radios.find((r) => r.dev === activeDev) || radios[0];
      const rawResults = (radio && scanByDev[radio.dev]) || [];
      const entries = [];

      if (radio?.local_info) {
        const loc = {
          ...radio.local_info,
          ssid: 'Local Interface',
          _isLocal: true,
          _color: colorFor(radio.local_info.bssid, true),
          _width: parseWidth(radio.local_info)
        };
        entries.push(loc);
      }
      for (const r of rawResults) {
        entries.push({
          ...r,
          _isLocal: false,
          _color: colorFor(r.bssid, false),
          _width: parseWidth(r)
        });
      }

      const tableRows = [...entries].sort((a, b) => {
        if (a._isLocal !== b._isLocal) return a._isLocal ? -1 : 1;
        return (Number(b.signal) || -100) - (Number(a.signal) || -100);
      });

      container.innerHTML = `
        <style>
          .ca-graph-box{background:var(--panel-2);border:1px solid var(--line);border-radius:var(--radius);padding:10px 10px 4px;margin-bottom:16px;overflow:hidden}
          .ca-sig{display:inline-flex;align-items:center;padding:3px 9px;border-radius:7px;background:var(--panel-2);border:1px solid var(--line);font-size:12px;font-weight:600}
        </style>
        <div class="page-head">
          <div>
            <div class="breadcrumb">Services · Channel Analysis</div>
            <h1>Channel Analysis</h1>
            <p>Live spectrum occupancy by channel width and signal strength across your radios.</p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button type="button" class="btn ca-scan" ${scanning ? 'disabled' : ''}>${scanning ? 'Scanning…' : 'Refresh Channels'}</button>
            <button type="button" class="btn primary ca-opt" ${optBusy ? 'disabled' : ''}>${optBusy ? 'Optimizing…' : 'Auto-Optimize Channels'}</button>
          </div>
        </div>

        ${radios.length ? `
          <div class="seg" style="margin-bottom:16px">
            ${radios.map((r) => `<button type="button" class="${r.dev === activeDev ? 'active' : ''}" data-radio="${esc(r.dev)}">${esc(r.title)}</button>`).join('')}
          </div>
        ` : ''}

        ${optOut ? `<div class="panel" style="margin-bottom:16px"><div class="panel-b mono" style="font-size:12.5px">${esc(optOut)}</div></div>` : ''}

        <div class="ca-graph-box">
          ${radio ? buildGraphSvg(radio, entries) : `<div style="padding:48px;text-align:center;color:var(--muted)">Loading wireless spectrum…</div>`}
        </div>

        <div class="panel">
          <div class="panel-h">
            <h2>Detected Networks (${tableRows.length})</h2>
            <span class="sub">${radio ? esc(radio.title) : ''}</span>
          </div>
          <div class="panel-b" style="overflow-x:auto">
            <table class="clients">
              <thead>
                <tr>
                  <th>Signal</th>
                  <th>SSID</th>
                  <th>Channel</th>
                  <th>Channel Width</th>
                  <th>Mode</th>
                  <th>BSSID</th>
                </tr>
              </thead>
              <tbody>
                ${tableRows.length === 0 ? `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:20px">${scanning ? 'Starting wireless scan…' : 'No networks detected.'}</td></tr>` : tableRows.map((ap) => `
                  <tr>
                    <td><span class="ca-sig mono">${signalBarsSvg(ap.signal)}${Number(ap.signal) || -100} dBm</span></td>
                    <td>
                      <span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${ap._color};margin-right:7px"></span>
                      <b>${ap.ssid ? esc(ap.ssid) : '<em style="color:var(--muted)">(hidden)</em>'}</b>
                      ${ap._isLocal && ap.essid ? `<span class="hint" style="margin-left:6px">(${esc(ap.essid)})</span>` : ''}
                    </td>
                    <td class="mono">${ap.channel || '—'}</td>
                    <td class="mono">${esc(ap._width.label)}</td>
                    <td>${esc(ap.mode || 'Master')}</td>
                    <td class="mono" style="font-size:12px">${esc(String(ap.bssid || '—').toUpperCase())}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    };

    const onClick = (ev) => {
      if (ev.target.closest('.ca-scan')) { load(activeDev); return; }
      if (ev.target.closest('.ca-opt')) { optimize(); return; }
      const tab = ev.target.closest('button[data-radio]');
      if (tab) {
        activeDev = tab.dataset.radio;
        if (!scanByDev[activeDev] || !scanByDev[activeDev].length) {
          load(activeDev);
        } else {
          render();
        }
      }
    };

    container.addEventListener('click', onClick);
    load('');

    return () => {
      container.removeEventListener('click', onClick);
    };
  }
};
