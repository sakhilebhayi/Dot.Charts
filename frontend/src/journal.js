import { refreshHeader } from './app-header.js';
import { clearToken, isLoggedIn, authHeaders as sessionHeaders, apiFetch, signInUrl } from './auth.js';

import { API_BASE } from './api-base.js';
import { showFailure } from './ecosystem.js';

const loginNoticeEl = document.getElementById('loginNotice');
const formCardEl = document.getElementById('formCard');

// The notice carries the way in: the link comes back to this page after signing in.
loginNoticeEl.replaceChildren(
  Object.assign(document.createElement('a'), { href: signInUrl('login'), textContent: 'Sign in' }),
  ' to view and write journal entries.',
);

if (!isLoggedIn()) {
  loginNoticeEl.style.display = 'block';
  formCardEl.style.display = 'none';
}

const errorEl = document.getElementById('error');
const emptyEl = document.getElementById('empty');
const listEl = document.getElementById('entriesList');
const loadMoreButton = document.getElementById('loadMore');

const titleInput = document.getElementById('entryTitle');
const bodyInput = document.getElementById('entryBody');
const symbolInput = document.getElementById('entrySymbol');
const strategySelect = document.getElementById('entryStrategy');
const backtestSelect = document.getElementById('entryBacktest');
const saveButton = document.getElementById('saveButton');
const formTitleEl = document.getElementById('formTitle');
const formErrorEl = document.getElementById('formError');

let nextPageUrl = null;
let editingId = null; // set by the edit flow (added next)

function authHeaders() {
  return sessionHeaders({ 'Content-Type': 'application/json' });
}

async function handleUnauthorized() {
  clearToken();
  refreshHeader();
  loginNoticeEl.style.display = 'block';
  formCardEl.style.display = 'none';
  errorEl.textContent = 'Your session has expired. Sign in again.';
  errorEl.style.display = 'block';
}

async function loadDropdownOptions(endpoint, selectEl, labelKey) {
  if (!isLoggedIn()) return;

  let url = `${API_BASE}${endpoint}`;
  const items = [];

  while (url) {
    const response = await fetch(url, { headers: authHeaders() });
    if (response.status === 401) {
      await handleUnauthorized();
      return;
    }
    if (!response.ok) return;
    const body = await response.json();
    items.push(...(body.data || []));
    url = body.next_page_url || null;
  }

  items.forEach((item) => {
    const opt = document.createElement('option');
    opt.value = item.id;
    opt.textContent = item[labelKey];
    selectEl.appendChild(opt);
  });
}

function renderEntry(entry) {
  listEl.querySelector(`.entry-card[data-id="${entry.id}"]`)?.remove(); // an entry opened from the search may also arrive in a later page
  const card = document.createElement('div');
  card.className = 'entry-card';
  card.dataset.id = entry.id;

  // title, body, and symbol are freeform user text (server only validates
  // length/presence, not content) -- interpolating them into innerHTML would
  // be stored XSS, and the auth token lives in localStorage where any
  // injected script could read it. Structural markup goes through innerHTML
  // (nothing user-controlled in it); every user-controlled value is set via
  // textContent afterward, which never executes as markup.
  card.innerHTML = `
    <div class="entry-title"></div>
    <div class="entry-meta"><span class="entry-badges"></span><span class="entry-date"></span></div>
    <div class="entry-body"></div>
    <div class="entry-actions">
      <button class="secondary edit-btn">Edit</button>
      <button class="danger delete-btn">Delete</button>
    </div>
  `;

  card.querySelector('.entry-title').textContent = entry.title;
  card.querySelector('.entry-body').textContent = entry.body;
  card.querySelector('.entry-date').textContent = new Date(entry.created_at).toLocaleString();

  const badgesEl = card.querySelector('.entry-badges');
  const badgeTexts = [];
  if (entry.symbol) badgeTexts.push(entry.symbol);
  if (entry.backtest_run_id) badgeTexts.push(`Backtest #${entry.backtest_run_id}`);
  if (entry.custom_strategy_id) badgeTexts.push(`Strategy #${entry.custom_strategy_id}`);
  badgeTexts.forEach((text) => {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = text;
    badgesEl.appendChild(badge);
  });

  card.querySelector('.delete-btn').addEventListener('click', () => deleteEntry(entry.id, card));
  card.querySelector('.edit-btn').addEventListener('click', () => startEdit(entry));

  listEl.appendChild(card);
}

async function loadEntries(url, { reset }) {
  if (!isLoggedIn()) return;
  let failStatus = null;
  errorEl.style.display = 'none';

  try {
    const response = await fetch(url, { headers: authHeaders() });
    failStatus = response.status;
    if (response.status === 401) {
      await handleUnauthorized();
      return;
    }
    const body = await response.json();

    if (!response.ok) {
      throw new Error(body.message || 'Failed to load journal entries');
    }

    if (reset) {
      listEl.innerHTML = '';
    }

    body.data.forEach(renderEntry);

    nextPageUrl = body.next_page_url;
    loadMoreButton.style.display = nextPageUrl ? 'block' : 'none';
    emptyEl.style.display = reset && body.data.length === 0 ? 'block' : 'none';
  } catch (err) {
    showFailure(errorEl, err.message, failStatus);
  }
}

async function deleteEntry(id, cardEl) {
  // Matches history.js's deleteRun() convention exactly -- a destructive
  // action needs a confirm() gate, not an immediate fire.
  if (!confirm('Delete this journal entry? This cannot be undone.')) return;

  try {
    const response = await apiFetch(`${API_BASE}/journal-entries/${id}`, { method: 'DELETE', headers: authHeaders() });
    if (response.status === 401) {
      await handleUnauthorized();
      return;
    }
    if (!response.ok) throw new Error('Failed to delete entry');
    cardEl.remove();
    if (!listEl.children.length) emptyEl.style.display = 'block';
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.style.display = 'block';
  }
}

const cancelEditButton = document.getElementById('cancelEditButton');

function startEdit(entry) {
  editingId = entry.id;
  titleInput.value = entry.title;
  bodyInput.value = entry.body;
  symbolInput.value = entry.symbol || '';
  strategySelect.value = entry.custom_strategy_id || '';
  backtestSelect.value = entry.backtest_run_id || '';
  formTitleEl.textContent = 'Edit entry';
  saveButton.textContent = 'Update entry';
  cancelEditButton.style.display = 'inline-block';
  formCardEl.scrollIntoView({ behavior: 'smooth' });
}

function resetForm() {
  editingId = null;
  titleInput.value = '';
  bodyInput.value = '';
  symbolInput.value = '';
  strategySelect.value = '';
  backtestSelect.value = '';
  formTitleEl.textContent = 'New entry';
  saveButton.textContent = 'Save entry';
  cancelEditButton.style.display = 'none';
}

cancelEditButton.addEventListener('click', resetForm);

saveButton.addEventListener('click', async () => {
  formErrorEl.style.display = 'none';

  const payload = {
    title: titleInput.value,
    body: bodyInput.value,
    symbol: symbolInput.value || null,
    backtest_run_id: backtestSelect.value || null,
    custom_strategy_id: strategySelect.value || null,
  };

  try {
    const url = editingId ? `${API_BASE}/journal-entries/${editingId}` : `${API_BASE}/journal-entries`;
    const method = editingId ? 'PATCH' : 'POST';
    const response = await apiFetch(url, {
      method,
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    if (response.status === 401) {
      await handleUnauthorized();
      return;
    }
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body.error || Object.values(body.errors || {}).flat().join(' ') || 'Failed to save entry');
    }

    resetForm();
    listEl.innerHTML = '';
    loadEntries(`${API_BASE}/journal-entries`, { reset: true });
  } catch (err) {
    formErrorEl.textContent = err.message;
    formErrorEl.style.display = 'block';
  }
});

loadMoreButton.addEventListener('click', () => {
  if (nextPageUrl) loadEntries(nextPageUrl, { reset: false });
});

loadDropdownOptions('/strategies', strategySelect, 'name');
loadDropdownOptions('/backtests', backtestSelect, 'symbol').then(() => {
  const params = new URLSearchParams(window.location.search);
  const prefilledBacktestId = params.get('backtest_run_id');
  const prefilledSymbol = params.get('symbol');

  if (prefilledBacktestId && backtestSelect.querySelector(`option[value="${prefilledBacktestId}"]`)) {
    backtestSelect.value = prefilledBacktestId;
  }
  if (prefilledSymbol) {
    symbolInput.value = prefilledSymbol;
  }
});

// The header search links here with ?entry=<id>: show that entry (it may be on a page that is not loaded yet) and mark it.
async function openEntryFromLink() {
  const wanted = new URLSearchParams(window.location.search).get('entry');
  if (!wanted || !isLoggedIn()) return;
  let card = listEl.querySelector(`.entry-card[data-id="${CSS.escape(wanted)}"]`);
  if (!card) {
    const response = await fetch(`${API_BASE}/journal-entries/${encodeURIComponent(wanted)}`, { headers: authHeaders() });
    if (!response.ok) return;
    renderEntry(await response.json());
    card = listEl.lastElementChild;
    listEl.prepend(card);
    emptyEl.style.display = 'none';
  }
  card.classList.add('found');
  card.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

loadEntries(`${API_BASE}/journal-entries`, { reset: true }).then(openEntryFromLink);
