const DEFAULT_SETTINGS = {
  baseUrl: 'http://172.16.239.129:4200',
  reuseGlossyTab: true,
};

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  }
});

/**
 * Extracts order ID from a Glossy order URL.
 * Supports /manager/orders/2076, /manager/orders/2076/edit, /manager/orders/2076/order-items
 */
function extractOrderInfo(urlStr) {
  try {
    const url = new URL(urlStr);
    const match = url.pathname.match(/\/manager\/orders\/(\d+)/);
    if (!match) return null;
    return {
      orderId: match[1],
      origin: url.origin,
      canonicalUrl: `${url.origin}/manager/orders/${match[1]}`,
      fullUrl: urlStr,
    };
  } catch {
    return null;
  }
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function openOrFocusOrder(targetUrl) {
  const settings = await getSettings();
  let targetOrigin = '';
  try {
    targetOrigin = new URL(targetUrl).origin;
  } catch {
    return { ok: false, error: 'URL inválida' };
  }

  const tabs = await chrome.tabs.query({});

  // 1. Exact URL match (ignoring trailing slash)
  const normalizedTarget = targetUrl.replace(/\/+$/, '');
  const exactTab = tabs.find(
    (t) => t.url && t.url.replace(/\/+$/, '') === normalizedTarget
  );
  if (exactTab) {
    await chrome.tabs.update(exactTab.id, { active: true });
    if (exactTab.windowId != null) {
      await chrome.windows.update(exactTab.windowId, { focused: true });
    }
    return { ok: true, reused: true, tabId: exactTab.id };
  }

  // 2. Reuse existing Glossy tab if enabled
  if (settings.reuseGlossyTab) {
    const glossyTab = tabs.find((t) => {
      if (!t.url) return false;
      try {
        return new URL(t.url).origin === targetOrigin;
      } catch {
        return false;
      }
    });

    if (glossyTab) {
      await chrome.tabs.update(glossyTab.id, { url: targetUrl, active: true });
      if (glossyTab.windowId != null) {
        await chrome.windows.update(glossyTab.windowId, { focused: true });
      }
      return { ok: true, reused: true, tabId: glossyTab.id };
    }
  }

  // 3. Open new tab
  const created = await chrome.tabs.create({ url: targetUrl, active: true });
  return { ok: true, reused: false, tabId: created.id };
}

async function getOpenOrderTabs() {
  const tabs = await chrome.tabs.query({});
  const seen = new Set();
  const orders = [];

  for (const tab of tabs) {
    if (!tab.url) continue;
    const info = extractOrderInfo(tab.url);
    if (!info) continue;
    if (seen.has(info.canonicalUrl)) continue;
    seen.add(info.canonicalUrl);
    orders.push({
      orderId: info.orderId,
      url: info.canonicalUrl,
      title: tab.title || `Orden #${info.orderId}`,
      tabId: tab.id,
      active: tab.active,
    });
  }

  return orders;
}

function isPrivateOrLocalHost(hostname) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.local') ||
    /^10\./.test(hostname) ||
    /^192\.168\./.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
  );
}

async function resolveGlossyAuthContext() {
  const settings = await getSettings();
  let preferredOrigin = '';
  try {
    preferredOrigin = new URL(settings.baseUrl).origin;
  } catch {
    preferredOrigin = '';
  }

  const tabs = await chrome.tabs.query({});
  const candidateTabs = tabs.filter((t) => {
    if (!t.url || t.id == null) return false;
    try {
      const u = new URL(t.url);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
      return (
        (preferredOrigin && u.origin === preferredOrigin) ||
        u.hostname === 'glossy.mimarca.pe' ||
        u.hostname === 'glossy-web.mimarca.pe' ||
        u.hostname.endsWith('.mimarca.pe') ||
        (isPrivateOrLocalHost(u.hostname) && (u.pathname.startsWith('/manager') || u.port === '4200'))
      );
    } catch {
      return false;
    }
  });

  // Prioritize: 1) active Glossy tab, 2) preferredOrigin (settings.baseUrl), 3) glossy.mimarca.pe, 4) others
  const scoreTab = (t) => {
    try {
      const u = new URL(t.url);
      if (t.active) return 0;
      if (preferredOrigin && u.origin === preferredOrigin) return 1;
      if (u.hostname === 'glossy.mimarca.pe') return 2;
      return 3;
    } catch {
      return 9;
    }
  };
  candidateTabs.sort((a, b) => scoreTab(a) - scoreTab(b));

  let lastScriptError = null;
  for (const tab of candidateTabs) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => {
          try {
            const raw = localStorage.getItem('user');
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            return parsed?.accessToken || null;
          } catch {
            return null;
          }
        },
      });
      const token = results?.[0]?.result;
      if (token) {
        const u = new URL(tab.url);
        return { ok: true, token, tabOrigin: u.origin, hostname: u.hostname };
      }
    } catch (err) {
      lastScriptError = String(err);
    }
  }

  if (candidateTabs.length === 0) {
    return {
      ok: false,
      error: 'No encontré ninguna pestaña abierta de Glossy Manager. Abre glossy.mimarca.pe/manager e intenta de nuevo.',
    };
  }
  if (lastScriptError) {
    return {
      ok: false,
      error: `Sin permiso para leer la pestaña de Glossy (${lastScriptError}). Recarga la extensión en chrome://extensions.`,
    };
  }
  return {
    ok: false,
    error: 'Encontré tu pestaña de Glossy, pero no tiene sesión de Manager activa. Inicia sesión en /manager/login.',
  };
}

function buildBackendEndpoints(tabOrigin, hostname) {
  if (hostname === 'glossy.mimarca.pe' || hostname === 'glossy-web.mimarca.pe') {
    return ['https://glossy-backend-server.mimarca.pe/api/manager/shalom/session'];
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1') {
    return [
      `${tabOrigin}/_local/backend/api/manager/shalom/session`,
      'http://localhost:8080/api/manager/shalom/session',
    ];
  }
  return [`${tabOrigin}/_local/backend/api/manager/shalom/session`];
}

async function syncShalomSession() {
  const rawCookies = await chrome.cookies.getAll({ domain: 'shalom.pe' });
  const cookies = rawCookies
    .filter((c) => c.domain && c.domain.includes('shalom.pe'))
    .map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      expires: typeof c.expirationDate === 'number' ? c.expirationDate : null,
      httpOnly: Boolean(c.httpOnly),
      secure: Boolean(c.secure),
      sameSite: c.sameSite === 'strict' ? 'Strict' : c.sameSite === 'no_restriction' ? 'None' : 'Lax',
    }));

  const hasSession = cookies.some((c) => c.name === 'enviashalom_session');
  if (!hasSession) {
    return {
      ok: false,
      error: 'No hay sesión activa en pro.shalom.pe. Inicia sesión primero en Chrome.',
    };
  }

  const authCtx = await resolveGlossyAuthContext();
  if (!authCtx.ok) {
    return { ok: false, error: authCtx.error };
  }

  const endpoints = buildBackendEndpoints(authCtx.tabOrigin, authCtx.hostname);
  let lastError = 'No se pudo conectar con el backend de Glossy.';

  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authCtx.token}`,
        },
        body: JSON.stringify({ cookies }),
      });

      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (!data.authenticated) {
          return {
            ok: false,
            error: 'Shalom rechazó las cookies (sesión expirada). Recarga pro.shalom.pe e intenta de nuevo.',
          };
        }
        return {
          ok: true,
          user: data.user || null,
          remainingSeconds: data.remainingSeconds ?? null,
        };
      }

      lastError = data.message || data.detail || `Error HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          error: 'Tu sesión de Glossy Manager expiró. Inicia sesión en Glossy y vuelve a intentar.',
        };
      }
    } catch (err) {
      lastError = String(err);
    }
  }

  return { ok: false, error: lastError };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return;

  if (message.type === 'OPEN_ORDER') {
    openOrFocusOrder(message.url)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'GET_OPEN_ORDER_TABS') {
    getOpenOrderTabs()
      .then((orders) => sendResponse({ ok: true, orders }))
      .catch((err) => sendResponse({ ok: false, orders: [], error: String(err) }));
    return true;
  }

  if (message.type === 'GET_SETTINGS') {
    getSettings()
      .then((settings) => sendResponse({ ok: true, settings }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'SYNC_SHALOM_SESSION') {
    syncShalomSession()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }
});
