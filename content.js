(() => {
  const WIDGET_ID = 'glossy-wsp-widget';
  const MODAL_ID = 'glossy-wsp-modal';

  const DEFAULT_SETTINGS = {
    baseUrl: 'http://172.16.239.129:4200',
    reuseGlossyTab: true,
  };

  let currentChat = null; // { keys: string[], primaryKey: string, displayName: string, phone: string | null }
  let linksCache = {}; // { [key]: { displayName, phone, orders: [{ id, url, note, updatedAt }] } }
  let settingsCache = { ...DEFAULT_SETTINGS };
  let modalOpen = false;
  let lastSignature = '';

  const STATUS_PATTERNS = [
    /^en l[ií]nea$/i,
    /^online$/i,
    /^escribiendo/i,
    /^typing/i,
    /^grabando/i,
    /^recording/i,
    /^[uú]lt\.\s*vez/i,
    /^last seen/i,
    /^haz clic aqu[ií]/i,
    /^click here/i,
    /^cuenta de empresa/i,
    /^business account/i,
  ];

  function normalizeText(str) {
    return (str || '').replace(/\s+/g, ' ').trim();
  }

  function normalizeKey(str) {
    return normalizeText(str).toLowerCase();
  }

  function isStatusText(text) {
    return STATUS_PATTERNS.some((re) => re.test(text));
  }

  /**
   * Detects the active chat in WhatsApp Web without mutating WhatsApp's DOM.
   */
  function detectActiveChat() {
    const main = document.querySelector('#main');
    if (!main) return null;

    const header = main.querySelector('header');
    if (!header) return null;

    // 1. Extract display name from header
    let displayName = '';
    const titleSelectors = [
      '[data-testid="conversation-info-header-chat-title"]',
      'span[dir="auto"][title]',
      'div[role="button"] span[dir="auto"]',
      'span[dir="auto"]',
    ];

    for (const sel of titleSelectors) {
      const els = header.querySelectorAll(sel);
      for (const el of els) {
        const text = normalizeText(el.getAttribute('title') || el.textContent);
        if (text && text.length > 0 && !isStatusText(text)) {
          displayName = text;
          break;
        }
      }
      if (displayName) break;
    }

    // 2. Try to extract unique JID / phone from message data-id attributes
    let jid = null;
    let phone = null;
    const msgWithId = main.querySelector('[data-id*="@c.us_"], [data-id*="@lid_"], [data-id*="@g.us_"]');
    if (msgWithId) {
      const dataId = msgWithId.getAttribute('data-id') || '';
      const match = dataId.match(/(?:true|false)_([^_]+@(?:c\.us|lid|g\.us))_/);
      if (match) {
        jid = match[1];
        if (jid.endsWith('@c.us')) {
          phone = jid.replace('@c.us', '');
        }
      }
    }

    // Also check if displayName itself looks like a phone number
    if (!phone && displayName) {
      const digits = displayName.replace(/[^\d]/g, '');
      if (/^\+?[\d\s\-()]{7,}$/.test(displayName) && digits.length >= 7) {
        phone = digits;
      }
    }

    if (!displayName && !jid) return null;

    const keys = [];
    if (jid) keys.push(`jid:${jid}`);
    if (phone) keys.push(`phone:${phone}`);
    if (displayName) keys.push(`name:${normalizeKey(displayName)}`);

    return {
      keys,
      primaryKey: keys[0],
      displayName: displayName || phone || jid,
      phone,
      jid,
    };
  }

  function findChatRecord(chat) {
    if (!chat) return null;
    for (const key of chat.keys) {
      if (linksCache[key]) {
        return { key, record: linksCache[key] };
      }
    }
    return null;
  }

  async function loadStorage() {
    const data = await chrome.storage.local.get(['chatLinks', 'settings']);
    linksCache = data.chatLinks || {};
    settingsCache = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  }

  async function saveOrderForChat(chat, orderId, url, note) {
    await loadStorage();
    const existing = findChatRecord(chat);
    const targetKey = existing ? existing.key : chat.primaryKey;
    const prevOrders = existing?.record?.orders || [];

    const cleanUrl = url.trim();
    const newEntry = {
      id: orderId,
      url: cleanUrl,
      note: normalizeText(note),
      updatedAt: Date.now(),
    };

    const filtered = prevOrders.filter((o) => o.url !== cleanUrl && o.id !== orderId);
    const nextOrders = [newEntry, ...filtered].slice(0, 10);

    linksCache[targetKey] = {
      displayName: chat.displayName,
      phone: chat.phone || existing?.record?.phone || null,
      orders: nextOrders,
      updatedAt: Date.now(),
    };

    await chrome.storage.local.set({ chatLinks: linksCache });
    renderWidget();
  }

  async function removeOrderForChat(chat, urlToRemove) {
    await loadStorage();
    const existing = findChatRecord(chat);
    if (!existing) return;

    const nextOrders = (existing.record.orders || []).filter((o) => o.url !== urlToRemove);
    if (nextOrders.length === 0) {
      delete linksCache[existing.key];
    } else {
      linksCache[existing.key] = {
        ...existing.record,
        orders: nextOrders,
        updatedAt: Date.now(),
      };
    }

    await chrome.storage.local.set({ chatLinks: linksCache });
    renderWidget();
  }

  /**
   * Parses user input: either a full URL or just an order number (e.g. "2076")
   */
  function parseOrderInput(rawInput) {
    const input = normalizeText(rawInput);
    if (!input) return null;

    // Pure number -> build URL using configured baseUrl
    if (/^\d+$/.test(input)) {
      const base = (settingsCache.baseUrl || DEFAULT_SETTINGS.baseUrl).replace(/\/+$/, '');
      return {
        orderId: input,
        url: `${base}/manager/orders/${input}`,
      };
    }

    // Full URL
    try {
      const parsed = new URL(input.startsWith('http') ? input : `http://${input}`);
      const match = parsed.pathname.match(/\/manager\/orders\/(\d+)/);
      return {
        orderId: match ? match[1] : parsed.pathname.split('/').filter(Boolean).pop() || 'Link',
        url: parsed.toString(),
      };
    } catch {
      return null;
    }
  }

  function openOrder(url) {
    chrome.runtime.sendMessage({ type: 'OPEN_ORDER', url });
  }

  function positionWidget(widget) {
    const main = document.querySelector('#main');
    if (!main) {
      widget.style.display = 'none';
      return;
    }

    const rect = main.getBoundingClientRect();
    if (rect.width < 100 || rect.height < 100) {
      widget.style.display = 'none';
      return;
    }

    const header = main.querySelector('header');
    const headerHeight = header ? header.getBoundingClientRect().height : 60;

    widget.style.display = 'flex';
    widget.style.top = `${Math.round(rect.top + headerHeight + 10)}px`;
    widget.style.right = `${Math.round(window.innerWidth - rect.right + 16)}px`;
  }

  function ensureWidget() {
    let widget = document.getElementById(WIDGET_ID);
    if (!widget) {
      widget = document.createElement('div');
      widget.id = WIDGET_ID;
      document.body.appendChild(widget);
    }
    return widget;
  }

  function renderWidget() {
    const widget = ensureWidget();
    if (!currentChat) {
      widget.style.display = 'none';
      return;
    }

    positionWidget(widget);

    const found = findChatRecord(currentChat);
    const orders = found?.record?.orders || [];
    const primaryOrder = orders[0] || null;

    widget.innerHTML = '';

    if (primaryOrder) {
      const openBtn = document.createElement('button');
      openBtn.className = 'glossy-pill-btn glossy-pill-primary';
      openBtn.title = `Abrir ${primaryOrder.url}`;
      const label = primaryOrder.note
        ? `Orden #${primaryOrder.id} · ${primaryOrder.note}`
        : `Orden #${primaryOrder.id}`;
      openBtn.innerHTML = `<span class="glossy-dot"></span><span>${escapeHtml(label)}</span><span class="glossy-arrow">↗</span>`;
      openBtn.addEventListener('click', () => openOrder(primaryOrder.url));
      widget.appendChild(openBtn);

      if (orders.length > 1) {
        const countBadge = document.createElement('button');
        countBadge.className = 'glossy-pill-btn glossy-pill-secondary';
        countBadge.title = 'Ver todas las órdenes vinculadas';
        countBadge.textContent = `+${orders.length - 1}`;
        countBadge.addEventListener('click', () => openLinkModal());
        widget.appendChild(countBadge);
      }

      const editBtn = document.createElement('button');
      editBtn.className = 'glossy-pill-btn glossy-pill-icon';
      editBtn.title = 'Cambiar o agregar orden';
      editBtn.textContent = '✎';
      editBtn.addEventListener('click', () => openLinkModal());
      widget.appendChild(editBtn);
    } else {
      const linkBtn = document.createElement('button');
      linkBtn.className = 'glossy-pill-btn glossy-pill-empty';
      linkBtn.title = `Vincular orden de Glossy a ${currentChat.displayName}`;
      linkBtn.innerHTML = `<span>🔗 Vincular orden</span>`;
      linkBtn.addEventListener('click', () => openLinkModal());
      widget.appendChild(linkBtn);
    }
  }

  function closeModal() {
    modalOpen = false;
    const existing = document.getElementById(MODAL_ID);
    if (existing) existing.remove();
  }

  async function openLinkModal() {
    if (!currentChat) return;
    closeModal();
    modalOpen = true;

    await loadStorage();
    const chatSnapshot = { ...currentChat };
    const found = findChatRecord(chatSnapshot);
    const existingOrders = found?.record?.orders || [];

    const overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    overlay.innerHTML = `
      <div class="glossy-modal-card" role="dialog" aria-modal="true">
        <div class="glossy-modal-header">
          <div>
            <div class="glossy-modal-title">Vincular orden de Glossy</div>
            <div class="glossy-modal-subtitle">${escapeHtml(chatSnapshot.displayName)}${chatSnapshot.phone ? ` · +${escapeHtml(chatSnapshot.phone)}` : ''}</div>
          </div>
          <button class="glossy-modal-close" type="button" aria-label="Cerrar">✕</button>
        </div>

        <div class="glossy-modal-section" id="glossy-open-tabs-section" style="display:none;">
          <div class="glossy-section-label">Pestañas de órdenes abiertas (1 clic)</div>
          <div class="glossy-open-tabs-list" id="glossy-open-tabs-list"></div>
        </div>

        <form class="glossy-modal-form" id="glossy-link-form">
          <label class="glossy-label">
            Número de orden o URL completa
            <input
              type="text"
              id="glossy-order-input"
              class="glossy-input"
              placeholder="Ej: 2076 o http://172.16.239.129:4200/manager/orders/2076"
              autocomplete="off"
              required
            />
          </label>
          <label class="glossy-label">
            Nota opcional
            <input
              type="text"
              id="glossy-note-input"
              class="glossy-input"
              placeholder="Ej: Live TikTok Viernes"
              autocomplete="off"
            />
          </label>
          <div class="glossy-form-error" id="glossy-form-error"></div>
          <div class="glossy-modal-actions">
            <button type="button" class="glossy-btn glossy-btn-ghost" id="glossy-cancel-btn">Cancelar</button>
            <button type="submit" class="glossy-btn glossy-btn-primary">Guardar vínculo</button>
          </div>
        </form>

        ${
          existingOrders.length > 0
            ? `
          <div class="glossy-modal-section glossy-existing-section">
            <div class="glossy-section-label">Órdenes vinculadas a este chat</div>
            <div class="glossy-existing-list" id="glossy-existing-list"></div>
          </div>
        `
            : ''
        }
      </div>
    `;

    document.body.appendChild(overlay);

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeModal();
    });
    overlay.querySelector('.glossy-modal-close').addEventListener('click', closeModal);
    overlay.querySelector('#glossy-cancel-btn').addEventListener('click', closeModal);

    const inputEl = overlay.querySelector('#glossy-order-input');
    const noteEl = overlay.querySelector('#glossy-note-input');
    const errorEl = overlay.querySelector('#glossy-form-error');
    setTimeout(() => inputEl.focus(), 30);

    // Populate existing orders
    const existingList = overlay.querySelector('#glossy-existing-list');
    if (existingList) {
      for (const order of existingOrders) {
        const row = document.createElement('div');
        row.className = 'glossy-existing-item';
        row.innerHTML = `
          <button type="button" class="glossy-existing-open" title="${escapeHtml(order.url)}">
            <strong>Orden #${escapeHtml(order.id)}</strong>
            ${order.note ? `<span class="glossy-existing-note">${escapeHtml(order.note)}</span>` : ''}
            <span class="glossy-existing-url">${escapeHtml(order.url)}</span>
          </button>
          <button type="button" class="glossy-existing-del" title="Desvincular">🗑</button>
        `;
        row.querySelector('.glossy-existing-open').addEventListener('click', () => {
          openOrder(order.url);
          closeModal();
        });
        row.querySelector('.glossy-existing-del').addEventListener('click', async () => {
          await removeOrderForChat(chatSnapshot, order.url);
          openLinkModal();
        });
        existingList.appendChild(row);
      }
    }

    // Fetch open order tabs from background for 1-click linking
    chrome.runtime.sendMessage({ type: 'GET_OPEN_ORDER_TABS' }, (resp) => {
      if (!resp || !resp.ok || !resp.orders || resp.orders.length === 0) return;
      const section = overlay.querySelector('#glossy-open-tabs-section');
      const list = overlay.querySelector('#glossy-open-tabs-list');
      if (!section || !list) return;

      section.style.display = 'block';
      for (const tabOrder of resp.orders) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'glossy-tab-chip';
        btn.innerHTML = `⚡ Vincular <strong>Orden #${escapeHtml(tabOrder.orderId)}</strong>`;
        btn.title = tabOrder.url;
        btn.addEventListener('click', async () => {
          await saveOrderForChat(chatSnapshot, tabOrder.orderId, tabOrder.url, noteEl.value);
          closeModal();
        });
        list.appendChild(btn);
      }
    });

    // Handle manual form submit
    overlay.querySelector('#glossy-link-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      errorEl.textContent = '';
      const parsed = parseOrderInput(inputEl.value);
      if (!parsed) {
        errorEl.textContent = 'Ingresa un número de orden válido (ej. 2076) o una URL válida.';
        return;
      }
      await saveOrderForChat(chatSnapshot, parsed.orderId, parsed.url, noteEl.value);
      closeModal();
    });
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function tick() {
    const detected = detectActiveChat();
    const signature = detected ? detected.keys.join('|') : '';

    if (signature !== lastSignature) {
      lastSignature = signature;
      currentChat = detected;
      if (modalOpen) closeModal();
      renderWidget();
    } else if (currentChat) {
      const widget = document.getElementById(WIDGET_ID);
      if (widget) positionWidget(widget);
    }
  }

  // Sync changes made from popup or another tab
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.chatLinks) {
      linksCache = changes.chatLinks.newValue || {};
      renderWidget();
    }
    if (changes.settings) {
      settingsCache = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
    }
  });

  window.addEventListener('resize', () => {
    const widget = document.getElementById(WIDGET_ID);
    if (widget && currentChat) positionWidget(widget);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modalOpen) closeModal();
  });

  // Init
  loadStorage().then(() => {
    tick();
    const observer = new MutationObserver(() => tick());
    observer.observe(document.body, { childList: true, subtree: true });
    setInterval(tick, 1000);
  });
})();
