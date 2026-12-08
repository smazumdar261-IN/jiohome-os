// Jio Home OS Plugin: Unified Security ([Firewall | Port Forwarding | UPnP | DMZ])
export default {
  id: 'security',
  title: 'Security',
  group: 'Advanced Settings',
  icon: 'i-shield',
  order: 40,
  commands: [
    { label: 'Security (Firewall, Port Forwarding, UPnP, DMZ)', run: (api) => api.navigate('security') }
  ],

  mount(container) {
    let tab = 'firewall';
    let cleanup = null;

    const tabs = [
      { id: 'firewall', label: 'Firewall' },
      { id: 'portfwd', label: 'Port Forwarding' },
      { id: 'upnp', label: 'UPnP' },
      { id: 'dmz', label: 'DMZ' }
    ];

    const mountSub = () => {
      if (cleanup) { try { cleanup(); } catch {} cleanup = null; }
      const slot = container.querySelector('.sec-slot');
      if (!slot) return;
      if (window.__ut && typeof window.__ut.mount === 'function') {
        cleanup = window.__ut.mount(tab, slot);
      } else {
        slot.innerHTML = '<div class="panel"><div class="panel-b">Embedded view unavailable.</div></div>';
      }
    };

    const render = () => {
      container.innerHTML = `
        <div class="page-head">
          <div>
            <div class="breadcrumb">Advanced Settings · Security</div>
            <h1>Security</h1>
            <p>Manage firewall rules, port forwarding, automatic UPnP mapping, and DMZ in one place.</p>
          </div>
        </div>
        <div class="seg" style="margin-bottom:16px">
          ${tabs.map((t) => `<button type="button" class="${tab === t.id ? 'active' : ''}" data-tab="${t.id}">${t.label}</button>`).join('')}
        </div>
        <div class="sec-slot ut-embed"></div>
      `;
      mountSub();
    };

    const onClick = (ev) => {
      const btn = ev.target.closest('button[data-tab]');
      if (!btn) return;
      tab = btn.dataset.tab;
      container.querySelectorAll('button[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
      mountSub();
    };

    container.addEventListener('click', onClick);
    render();

    return () => {
      if (cleanup) { try { cleanup(); } catch {} }
      container.removeEventListener('click', onClick);
    };
  }
};
