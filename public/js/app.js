import { api, esc, fmtInr } from './api.js';
import { renderDiscoverView } from './views/discover.js';
import { renderTicketsView } from './views/tickets.js';
import { renderResaleView } from './views/resale.js';
import { loadAndRenderHostView } from './views/host.js';
import { loadAndRenderAdminView } from './views/admin.js';
import { renderGateView } from './views/gate.js';
import { openAuthModal } from './views/authModal.js';

const state = {
  user: null,
  personas: [],
  settings: null,
  events: [],
  tickets: [],
  resaleListings: [],
  route: 'discover',
  filters: {
    category: 'All',
    city: 'All',
    q: '',
  },
};

let sse = null;
let qrRefreshing = false;

function toast(msg, type = 'success') {
  const stack = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type === 'error' ? 'error' : ''}`;
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

function getRouteFromHash() {
  const raw = (window.location.hash || '#discover').replace('#', '').trim();
  return ['discover', 'tickets', 'resale', 'host', 'admin', 'gate'].includes(raw) ? raw : 'discover';
}

function renderTopbar() {
  const nav = document.getElementById('nav-tabs');
  const authControls = document.getElementById('auth-controls');

  const activeTicketCount = state.tickets.filter((t) => t.status === 'ACTIVE').length;
  const tabs = [
    { id: 'discover', label: 'Discover' },
    { id: 'tickets', label: `My Tickets${activeTicketCount ? ` (${activeTicketCount})` : ''}` },
    { id: 'resale', label: `Verified Resale${state.resaleListings.length ? ` (${state.resaleListings.length})` : ''}` },
  ];

  if (state.user && (state.user.role === 'host' || state.user.role === 'admin')) {
    tabs.push({ id: 'host', label: 'Host Studio' });
    tabs.push({ id: 'gate', label: 'Gate Scanner' });
  }
  if (state.user && state.user.role === 'admin') {
    tabs.push({ id: 'admin', label: 'Admin Console' });
  }

  nav.innerHTML = tabs
    .map(
      (tab) =>
        `<a href="#${tab.id}" class="nav-tab ${state.route === tab.id ? 'active' : ''}">${esc(tab.label)}</a>`
    )
    .join('');

  if (state.user) {
    authControls.innerHTML = `
      <span class="user-chip">
        <span>${esc(state.user.name)}</span>
        <span class="badge ${state.user.role === 'admin' ? 'badge-danger' : state.user.role === 'host' ? 'badge-violet' : 'badge-active'}">${state.user.role === 'user' ? 'CUSTOMER' : esc(state.user.role.toUpperCase())}</span>
      </span>
      <button class="btn btn-secondary btn-sm" id="btn-open-auth" type="button">Switch</button>
      <button class="btn btn-secondary btn-sm" id="btn-logout" type="button">Sign Out</button>
    `;
    authControls.querySelector('#btn-open-auth').onclick = () => openAuthModal(state, ctx, 'login');
    authControls.querySelector('#btn-logout').onclick = async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      state.tickets = [];
      if (state.route === 'host' || state.route === 'admin' || state.route === 'gate') {
        window.location.hash = '#discover';
      }
      await refreshAll();
      toast('Signed out.');
    };
  } else {
    authControls.innerHTML = `
      <button class="btn btn-secondary btn-sm" id="btn-signin" type="button">Sign In</button>
      <button class="btn btn-primary btn-sm" id="btn-register" type="button">Create Account</button>
    `;
    authControls.querySelector('#btn-signin').onclick = () => openAuthModal(state, ctx, 'login');
    authControls.querySelector('#btn-register').onclick = () => openAuthModal(state, ctx, 'register');
  }
}

async function onAuthenticated(user) {
  await refreshAll();
  if (user.role === 'host') window.location.hash = '#host';
  else if (user.role === 'admin') window.location.hash = '#admin';
  else if (state.route === 'host' || state.route === 'admin') window.location.hash = '#discover';
  toast(`Welcome, ${user.name} (${user.role})`);
}

const ctx = {
  render,
  refreshAll,
  onAuthenticated,
  openAuth: (tab = 'login') => openAuthModal(state, ctx, tab),
  toast,
  activeQueueModalClose: null,
};

async function render() {
  state.route = getRouteFromHash();
  renderTopbar();
  const main = document.getElementById('app-main');

  if (state.route === 'discover') {
    renderDiscoverView(main, state, ctx);
  } else if (state.route === 'tickets') {
    renderTicketsView(main, state, ctx);
  } else if (state.route === 'resale') {
    renderResaleView(main, state, ctx);
  } else if (state.route === 'host') {
    await loadAndRenderHostView(main, state, ctx);
  } else if (state.route === 'admin') {
    await loadAndRenderAdminView(main, state, ctx);
  } else if (state.route === 'gate') {
    await renderGateView(main, state, ctx);
  }
}

async function refreshAll() {
  const [meRes, eventsRes, resaleRes] = await Promise.all([
    api('/api/auth/me'),
    api('/api/events'),
    api('/api/resale'),
  ]);
  state.user = meRes.user;
  state.personas = meRes.personas;
  state.settings = meRes.settings;
  state.events = eventsRes.events;
  state.resaleListings = resaleRes.listings;

  if (state.user) {
    const ticketsRes = await api('/api/tickets');
    state.tickets = ticketsRes.tickets;
  } else {
    state.tickets = [];
  }

  await render();
}

function startQrCountdownTicker() {
  setInterval(async () => {
    if (state.route !== 'tickets' || !state.user) return;
    const now = Date.now();
    let needsReload = false;

    document.querySelectorAll('[data-qr-countdown]').forEach((el) => {
      const slotEnd = Number(el.dataset.slotEnd);
      const secLeft = Math.max(0, Math.ceil((slotEnd - now) / 1000));
      el.textContent = `${secLeft}s left`;

      const bar = document.querySelector(`[data-qr-bar="${el.dataset.qrCountdown}"]`);
      if (bar) {
        bar.style.width = `${Math.max(0, Math.min(100, (secLeft / 30) * 100))}%`;
      }
      if (now >= slotEnd) {
        needsReload = true;
      }
    });

    if (needsReload && !qrRefreshing) {
      qrRefreshing = true;
      try {
        const res = await api('/api/tickets');
        state.tickets = res.tickets;
        if (state.route === 'tickets') {
          renderTicketsView(document.getElementById('app-main'), state, ctx);
        }
      } catch {
        // ignore transient refresh error
      } finally {
        qrRefreshing = false;
      }
    }
  }, 1000);
}

function connectSse() {
  if (sse) sse.close();
  sse = new EventSource('/api/stream');
  sse.addEventListener('events_changed', () => {
    if (!ctx.activeQueueModalClose) refreshAll().catch(() => {});
  });
  sse.addEventListener('resale_changed', () => {
    refreshAll().catch(() => {});
  });
}

async function boot() {
  window.addEventListener('hashchange', () => {
    render();
  });

  await refreshAll();
  connectSse();
  startQrCountdownTicker();
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('app-main').innerHTML = `<div class="notice error">Failed to initialize app: ${esc(err.message)}</div>`;
});
