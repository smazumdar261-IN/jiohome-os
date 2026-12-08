// Jio Home OS Plugin: Wireless + Smart Connect + Multi-SSID Manager
export default {
  id: 'wireless',
  title: 'Wireless',
  group: 'Advanced Settings',
  icon: 'i-wifi',
  order: 10,
  commands: [
    { label: 'Wireless, Smart Connect & Multi-SSID', run: (api) => api.navigate('wireless') }
  ],

  mount(container, api) {
    let cleanup = null;
    let busy = false;
    let showKey = false;
    let showAdd = false;
    let allRadios = [];
    let allIfaces = [];
    let sc = { enabled: false, ssid: '', encryption: 'sae-mixed', key: '', radio2: null, radio5: null, iface2: null, iface5: null, usteerId: null, mismatchHint: '' };

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const loadWireless = async () => {
      try {
        const [wRes, uRes] = await Promise.all([
          api.ubus.call('uci', 'get', { config: 'wireless' }),
          api.ubus.call('uci', 'get', { config: 'usteer' }).catch(() => ({}))
        ]);
        const w = wRes?.values ?? wRes ?? {};
        allRadios = [];
        allIfaces = [];
        for (const [k, v] of Object.entries(w)) {
          if (!v || typeof v !== 'object') continue;
          if (v['.type'] === 'wifi-device') allRadios.push({ id: k, ...v });
          if (v['.type'] === 'wifi-iface') allIfaces.push({ id: k, ...v });
        }
        const pickPrimary = (band) => {
          const dev = allRadios.find((d) => String(d.band || '').toLowerCase() === band);
          if (!dev) return { dev: null, iface: null };
          const primary = allIfaces.find((i) => i.device === dev.id && i.id.startsWith('default_') && (i.mode === 'ap' || !i.mode))
            || allIfaces.find((i) => i.device === dev.id && i.network !== 'guest' && (i.mode === 'ap' || !i.mode))
            || allIfaces.find((i) => i.device === dev.id);
          return { dev, iface: primary || null };
        };
        const r2 = pickPrimary('2g');
        const r5 = pickPrimary('5g');
        const uVals = uRes?.values ?? uRes ?? {};
        const uEntry = Object.entries(uVals).find(([, v]) => v?.['.type'] === 'usteer');
        const uCfg = uEntry?.[1] || {};
        const usteerEnabled = uCfg.enabled === '1' || uCfg.enabled === 1;
        const uList = Array.isArray(uCfg.ssid_list) ? uCfg.ssid_list : (uCfg.ssid_list ? [uCfg.ssid_list] : []);
        const sameSsid = !!(r2.iface && r5.iface && r2.iface.ssid && r2.iface.ssid === r5.iface.ssid);
        const listMatches = !uList.length || (r2.iface && uList.includes(r2.iface.ssid));
        const unified = sameSsid && usteerEnabled && listMatches;

        let mismatchHint = '';
        if (sameSsid && usteerEnabled && !listMatches) {
          mismatchHint = `Band steering list is currently set to "${uList.join(', ')}" instead of "${r2.iface.ssid}". Click Save & Apply Smart Connect to activate real band steering.`;
        }

        sc = {
          enabled: unified,
          ssid: r5.iface?.ssid || r2.iface?.ssid || 'JioAirFiber',
          encryption: r5.iface?.encryption || r2.iface?.encryption || 'sae-mixed',
          key: r5.iface?.key || r2.iface?.key || '',
          radio2: r2.dev,
          radio5: r5.dev,
          iface2: r2.iface,
          iface5: r5.iface,
          usteerId: uEntry ? uEntry[0] : '@usteer[0]',
          mismatchHint
        };
        renderCards();
      } catch {}
    };

    const applySmartConnect = async () => {
      if (busy) return;
      const ssidInput = container.querySelector('.sc-ssid');
      const encSelect = container.querySelector('.sc-enc');
      const keyInput = container.querySelector('.sc-key');
      const ssid = (ssidInput?.value || sc.ssid).trim();
      const encryption = encSelect?.value || sc.encryption;
      const key = keyInput?.value ?? sc.key;

      if (!ssid) { api.toast('Enter a Wi-Fi name (SSID)'); return; }
      if (encryption !== 'none' && key.length < 8) { api.toast('Wi-Fi password must be at least 8 characters'); return; }

      busy = true;
      renderCards();
      try {
        if (sc.enabled) {
          for (const iface of [sc.iface2, sc.iface5]) {
            if (!iface) continue;
            await api.ubus.uciSet('wireless', iface.id, {
              ssid,
              encryption,
              key: encryption === 'none' ? '' : key,
              disabled: '0',
              ieee80211k: '1',
              ieee80211v: '1',
              bss_transition: '1'
            });
          }
          if (sc.usteerId) {
            await api.ubus.uciSet('usteer', sc.usteerId, {
              enabled: '1',
              band_steering_interval: '10000',
              band_steering_min_snr: '-78',
              roam_trigger_snr: '-80',
              assoc_steering: '1',
              ssid_list: [ssid]
            });
          }
          await api.ubus.uciApply();
          await api.ubus.call('openwrt.services', 'wifi_apply', {}).catch(() => {});
          api.toast('Smart Connect enabled & steering activated for "' + ssid + '"');
        } else {
          if (sc.iface5 && sc.iface2 && sc.iface5.ssid === sc.iface2.ssid) {
            await api.ubus.uciSet('wireless', sc.iface5.id, { ssid: sc.iface2.ssid + '_5G' });
          }
          if (sc.usteerId) {
            await api.ubus.uciSet('usteer', sc.usteerId, { enabled: '0' });
          }
          await api.ubus.uciApply();
          await api.ubus.call('openwrt.services', 'wifi_apply', {}).catch(() => {});
          api.toast('Smart Connect turned off — 2.4 GHz and 5 GHz separated');
        }
        await loadWireless();
        mountNative();
      } catch (e) {
        api.toast('Failed to apply Smart Connect: ' + (e?.message || e));
      } finally {
        busy = false;
        renderCards();
      }
    };

    const toggleSsid = async (id, disabled) => {
      if (busy) return;
      busy = true;
      renderCards();
      try {
        await api.ubus.uciSet('wireless', id, { disabled: disabled ? '1' : '0' });
        await api.ubus.uciApply();
        await api.ubus.call('openwrt.services', 'wifi_apply', {}).catch(() => {});
        api.toast(disabled ? 'SSID disabled.' : 'SSID enabled.');
        await loadWireless();
        mountNative();
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      } finally {
        busy = false;
        renderCards();
      }
    };

    const deleteSsid = async (id, name) => {
      if (busy || !window.confirm(`Remove Wi-Fi network "${name}"?`)) return;
      busy = true;
      renderCards();
      try {
        await api.ubus.uciDelete('wireless', id);
        await api.ubus.uciApply();
        await api.ubus.call('openwrt.services', 'wifi_apply', {}).catch(() => {});
        api.toast(`Removed SSID "${name}".`);
        await loadWireless();
        mountNative();
      } catch (e) {
        api.toast('Error: ' + (e?.message || e));
      } finally {
        busy = false;
        renderCards();
      }
    };

    const createSsid = async () => {
      if (busy) return;
      const ssid = (container.querySelector('.ms-ssid')?.value || '').trim();
      const device = container.querySelector('.ms-dev')?.value || allRadios[0]?.id || 'radio0';
      const network = container.querySelector('.ms-net')?.value || 'lan';
      const encryption = container.querySelector('.ms-enc')?.value || 'psk2';
      const key = container.querySelector('.ms-key')?.value || '';
      const isolate = container.querySelector('.ms-iso')?.checked ? '1' : '0';

      if (!ssid) { api.toast('Enter an SSID name'); return; }
      if (encryption !== 'none' && key.length < 8) { api.toast('Password must be at least 8 characters'); return; }

      busy = true;
      renderCards();
      try {
        await api.ubus.uciAdd('wireless', 'wifi-iface', undefined, {
          device,
          mode: 'ap',
          network,
          ssid,
          encryption,
          key: encryption === 'none' ? '' : key,
          isolate,
          disabled: '0'
        });
        await api.ubus.uciApply();
        await api.ubus.call('openwrt.services', 'wifi_apply', {}).catch(() => {});
        showAdd = false;
        api.toast(`Created Wi-Fi network "${ssid}".`);
        await loadWireless();
        mountNative();
      } catch (e) {
        api.toast('Failed to add SSID: ' + (e?.message || e));
      } finally {
        busy = false;
        renderCards();
      }
    };

    const renderCards = () => {
      const host = container.querySelector('.sc-host');
      if (!host) return;
      const ready = sc.iface2 && sc.iface5;
      const radioLabel = (devId) => {
        const r = allRadios.find((x) => x.id === devId);
        const b = String(r?.band || '').toLowerCase();
        return b === '5g' ? '5 GHz' : (b === '2g' ? '2.4 GHz' : devId);
      };
      host.innerHTML = `
        <div class="panel" style="margin-bottom:18px;border-left:4px solid var(--accent)">
          <div class="panel-h">
            <h2>Smart Connect (Unified 2.4 GHz &amp; 5 GHz)</h2>
            <span class="sub">${sc.enabled ? 'Active · Steering enabled' : (sc.mismatchHint ? 'Needs Save & Apply' : 'Off · Separate bands')}</span>
          </div>
          <div class="panel-b">
            ${sc.mismatchHint ? `<p style="margin:0 0 12px;padding:9px 12px;border-radius:9px;background:rgba(247,144,9,.12);border:1px solid rgba(247,144,9,.35);font-size:12.5px;color:var(--warn)">${esc(sc.mismatchHint)}</p>` : ''}
            <div class="form-row">
              <div class="lbl">Smart Connect
                <span class="hint">Uses one Wi-Fi name &amp; password across 2.4 GHz and 5 GHz and automatically steers devices to the fastest band (802.11k/v + usteer).</span>
              </div>
              <div class="ctl">
                <label class="toggle">
                  <input type="checkbox" class="sc-toggle" ${sc.enabled ? 'checked' : ''} ${busy || !ready ? 'disabled' : ''} />
                  <span class="track"></span><span class="knob"></span>
                </label>
              </div>
            </div>
            ${sc.enabled || sc.mismatchHint ? `
              <div class="form-row">
                <div class="lbl">Unified Wi-Fi Name (SSID)</div>
                <div class="ctl"><input type="text" class="sc-ssid" value="${esc(sc.ssid)}" /></div>
              </div>
              <div class="form-row">
                <div class="lbl">Security</div>
                <div class="ctl">
                  <select class="sc-enc">
                    <option value="sae-mixed" ${sc.encryption === 'sae-mixed' ? 'selected' : ''}>WPA2/WPA3-Personal (Recommended)</option>
                    <option value="sae" ${sc.encryption === 'sae' ? 'selected' : ''}>WPA3-Personal</option>
                    <option value="psk2" ${sc.encryption === 'psk2' ? 'selected' : ''}>WPA2-Personal</option>
                    <option value="none" ${sc.encryption === 'none' ? 'selected' : ''}>Open (no password)</option>
                  </select>
                </div>
              </div>
              <div class="form-row">
                <div class="lbl">Wi-Fi Password</div>
                <div class="ctl" style="display:flex;gap:8px;align-items:center">
                  <input type="${showKey ? 'text' : 'password'}" class="sc-key" value="${esc(sc.key)}" style="flex:1" />
                  <button type="button" class="btn sc-eye">${showKey ? 'Hide' : 'Show'}</button>
                </div>
              </div>
            ` : `
              <p class="hint" style="margin:6px 0 12px">Currently 2.4 GHz (${esc(sc.iface2?.ssid || '—')}) and 5 GHz (${esc(sc.iface5?.ssid || '—')}) are separate. Toggle Smart Connect on to unify them.</p>
            `}
            <div class="form-actions" style="margin-top:12px">
              <button type="button" class="btn primary sc-save" ${busy || !ready ? 'disabled' : ''}>${busy ? 'Applying…' : 'Save & Apply Smart Connect'}</button>
            </div>
          </div>
        </div>

        <div class="panel" style="margin-bottom:18px">
          <div class="panel-h">
            <h2>All Wi-Fi Networks (Multi-SSID · ${allIfaces.length})</h2>
            <button type="button" class="btn primary ms-add-toggle" style="margin-left:auto;padding:6px 12px;font-size:12.5px" ${busy ? 'disabled' : ''}>${showAdd ? 'Cancel' : '+ Add SSID'}</button>
          </div>
          <div class="panel-b" style="overflow-x:auto">
            ${showAdd ? `
              <div style="padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--panel-2);margin-bottom:14px">
                <div class="form-row">
                  <div class="lbl">SSID Name</div>
                  <div class="ctl"><input type="text" class="ms-ssid" placeholder="e.g. JioIoT or Office_5G" /></div>
                </div>
                <div class="form-row">
                  <div class="lbl">Radio Band</div>
                  <div class="ctl">
                    <select class="ms-dev">
                      ${allRadios.map((r) => `<option value="${esc(r.id)}">${esc(radioLabel(r.id))} (${esc(r.id)})</option>`).join('')}
                    </select>
                  </div>
                </div>
                <div class="form-row">
                  <div class="lbl">Network Zone</div>
                  <div class="ctl">
                    <select class="ms-net">
                      <option value="lan">LAN (Full local + internet access)</option>
                      <option value="guest">Guest (Internet only, isolated)</option>
                    </select>
                  </div>
                </div>
                <div class="form-row">
                  <div class="lbl">Security &amp; Password</div>
                  <div class="ctl" style="display:flex;gap:8px;flex-wrap:wrap">
                    <select class="ms-enc">
                      <option value="psk2">WPA2-Personal</option>
                      <option value="sae-mixed">WPA2/WPA3-Personal</option>
                      <option value="none">Open (No password)</option>
                    </select>
                    <input type="text" class="ms-key" placeholder="Password (min 8 chars)" style="flex:1;min-width:180px" />
                  </div>
                </div>
                <div class="form-row">
                  <div class="lbl">Client Isolation</div>
                  <div class="ctl"><label style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="ms-iso" /> Isolate wireless clients from talking to each other</label></div>
                </div>
                <div class="form-actions">
                  <button type="button" class="btn primary ms-create" ${busy ? 'disabled' : ''}>Create &amp; Apply SSID</button>
                </div>
              </div>
            ` : ''}

            <table class="clients">
              <thead><tr><th>SSID</th><th>Band</th><th>Network</th><th>Security</th><th>Status</th><th style="text-align:right">Actions</th></tr></thead>
              <tbody>
                ${allIfaces.map((i) => {
                  const isOff = i.disabled === '1';
                  const isCore = i.id === 'default_radio0' || i.id === 'default_radio1';
                  return `
                    <tr>
                      <td><b>${esc(i.ssid || '(Unnamed)')}</b><div class="hint mono">${esc(i.id)}</div></td>
                      <td>${esc(radioLabel(i.device))}</td>
                      <td>${esc(i.network || 'lan')}</td>
                      <td class="mono" style="font-size:12px">${esc(i.encryption || 'none')}</td>
                      <td><span class="badge ${isOff ? '' : 'good'}">${isOff ? 'Disabled' : 'Active'}</span></td>
                      <td style="text-align:right;white-space:nowrap">
                        <button type="button" class="btn ms-tog" data-id="${esc(i.id)}" data-dis="${isOff ? '0' : '1'}" style="padding:4px 10px;font-size:12px" ${busy ? 'disabled' : ''}>
                          ${isOff ? 'Enable' : 'Disable'}
                        </button>
                        ${isCore ? '' : `<button type="button" class="btn ms-del" data-id="${esc(i.id)}" data-name="${esc(i.ssid || i.id)}" style="padding:4px 10px;font-size:12px;color:var(--crit)" ${busy ? 'disabled' : ''}>Delete</button>`}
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

    const mountNative = () => {
      if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
      const slot = container.querySelector('.wl-slot');
      if (slot && window.__ut?.mount) cleanup = window.__ut.mount('wireless', slot);
    };

    container.innerHTML = `
      <div class="page-head">
        <div>
          <div class="breadcrumb">Advanced Settings · Wireless</div>
          <h1>Wireless</h1>
          <p>Use Smart Connect for automatic band steering, manage multiple SSIDs, or tune radio channels below.</p>
        </div>
      </div>
      <div class="sc-host"></div>
      <div class="wl-slot ut-embed"></div>
    `;

    const onClick = (ev) => {
      if (ev.target.closest('.sc-eye')) {
        const keyInput = container.querySelector('.sc-key');
        if (keyInput) sc.key = keyInput.value;
        showKey = !showKey;
        renderCards();
        return;
      }
      if (ev.target.closest('.sc-save')) { applySmartConnect(); return; }
      if (ev.target.closest('.ms-add-toggle')) { showAdd = !showAdd; renderCards(); return; }
      if (ev.target.closest('.ms-create')) { createSsid(); return; }
      const tog = ev.target.closest('.ms-tog');
      if (tog) { toggleSsid(tog.dataset.id, tog.dataset.dis === '1'); return; }
      const del = ev.target.closest('.ms-del');
      if (del) { deleteSsid(del.dataset.id, del.dataset.name); }
    };

    const onChange = (ev) => {
      if (ev.target.classList.contains('sc-toggle')) {
        sc.enabled = ev.target.checked;
        renderCards();
      } else if (ev.target.classList.contains('sc-enc')) {
        sc.encryption = ev.target.value;
      }
    };

    container.addEventListener('click', onClick);
    container.addEventListener('change', onChange);
    renderCards();
    mountNative();
    loadWireless();

    return () => {
      if (cleanup) { try { cleanup(); } catch {} }
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
    };
  }
};
