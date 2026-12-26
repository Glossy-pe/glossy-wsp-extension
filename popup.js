const DEFAULT_SETTINGS = {
  baseUrl: 'http://172.16.239.129:4200',
  reuseGlossyTab: true,
};

const baseUrlInput = document.getElementById('base-url-input');
const reuseTabCheckbox = document.getElementById('reuse-tab-checkbox');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const saveStatus = document.getElementById('save-status');
const searchInput = document.getElementById('search-input');
const linksList = document.getElementById('links-list');
const countBadge = document.getElementById('count-badge');
const syncShalomBtn = document.getElementById('sync-shalom-btn');
const shalomStatus = document.getElementById('shalom-status');

let chatLinks = {};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function init() {
  const data = await chrome.storage.local.get(['settings', 'chatLinks']);
  const settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  chatLinks = data.chatLinks || {};

  baseUrlInput.value = settings.baseUrl;
  reuseTabCheckbox.checked = Boolean(settings.reuseGlossyTab);
  renderLinks();
}

saveSettingsBtn.addEventListener('click', async () => {
  const baseUrl = baseUrlInput.value.trim().replace(/\/+$/, '') || DEFAULT_SETTINGS.baseUrl;
  const settings = {
    baseUrl,
    reuseGlossyTab: reuseTabCheckbox.checked,
  };
  await chrome.storage.local.set({ settings });
  baseUrlInput.value = baseUrl;
  saveStatus.textContent = 'Guardado ✓';
  setTimeout(() => {
    saveStatus.textContent = '';
  }, 1800);
});

searchInput.addEventListener('input', () => renderLinks());

syncShalomBtn.addEventListener('click', async () => {
  syncShalomBtn.disabled = true;
  syncShalomBtn.textContent = 'Sincronizando...';
  shalomStatus.classList.remove('error');
  shalomStatus.textContent = '';

  try {
    const res = await chrome.runtime.sendMessage({ type: 'SYNC_SHALOM_SESSION' });
    if (res?.ok) {
      const label = res.user?.name || res.user?.email || 'conectada';
      shalomStatus.textContent = `Sesión sincronizada ✓ (${label})`;
    } else {
      shalomStatus.classList.add('error');
      shalomStatus.textContent = res?.error || 'No se pudo sincronizar la sesión.';
    }
  } catch (err) {
    shalomStatus.classList.add('error');
    shalomStatus.textContent = String(err);
  } finally {
    syncShalomBtn.disabled = false;
    syncShalomBtn.textContent = 'Sincronizar';
  }
});

function renderLinks() {
  const q = searchInput.value.trim().toLowerCase();
  const entries = Object.entries(chatLinks)
    .filter(([, rec]) => rec && Array.isArray(rec.orders) && rec.orders.length > 0)
    .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));

  countBadge.textContent = String(entries.length);

  const filtered = entries.filter(([, rec]) => {
    if (!q) return true;
    const hay = [
      rec.displayName,
      rec.phone,
      ...rec.orders.map((o) => `${o.id} ${o.note || ''} ${o.url}`),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  linksList.innerHTML = '';

  if (filtered.length === 0) {
    linksList.innerHTML = `
      <div class="empty-state">
        ${entries.length === 0
          ? 'Aún no hay chats vinculados.<br/>Abre un chat en WhatsApp Web y haz clic en <b>Vincular orden</b>.'
          : 'Sin resultados para tu búsqueda.'}
      </div>
    `;
    return;
  }

  for (const [key, rec] of filtered) {
    const primary = rec.orders[0];
    const item = document.createElement('div');
    item.className = 'link-item';
    item.innerHTML = `
      <button type="button" class="link-main" title="Abrir ${escapeHtml(primary.url)}">
        <div class="link-name">${escapeHtml(rec.displayName)}${rec.phone ? ` (+${escapeHtml(rec.phone)})` : ''}</div>
        <div class="link-order">Orden #${escapeHtml(primary.id)}${primary.note ? ` · ${escapeHtml(primary.note)}` : ''}${rec.orders.length > 1 ? ` (+${rec.orders.length - 1})` : ''} ↗</div>
      </button>
      <button type="button" class="link-del" title="Eliminar vínculo">🗑</button>
    `;

    item.querySelector('.link-main').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'OPEN_ORDER', url: primary.url });
    });

    item.querySelector('.link-del').addEventListener('click', async () => {
      delete chatLinks[key];
      await chrome.storage.local.set({ chatLinks });
      renderLinks();
    });

    linksList.appendChild(item);
  }
}

init();
