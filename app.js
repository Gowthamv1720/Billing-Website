/* =========================================================
   AURA OPTICS CAMERA BILLING SYSTEM - CORE SCRIPT (app.js)
   ========================================================= */

// --- DEFAULT APPLICATION SETTINGS ---
const DEFAULT_SETTINGS = {
    storeName: 'AURA OPTICS',
    storeTagline: 'PRO CAMERA GEAR & STUDIO BILLING',
    ownerName: '',
    ownerRole: '',
    currencySymbol: '₹',
    defaultTax: '0',
    invPrefix: 'INV-2026-',
    taxId: '',
    supportEmail: '',
    hardwarePrinter: 'Office-Main (Network)',
    pageFormat: 'A4',
    autoSend: false,
    defaultTerms: ''
};

// --- APP STATE MANAGEMENT ---
let appState = {
    cart: [],
    products: [],
    activePrintFormat: 'a4',
    pendingSerialItem: null,
    invoicesHistory: [],
    invCounter: 1013,
    settings: { ...DEFAULT_SETTINGS },
    settingsUpdatedAt: 0
};
const SYNC_CONFIG_KEY = 'aura_sync_config';
let syncConfig = { mode: 'local', url: '', token: '' };
let syncRevision = 0;
let syncInProgress = false;
let syncAgain = false;
let syncTimer;
let syncPollTimer;
let localStateVersion = 0;
let historyCurrentPage = 1;
const HISTORY_PAGE_SIZE = 10;

function setPrintFormatBodyClass(format) {
    ['a4', 'a5', 'letter', 'thermal80', 'thermal58'].forEach(value => {
        document.body.classList.remove(`print-format-${value}`);
    });
    document.body.classList.add(`print-format-${format}`);
}

// Initialize Application
document.addEventListener('DOMContentLoaded', () => {
    initLucide();
    loadStateFromStorage();
    initializeCountrySelector();
    loadSyncConfig();
    applySettingsUI();
    renderCatalog('all');
    setupEventListeners();
    updateCalculations();
    updateHistoryStats();
    setupViewNavigation();
    setupSyncSettings();
    initializeSharedSync();
});

function initLucide() {
    if (window.lucide) {
        lucide.createIcons();
    }
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

function getActiveProducts() {
    return appState.products.filter(product => !product.deletedAt);
}

function loadSyncConfig() {
    try {
        const saved = localStorage.getItem(SYNC_CONFIG_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            if (parsed && ['local', 'host', 'client'].includes(parsed.mode)) {
                syncConfig = {
                    mode: parsed.mode,
                    url: typeof parsed.url === 'string' ? parsed.url : '',
                    token: ''
                };
            }
        }
    } catch (error) {
        console.error('Shared database settings could not be loaded:', error);
    }
}

function saveSyncConfig() {
    localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify({
        mode: syncConfig.mode,
        url: syncConfig.url
    }));
}

function setSyncStatus(message, isError = false) {
    const status = document.getElementById('sync-status');
    if (status) {
        status.textContent = message;
        status.classList.toggle('sync-error', isError);
    }
}

function updateSyncFields() {
    const role = document.getElementById('sync-role');
    const clientFields = document.getElementById('sync-client-fields');
    const hostFields = document.getElementById('sync-host-fields');
    if (!role) return;

    role.value = syncConfig.mode;
    if (clientFields) clientFields.style.display = syncConfig.mode === 'client' ? 'block' : 'none';
    if (hostFields) hostFields.style.display = syncConfig.mode === 'host' ? 'block' : 'none';

    const url = document.getElementById('sync-server-url');
    const token = document.getElementById('sync-access-token');
    if (url) url.value = syncConfig.url;
    if (token) token.value = syncConfig.token;
}

function normalizeSyncUrl(value) {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:' || parsed.port !== '41740' ||
        parsed.username || parsed.password || parsed.pathname !== '/' ||
        parsed.search || parsed.hash) {
        throw new Error('Use an HTTP host address with port 41740, for example http://10.77.0.1:41740.');
    }
    return parsed.origin;
}

function getSharedState() {
    return {
        products: appState.products,
        invoicesHistory: appState.invoicesHistory,
        invCounter: appState.invCounter,
        settings: appState.settings,
        settingsUpdatedAt: appState.settingsUpdatedAt || 0
    };
}

function recordUpdatedAt(record) {
    return Number(record.updatedAt) || 0;
}

function mergeRecordLists(remoteRecords, localRecords, getKey) {
    const records = new Map();
    remoteRecords.forEach(record => records.set(getKey(record), record));
    localRecords.forEach(record => {
        const key = getKey(record);
        const remoteRecord = records.get(key);
        if (!remoteRecord || recordUpdatedAt(record) >= recordUpdatedAt(remoteRecord)) {
            records.set(key, record);
        }
    });
    return [...records.values()];
}

function mergeSharedStates(remote, local) {
    const remoteSettingsAt = Number(remote.settingsUpdatedAt) || 0;
    const localSettingsAt = Number(local.settingsUpdatedAt) || 0;
    const remoteSettings = remote.settings || {};
    const localSettings = local.settings || {};
    const useLocalSettings = Object.keys(remoteSettings).length === 0 || localSettingsAt > remoteSettingsAt;
    return {
        products: mergeRecordLists(remote.products || [], local.products || [], product => product.id),
        invoicesHistory: mergeRecordLists(
            remote.invoicesHistory || [],
            local.invoicesHistory || [],
            invoice => invoice.invNum || invoice.id || JSON.stringify(invoice)
        ),
        invCounter: Math.max(Number(remote.invCounter) || 0, Number(local.invCounter) || 0),
        settings: { ...DEFAULT_SETTINGS, ...(useLocalSettings ? localSettings : remoteSettings) },
        settingsUpdatedAt: useLocalSettings ? localSettingsAt : remoteSettingsAt
    };
}

function persistSharedState(state) {
    appState.products = state.products;
    appState.invoicesHistory = state.invoicesHistory;
    appState.invCounter = state.invCounter;
    appState.settings = { ...DEFAULT_SETTINGS, ...state.settings };
    appState.settingsUpdatedAt = state.settingsUpdatedAt || 0;
    localStorage.setItem('aura_app_settings', JSON.stringify(appState.settings));
    localStorage.setItem('aura_invoices_history', JSON.stringify(appState.invoicesHistory));
    localStorage.setItem('aura_products', JSON.stringify(appState.products));
    localStorage.setItem('aura_inv_counter', appState.invCounter.toString());
    localStorage.setItem('aura_settings_updated_at', appState.settingsUpdatedAt.toString());
    applySettingsUI();
    renderCatalog('all');
    renderProductManagementTable();
    renderEnterpriseHistoryTable();
    updateCalculations();
    updateHistoryStats();
}

async function applySyncSettings() {
    const role = document.getElementById('sync-role');
    const urlInput = document.getElementById('sync-server-url');
    const tokenInput = document.getElementById('sync-access-token');
    if (!role || !window.auraBilling) {
        setSyncStatus('Shared database sync is available in the installed Windows app.', true);
        return;
    }

    try {
        if (role.value === 'host') {
            await window.auraBilling.storeSyncClientToken('');
            const hostInfo = await window.auraBilling.setSyncHostMode(true);
            syncConfig = {
                mode: 'host',
                url: `http://127.0.0.1:${hostInfo.port}`,
                token: hostInfo.token
            };
            const hostToken = document.getElementById('sync-host-token');
            if (hostToken) hostToken.value = hostInfo.token;
        } else if (role.value === 'client') {
            const url = normalizeSyncUrl(urlInput ? urlInput.value : '');
            const token = tokenInput ? tokenInput.value.trim() : '';
            if (!token) throw new Error('Enter the access token shown on the host PC.');
            await window.auraBilling.storeSyncClientToken(token);
            await window.auraBilling.setSyncHostMode(false);
            syncConfig = { mode: 'client', url, token };
        } else {
            await window.auraBilling.storeSyncClientToken('');
            await window.auraBilling.setSyncHostMode(false);
            syncConfig = { mode: 'local', url: '', token: '' };
        }

        saveSyncConfig();
        updateSyncFields();
        if (syncPollTimer) clearInterval(syncPollTimer);
        if (syncConfig.mode === 'local') {
            setSyncStatus('Local data is stored on this PC. Sharing is disabled.');
            showToast('Shared database sync disabled on this computer.', 'info');
            return;
        }

        await syncWithServer();
        syncPollTimer = setInterval(syncWithServer, 15000);
        showToast('Shared database connected.', 'success');
    } catch (error) {
        console.error('Could not apply shared database settings:', error);
        setSyncStatus(error.message || 'Could not connect to the shared database.', true);
        showToast(error.message || 'Could not connect to the shared database.', 'error');
    }
}

async function initializeSharedSync() {
    updateSyncFields();
    if (syncConfig.mode === 'local') {
        setSyncStatus('Local data is stored on this PC. Choose Database host or Connect to the host to share.');
        return;
    }
    if (!window.auraBilling) {
        setSyncStatus('Shared database sync is available in the installed Windows app.', true);
        return;
    }

    const role = document.getElementById('sync-role');
    const urlInput = document.getElementById('sync-server-url');
    const tokenInput = document.getElementById('sync-access-token');
    try {
        if (syncConfig.mode === 'host') {
            const hostInfo = await window.auraBilling.setSyncHostMode(true);
            await window.auraBilling.storeSyncClientToken('');
            syncConfig.url = `http://127.0.0.1:${hostInfo.port}`;
            syncConfig.token = hostInfo.token;
            const hostToken = document.getElementById('sync-host-token');
            if (hostToken) hostToken.value = hostInfo.token;
            saveSyncConfig();
        } else {
            await window.auraBilling.setSyncHostMode(false);
            syncConfig.token = await window.auraBilling.getSyncClientToken();
            if (!syncConfig.token) throw new Error('Enter the access token shown on the host PC in Shared Database settings.');
        }
        if (role) role.value = syncConfig.mode;
        if (urlInput) urlInput.value = syncConfig.url;
        if (tokenInput) tokenInput.value = syncConfig.token;
        await syncWithServer();
        syncPollTimer = setInterval(syncWithServer, 15000);
    } catch (error) {
        console.error('Shared database startup sync failed:', error);
        setSyncStatus(error.message || 'Could not connect to the shared database.', true);
    }
}

async function syncWithServer() {
    if (syncConfig.mode === 'local') return;
    if (syncInProgress) {
        syncAgain = true;
        return;
    }

    syncInProgress = true;
    const endpoint = `${syncConfig.url}/api/state`;
    const headers = {
        'Authorization': `Bearer ${syncConfig.token}`,
        'Content-Type': 'application/json'
    };

    try {
        const response = await fetch(endpoint, { headers });
        const remote = await response.json();
        if (!response.ok) throw new Error(remote.error || `Host returned HTTP ${response.status}.`);

        const localVersion = localStateVersion;
        let merged = mergeSharedStates(remote.data, getSharedState());
        let revision = remote.revision;
        if (JSON.stringify(merged) !== JSON.stringify(remote.data)) {
            let writeResponse = await fetch(endpoint, {
                method: 'PUT',
                headers,
                body: JSON.stringify({ revision, data: merged })
            });
            let writeResult = await writeResponse.json();
            if (writeResponse.status === 409) {
                merged = mergeSharedStates(writeResult.data, merged);
                revision = writeResult.revision;
                writeResponse = await fetch(endpoint, {
                    method: 'PUT',
                    headers,
                    body: JSON.stringify({ revision, data: merged })
                });
                writeResult = await writeResponse.json();
            }
            if (!writeResponse.ok) throw new Error(writeResult.error || `Host returned HTTP ${writeResponse.status}.`);
            syncRevision = writeResult.revision;
        } else {
            syncRevision = remote.revision;
        }

        if (localVersion !== localStateVersion) {
            syncAgain = true;
            return;
        }
        if (JSON.stringify(merged) !== JSON.stringify(getSharedState())) {
            persistSharedState(merged);
        }
        setSyncStatus(`Connected and synced (revision ${syncRevision}).`);
    } catch (error) {
        console.error('Shared database sync failed:', error);
        setSyncStatus(error.message || 'Shared database sync failed.', true);
    } finally {
        syncInProgress = false;
        if (syncAgain) {
            syncAgain = false;
            setTimeout(syncWithServer, 100);
        }
    }
}

function setupSyncSettings() {
    const role = document.getElementById('sync-role');
    const clientFields = document.getElementById('sync-client-fields');
    const hostFields = document.getElementById('sync-host-fields');
    const applyButton = document.getElementById('btn-sync-settings');
    const hostToken = document.getElementById('sync-host-token');

    if (role) {
        role.addEventListener('change', () => {
            if (clientFields) clientFields.style.display = role.value === 'client' ? 'block' : 'none';
            if (hostFields) hostFields.style.display = role.value === 'host' ? 'block' : 'none';
        });
    }
    if (applyButton) applyButton.addEventListener('click', applySyncSettings);
    if (hostToken && syncConfig.mode === 'host') hostToken.value = syncConfig.token;
}

// View Navigation Router (Dashboard, Settings, Products, Invoices Log)
function setupViewNavigation() {
    const navLogo = document.getElementById('nav-logo-home');
    const btnSettings = document.getElementById('btn-view-settings');
    const btnProducts = document.getElementById('btn-view-products');
    const btnHistory = document.getElementById('btn-view-history');
    const btnNewBill = document.getElementById('btn-new-bill');
    const btnHistNewInv = document.getElementById('btn-history-new-inv');
    const btnSettingsCancel = document.getElementById('btn-settings-cancel');
    const mobileCatalogTab = document.getElementById('mtab-catalog');
    const mobileInvoiceTab = document.getElementById('mtab-invoice');

    const viewDashboard = document.getElementById('view-dashboard');
    const viewSettings = document.getElementById('view-settings');
    const viewProducts = document.getElementById('view-products');
    const viewHistory = document.getElementById('view-history');

    function switchView(viewName) {
        if (viewDashboard) viewDashboard.style.display = viewName === 'dashboard' ? 'grid' : 'none';
        if (viewSettings) viewSettings.style.display = viewName === 'settings' ? 'block' : 'none';
        if (viewProducts) viewProducts.style.display = viewName === 'products' ? 'block' : 'none';
        if (viewHistory) viewHistory.style.display = viewName === 'history' ? 'block' : 'none';
        document.body.classList.toggle('dashboard-active', viewName === 'dashboard');
        if (viewName === 'dashboard') {
            document.body.classList.add('mobile-show-catalog');
            document.body.classList.remove('mobile-show-invoice');
            if (mobileCatalogTab) mobileCatalogTab.classList.add('active');
            if (mobileInvoiceTab) mobileInvoiceTab.classList.remove('active');
        }

        if (viewName === 'products') {
            renderProductManagementTable();
        }
        if (viewName === 'history') {
            renderEnterpriseHistoryTable();
        }
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    if (navLogo) navLogo.addEventListener('click', () => switchView('dashboard'));
    if (btnSettings) btnSettings.addEventListener('click', () => switchView('settings'));
    if (btnProducts) btnProducts.addEventListener('click', () => switchView('products'));
    if (btnHistory) btnHistory.addEventListener('click', () => switchView('history'));
    if (btnSettingsCancel) btnSettingsCancel.addEventListener('click', () => switchView('dashboard'));
    if (btnHistNewInv) btnHistNewInv.addEventListener('click', () => {
        if (btnNewBill) btnNewBill.click();
        else switchView('dashboard');
    });
    const setMobilePanel = panel => {
        const showInvoice = panel === 'invoice';
        document.body.classList.toggle('mobile-show-invoice', showInvoice);
        document.body.classList.toggle('mobile-show-catalog', !showInvoice);
        if (mobileInvoiceTab) mobileInvoiceTab.classList.toggle('active', showInvoice);
        if (mobileCatalogTab) mobileCatalogTab.classList.toggle('active', !showInvoice);
    };
    if (mobileCatalogTab) mobileCatalogTab.addEventListener('click', () => setMobilePanel('catalog'));
    if (mobileInvoiceTab) mobileInvoiceTab.addEventListener('click', () => setMobilePanel('invoice'));
    if (btnNewBill) {
        btnNewBill.addEventListener('click', () => {
            appState.cart = [];
            renderCartTable();
            updateCalculations();
            const invNumEl = document.getElementById('inv-number');
            if (invNumEl) invNumEl.value = `${appState.settings.invPrefix}${appState.invCounter}`;
            switchView('dashboard');
            showToast('Cleared cart for new bill', 'info');
        });
    }
    switchView('dashboard');
}

// LocalStorage Persistence
function loadStateFromStorage() {
    try {
        const savedSettings = localStorage.getItem('aura_app_settings');
        if (savedSettings) {
            appState.settings = { ...DEFAULT_SETTINGS, ...JSON.parse(savedSettings) };
        }

        const savedHistory = localStorage.getItem('aura_invoices_history');
        if (savedHistory) {
            appState.invoicesHistory = JSON.parse(savedHistory);
        }
        const savedProducts = localStorage.getItem('aura_products');
        if (savedProducts) {
            const products = JSON.parse(savedProducts);
            if (Array.isArray(products)) {
                appState.products = products;
            }
        }
        const savedCounter = localStorage.getItem('aura_inv_counter');
        if (savedCounter) {
            appState.invCounter = parseInt(savedCounter, 10);
        }
        const savedSettingsUpdatedAt = localStorage.getItem('aura_settings_updated_at');
        if (savedSettingsUpdatedAt) {
            appState.settingsUpdatedAt = Number(savedSettingsUpdatedAt) || 0;
        } else if (savedSettings) {
            appState.settingsUpdatedAt = Date.now();
        }

        const invNumEl = document.getElementById('inv-number');
        if (invNumEl) invNumEl.value = `${appState.settings.invPrefix}${appState.invCounter}`;
    } catch (e) {
        console.error('LocalStorage load error', e);
    }
}

function saveStateToStorage() {
    localStateVersion += 1;
    localStorage.setItem('aura_app_settings', JSON.stringify(appState.settings));
    localStorage.setItem('aura_invoices_history', JSON.stringify(appState.invoicesHistory));
    localStorage.setItem('aura_products', JSON.stringify(appState.products));
    localStorage.setItem('aura_inv_counter', appState.invCounter.toString());
    localStorage.setItem('aura_settings_updated_at', (appState.settingsUpdatedAt || 0).toString());
    updateHistoryStats();
    if (syncConfig.mode !== 'local') {
        clearTimeout(syncTimer);
        syncTimer = setTimeout(syncWithServer, 700);
    }
}

function applySettingsUI() {
    const s = appState.settings;

    // Header branding
    const hName = document.getElementById('header-store-name');
    const hTag = document.getElementById('header-store-tagline');
    if (hName) hName.innerText = s.storeName;
    if (hTag) hTag.innerText = s.storeTagline;

    // Settings View Fields
    if (document.getElementById('set-store-name')) document.getElementById('set-store-name').value = s.storeName;
    if (document.getElementById('set-tax-id')) document.getElementById('set-tax-id').value = s.taxId || '';
    if (document.getElementById('set-currency-symbol')) document.getElementById('set-currency-symbol').value = s.currencySymbol;
    if (document.getElementById('set-support-email')) document.getElementById('set-support-email').value = s.supportEmail || '';
    if (document.getElementById('set-default-tax')) document.getElementById('set-default-tax').value = s.defaultTax;
    if (document.getElementById('set-inv-prefix')) document.getElementById('set-inv-prefix').value = s.invPrefix;
    if (document.getElementById('set-printer-hardware')) document.getElementById('set-printer-hardware').value = s.hardwarePrinter;
    const printFormatValues = { A4: 'a4', Letter: 'letter', Receipt: 'thermal80' };
    const selectedPrintFormat = printFormatValues[s.pageFormat] || 'a4';
    const printFormatSelect = document.getElementById('print-format-select');
    if (printFormatSelect) printFormatSelect.value = selectedPrintFormat;
    document.querySelectorAll('.pill-btn[data-fmt]').forEach(button => {
        button.classList.toggle('active', button.dataset.fmt === (s.pageFormat || 'A4'));
    });
    appState.activePrintFormat = selectedPrintFormat;
    setPrintFormatBodyClass(selectedPrintFormat);

    // Dynamic Currency Symbol Elements
    document.querySelectorAll('.curr-sym').forEach(el => el.innerText = s.currencySymbol);

    // Invoice Form defaults
    const sRep = document.getElementById('sales-rep');
    const iNotes = document.getElementById('inv-notes');
    if (sRep) sRep.value = s.ownerName;
    if (iNotes) iNotes.value = s.defaultTerms;

    // Document Titles
    if (document.getElementById('p-a4-brand-name')) document.getElementById('p-a4-brand-name').innerText = s.storeName;
    if (document.getElementById('p-th-store-name')) document.getElementById('p-th-store-name').innerText = s.storeName;
    if (document.getElementById('p-th-store-sub')) document.getElementById('p-th-store-sub').innerText = s.storeTagline;

    populatePrintContainers();
}

function updateHistoryStats() {
    const totalBills = appState.invoicesHistory.length;
    const curr = appState.settings.currencySymbol || '₹';
    const totalSales = appState.invoicesHistory.reduce((sum, inv) => sum + (inv.amount || inv.grandTotal || 0), 0);
    
    const countEl = document.getElementById('stat-bills-count');
    const salesEl = document.getElementById('stat-today-sales');
    if (countEl) countEl.innerText = totalBills.toString();
    if (salesEl) salesEl.innerText = `${curr}${totalSales.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Clean Equipment Catalog Renderer
function renderCatalog(category = 'all', searchQuery = '') {
    const grid = document.getElementById('gear-grid');
    if (!grid) return;
    grid.innerHTML = '';
    const curr = appState.settings.currencySymbol || '₹';

    renderCatalogCategoryTabs(category);

    const query = searchQuery.toLowerCase();
    const filtered = getActiveProducts().filter(item => {
        const matchCat = category === 'all' || item.cat === category;
        const matchSearch = item.title.toLowerCase().includes(query) ||
            (item.sku || '').toLowerCase().includes(query) ||
            (item.cat || '').toLowerCase().includes(query);
        return matchCat && matchSearch;
    });

    if (filtered.length === 0) {
        grid.innerHTML = `<div style="grid-column: 1/-1; text-align: center; padding: 40px; color: var(--text-muted);">
            <i data-lucide="search-x" style="width: 36px; height: 36px; margin-bottom: 8px;"></i>
            <p>No products found. Add products from Product Setup.</p>
        </div>`;
        initLucide();
        return;
    }

    filtered.forEach(item => {
        const card = document.createElement('div');
        card.className = 'gear-card';
        const iconWrap = document.createElement('div');
        iconWrap.className = 'gear-img-wrap gear-img-placeholder';
        iconWrap.innerHTML = '<i data-lucide="package"></i>';

        const info = document.createElement('div');
        info.className = 'gear-info';
        const title = document.createElement('div');
        title.className = 'gear-title';
        title.title = item.title;
        title.textContent = item.title;
        const detail = document.createElement('div');
        detail.className = 'gear-tag-price';
        const categoryTag = document.createElement('span');
        categoryTag.className = 'gear-tag tag-accessory';
        categoryTag.textContent = item.cat;
        const price = document.createElement('span');
        price.className = 'gear-price';
        price.textContent = `${curr}${Number(item.price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        detail.append(categoryTag, price);
        info.append(title, detail);

        const addButton = document.createElement('button');
        addButton.className = 'gear-add-btn';
        addButton.title = 'Add to Bill';
        addButton.innerHTML = '<i data-lucide="plus" style="width:16px;height:16px;"></i>';
        card.append(iconWrap, info, addButton);

        card.addEventListener('click', () => handleAddProductClick(item));
        grid.appendChild(card);
    });

    initLucide();
}

function renderCatalogCategoryTabs(activeCategory) {
    const container = document.getElementById('category-tabs');
    if (!container) return;

    const categories = [...new Set(getActiveProducts().map(item => item.cat).filter(Boolean))]
        .sort((left, right) => left.localeCompare(right));
    const buttons = [{ value: 'all', label: 'All Items' }, ...categories.map(value => ({ value, label: value }))];
    container.replaceChildren();

    buttons.forEach(category => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `cat-tab${category.value === activeCategory ? ' active' : ''}`;
        button.dataset.cat = category.value;
        button.textContent = category.label;
        container.appendChild(button);
    });
}

// Cart & Serial Modal Handlers
function handleAddProductClick(product) {
    // If product already exists in cart, directly increment quantity without opening serial modal again
    const existing = appState.cart.find(i => i.id === product.id || (i.title && i.title.toLowerCase() === product.title.toLowerCase()));
    if (existing) {
        addToCart(product, existing.serialNumber || '');
        return;
    }

    if (product.requiresSerial) {
        appState.pendingSerialItem = { ...product };
        const titleEl = document.getElementById('serial-prod-title');
        const numEl = document.getElementById('input-serial-num');
        const modalEl = document.getElementById('modal-serial');
        if (titleEl) titleEl.innerText = product.title;
        if (numEl) numEl.value = `SN-${Math.floor(10000000 + Math.random() * 90000000)}`;
        if (modalEl) {
            modalEl.style.display = 'flex';
            if (numEl) numEl.focus();
        }
    } else {
        addToCart(product, '');
    }
}

function addToCart(product, serialNumber) {
    // Remove any incomplete draft rows from cart first
    appState.cart = appState.cart.filter(i => i && i.title && i.title.trim() !== '');

    // Match existing product by ID OR Title
    const existingIndex = appState.cart.findIndex(i => i.id === product.id || (i.title && i.title.toLowerCase() === product.title.toLowerCase()));

    if (existingIndex > -1) {
        // Increment quantity alone!
        appState.cart[existingIndex].qty += 1;
        showToast(`Increased quantity of ${product.title} (Qty: ${appState.cart[existingIndex].qty})`, 'success');
    } else {
        // Add new product entry
        appState.cart.push({
            ...product,
            qty: 1,
            disc: 0,
            serialNumber: serialNumber || ''
        });
        showToast(`Added ${product.title} to invoice`, 'success');
    }

    renderCartTable();
    updateCalculations();
    populatePrintContainers();
}

// Populate Datalist Options for Autocomplete Search
function populateCatalogDatalist() {
    const datalist = document.getElementById('catalog-datalist');
    if (!datalist) return;
    datalist.innerHTML = '';
    
    // Add Catalog Products
    getActiveProducts().forEach(item => {
        const option = document.createElement('option');
        option.value = item.title;
        option.label = `${item.sku || item.cat} - ${appState.settings.currencySymbol || '₹'}${item.price}`;
        datalist.appendChild(option);
    });
}

function renderCartTable() {
    populateCatalogDatalist();
    const tbody = document.getElementById('cart-table-body');
    const countBadge = document.getElementById('cart-item-count');
    const mobileCount = document.getElementById('mobile-cart-count');
    const curr = appState.settings.currencySymbol || '₹';

    if (!tbody) return;
    tbody.innerHTML = '';

    // Filter cart so it ONLY contains valid items with titles
    appState.cart = appState.cart.filter(item => item && item.title && item.title.trim() !== '');

    if (countBadge) countBadge.innerText = `${appState.cart.length} ITEMS`;
    if (mobileCount) mobileCount.innerText = appState.cart.length.toString();

    // Render all valid cart items
    appState.cart.forEach((item, index) => {
        const itemTotal = (item.price * item.qty) * (1 - item.disc / 100);
        const tr = document.createElement('tr');

        tr.innerHTML = `
            <td>
                <input type="text" class="table-item-input" data-idx="${index}" placeholder="Type product or service name..." list="catalog-datalist" value="${escapeHtml(item.title)}">
                ${item.serialNumber ? `<span class="cart-serial-badge"><i data-lucide="barcode" style="width:12px;height:12px;"></i> S/N: ${escapeHtml(item.serialNumber)}</span>` : ''}
            </td>
            <td class="text-right">
                <input type="number" class="table-price-input" data-idx="${index}" placeholder="0.00" value="${item.price > 0 ? item.price : ''}" step="0.01">
            </td>
            <td class="text-center">
                <div class="qty-control">
                    <button class="qty-btn btn-dec" data-idx="${index}">-</button>
                    <span class="qty-val">${item.qty}</span>
                    <button class="qty-btn btn-inc" data-idx="${index}">+</button>
                </div>
            </td>
            <td class="text-center">
                <input type="number" class="table-disc-input" data-idx="${index}" value="${item.disc}" min="0" max="100">
            </td>
            <td class="text-right cart-item-total"><strong>${curr}${itemTotal.toFixed(2)}</strong></td>
            <td class="text-center">
                <button class="btn-remove-item" data-idx="${index}" title="Remove Item"><i data-lucide="trash-2" style="width:16px;height:16px;"></i></button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    // Append ONE single clean interactive empty draft row at the bottom for typing next product
    const draftIdx = appState.cart.length;
    const draftTr = document.createElement('tr');
    draftTr.className = 'row-active';
    draftTr.innerHTML = `
        <td>
            <input type="text" class="table-item-input draft-item-input" data-idx="${draftIdx}" placeholder="Type product or service name (e.g. Sony A7 IV)..." list="catalog-datalist" value="">
        </td>
        <td class="text-right">
            <input type="number" class="table-price-input draft-price-input" data-idx="${draftIdx}" placeholder="0.00" value="" step="0.01">
        </td>
        <td class="text-center">
            <div class="qty-control">
                <button class="qty-btn btn-dec" disabled>-</button>
                <span class="qty-val">1</span>
                <button class="qty-btn btn-inc" disabled>+</button>
            </div>
        </td>
        <td class="text-center">
            <input type="number" class="table-disc-input" value="0" min="0" max="100">
        </td>
        <td class="text-right cart-item-total"><strong>${curr}0.00</strong></td>
        <td class="text-center"></td>
    `;
    tbody.appendChild(draftTr);

    initLucide();
    attachInteractiveRowEvents();
}

function attachInteractiveRowEvents() {
    const inputs = document.querySelectorAll('.table-item-input');
    
    inputs.forEach((input) => {
        input.addEventListener('input', (e) => {
            const idx = parseInt(e.target.dataset.idx, 10);
            const val = e.target.value.trim();

            if (idx < appState.cart.length) {
                // Modifying an existing item in cart
                appState.cart[idx].title = val;

                const matchCatalog = getActiveProducts().find(g => g.title.toLowerCase() === val.toLowerCase());
                if (matchCatalog) {
                    appState.cart[idx].price = matchCatalog.price;
                    const priceInput = document.querySelector(`.table-price-input[data-idx="${idx}"]`);
                    if (priceInput) priceInput.value = matchCatalog.price;
                }
                updateCalculations();
                populatePrintContainers();
            } else {
                // Typing in bottom draft row: auto detect price preview without mutating appState.cart yet
                const matchCatalog = getActiveProducts().find(g => g.title.toLowerCase() === val.toLowerCase());
                const draftPriceInput = document.querySelector('.draft-price-input');
                if (matchCatalog && draftPriceInput) {
                    draftPriceInput.value = matchCatalog.price;
                } else if (draftPriceInput) {
                    draftPriceInput.value = '';
                }
            }
        });

        // Enter Key Action or Blur on Draft Row: Commit item into appState.cart and create next row
        function commitDraftRow(e) {
            const idx = parseInt(e.target.dataset.idx, 10);
            const val = e.target.value.trim();

            if (val !== '') {
                if (idx < appState.cart.length) {
                    appState.cart[idx].title = val;
                } else {
                    // Commit bottom draft row into appState.cart ONLY ONCE
                    let itemPrice = 0;
                    const priceInput = document.querySelector(`.table-price-input[data-idx="${idx}"]`);
                    if (priceInput && parseFloat(priceInput.value) > 0) {
                        itemPrice = parseFloat(priceInput.value);
                    } else {
                        const matchCatalog = getActiveProducts().find(g => g.title.toLowerCase() === val.toLowerCase());
                        if (matchCatalog) itemPrice = matchCatalog.price;
                    }

                    appState.cart.push({
                        id: `row-${Date.now()}`,
                        title: val,
                        price: itemPrice,
                        qty: 1,
                        disc: 0,
                        serialNumber: ''
                    });
                }

                renderCartTable();
                updateCalculations();
                populatePrintContainers();

                setTimeout(() => {
                    const nextInputs = document.querySelectorAll('.table-item-input');
                    const targetIdx = Math.min(idx + 1, nextInputs.length - 1);
                    if (nextInputs[targetIdx]) {
                        nextInputs[targetIdx].focus();
                    }
                }, 50);
            }
        }

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commitDraftRow(e);
            }
        });
    });

    document.querySelectorAll('.table-price-input').forEach(input => {
        input.addEventListener('input', (e) => {
            const idx = parseInt(e.target.dataset.idx, 10);
            appState.cart[idx].price = parseFloat(e.target.value) || 0;
            updateCalculations();
            populatePrintContainers();
        });
    });

    document.querySelectorAll('.table-disc-input').forEach(input => {
        input.addEventListener('change', (e) => {
            const idx = parseInt(e.target.dataset.idx, 10);
            let val = parseFloat(e.target.value) || 0;
            if (val < 0) val = 0;
            if (val > 100) val = 100;
            appState.cart[idx].disc = val;
            renderCartTable();
            updateCalculations();
            populatePrintContainers();
        });
    });

    document.querySelectorAll('.btn-inc').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.currentTarget.dataset.idx, 10);
            appState.cart[idx].qty += 1;
            renderCartTable();
            updateCalculations();
            populatePrintContainers();
        });
    });

    document.querySelectorAll('.btn-dec').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.currentTarget.dataset.idx, 10);
            if (appState.cart[idx].qty > 1) {
                appState.cart[idx].qty -= 1;
            } else {
                appState.cart.splice(idx, 1);
            }
            renderCartTable();
            updateCalculations();
            populatePrintContainers();
        });
    });

    document.querySelectorAll('.btn-remove-item').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const idx = parseInt(e.currentTarget.dataset.idx, 10);
            appState.cart.splice(idx, 1);
            renderCartTable();
            updateCalculations();
            populatePrintContainers();
        });
    });
}

// Calculations Engine
function calculateTotals() {
    let subtotal = 0;
    appState.cart.forEach(item => {
        subtotal += (item.price * item.qty) * (1 - item.disc / 100);
    });

    const taxPresetEl = document.getElementById('tax-preset-select');
    const taxSelect = taxPresetEl ? taxPresetEl.value : '0';
    let taxPercent = 0;
    if (taxSelect === 'custom') {
        const cTaxEl = document.getElementById('custom-tax-input');
        taxPercent = cTaxEl ? parseFloat(cTaxEl.value) || 0 : 0;
    } else {
        taxPercent = parseFloat(taxSelect) || 0;
    }
    const taxAmount = (subtotal * taxPercent) / 100;

    const discValEl = document.getElementById('global-disc-val');
    const discTypeEl = document.getElementById('global-disc-type');
    const discVal = discValEl ? parseFloat(discValEl.value) || 0 : 0;
    const discType = discTypeEl ? discTypeEl.value : 'fixed';
    let discountAmount = 0;
    if (discType === 'percent') {
        discountAmount = (subtotal * discVal) / 100;
    } else {
        discountAmount = discVal;
    }

    const shipEl = document.getElementById('shipping-fee');
    const shippingFee = shipEl ? parseFloat(shipEl.value) || 0 : 0;
    const grandTotal = Math.max(0, subtotal + taxAmount - discountAmount + shippingFee);

    return {
        subtotal,
        taxPercent,
        taxAmount,
        discountAmount,
        shippingFee,
        grandTotal
    };
}

function updateEMIBreakdown() {
    const payModeEl = document.getElementById('payment-mode');
    if (!payModeEl) return;
    const payMode = payModeEl.value;
    const emiGroup = document.getElementById('emi-months-group');
    const emiMonthsSelect = document.getElementById('emi-months');
    const emiMonthlyVal = document.getElementById('emi-monthly-val');

    if (!emiGroup || !emiMonthsSelect || !emiMonthlyVal) return;

    if (payMode.includes('EMI')) {
        emiGroup.style.display = 'block';
        const totals = calculateTotals();
        const months = parseInt(emiMonthsSelect.value, 10) || 6;
        const curr = appState.settings.currencySymbol || '₹';
        const totalCents = Math.round(totals.grandTotal * 100);
        const regularCents = Math.round(totalCents / months);
        const finalCents = totalCents - regularCents * (months - 1);
        const regularAmount = regularCents / 100;
        const finalAmount = finalCents / 100;
        const installmentSchedule = finalCents === regularCents
            ? `${curr}${regularAmount.toFixed(2)} / month for ${months} months`
            : `${curr}${regularAmount.toFixed(2)} × ${months - 1} months + ${curr}${finalAmount.toFixed(2)} final`;
        emiMonthlyVal.innerText = `${installmentSchedule} = ${curr}${(totalCents / 100).toFixed(2)} total`;
    } else {
        emiGroup.style.display = 'none';
    }
}

function updateCalculations() {
    const totals = calculateTotals();
    const curr = appState.settings.currencySymbol || '₹';

    const subEl = document.getElementById('calc-subtotal');
    const taxEl = document.getElementById('calc-tax-amount');
    const discEl = document.getElementById('calc-discount-amount');
    const shipEl = document.getElementById('calc-shipping-amount');
    const grandEl = document.getElementById('calc-grand-total');

    if (subEl) subEl.innerText = `${curr}${totals.subtotal.toFixed(2)}`;
    if (taxEl) taxEl.innerText = `${curr}${totals.taxAmount.toFixed(2)}`;
    if (discEl) discEl.innerText = `-${curr}${totals.discountAmount.toFixed(2)}`;
    if (shipEl) shipEl.innerText = `${curr}${totals.shippingFee.toFixed(2)}`;
    if (grandEl) grandEl.innerText = `${curr}${totals.grandTotal.toFixed(2)}`;

    updateEMIBreakdown();
}

function formatDDMMYYYY(now) {
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const year = now.getFullYear();
    return `${day}-${month}-${year}`;
}

function format12HourTime(now) {
    let hours = now.getHours();
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12;
    const strHours = String(hours).padStart(2, '0');
    return `${strHours}:${minutes}:${seconds} ${ampm}`;
}

function initializeCountrySelector() {
    const countrySelect = document.getElementById('country-code-select');
    const phoneLibrary = window.libphonenumber;
    if (!countrySelect || !phoneLibrary) {
        console.error('International phone validation could not initialize: libphonenumber-js is unavailable.');
        return;
    }

    const selectedRegion = countrySelect.value || 'IN';
    const regionNames = typeof Intl.DisplayNames === 'function'
        ? new Intl.DisplayNames(['en'], { type: 'region' })
        : null;
    const countries = phoneLibrary.getCountries().map(region => ({
        region,
        name: regionNames ? regionNames.of(region) || region : region,
        dialCode: phoneLibrary.getCountryCallingCode(region)
    })).sort((left, right) => left.name.localeCompare(right.name));

    countrySelect.replaceChildren();
    countries.forEach(country => {
        const option = document.createElement('option');
        option.value = country.region;
        option.dataset.region = country.region;
        option.dataset.dialCode = country.dialCode;
        option.dataset.countryName = country.name;
        const flag = String.fromCodePoint(...Array.from(
            country.region,
            character => character.charCodeAt(0) + 127397
        ));
        option.textContent = `${flag} +${country.dialCode} (${country.region}) ${country.name}`;
        countrySelect.appendChild(option);
    });

    countrySelect.value = countries.some(country => country.region === selectedRegion)
        ? selectedRegion
        : 'IN';
}

function getCountryDisplayName(region) {
    if (typeof Intl.DisplayNames === 'function') {
        return new Intl.DisplayNames(['en'], { type: 'region' }).of(region) || region;
    }
    return region;
}

function getPhoneNumberParseResult() {
    const phoneInput = document.getElementById('cust-phone');
    const countrySelect = document.getElementById('country-code-select');
    if (!phoneInput || !countrySelect) {
        return { valid: false, message: 'Phone number field is unavailable.' };
    }

    const rawPhone = phoneInput.value.trim();
    const selectedOption = countrySelect.options[countrySelect.selectedIndex];
    const region = selectedOption ? selectedOption.dataset.region : countrySelect.value;
    const countryName = selectedOption ? selectedOption.dataset.countryName : region;
    const dialCode = selectedOption ? selectedOption.dataset.dialCode : '';
    if (!rawPhone) return { valid: false, empty: true, message: `Enter a phone number for ${countryName}.` };

    const phoneLibrary = window.libphonenumber;
    if (!phoneLibrary) {
        return { valid: false, message: 'Phone validation is unavailable. Restart the application and try again.' };
    }

    const isInternational = /^\s*(?:\+|00)/.test(rawPhone);
    const parseValue = rawPhone.replace(/^\s*00/, '+');
    let parsed = isInternational
        ? phoneLibrary.parsePhoneNumberFromString(parseValue)
        : phoneLibrary.parsePhoneNumberFromString(parseValue, region);

    if (!isInternational) {
        const digits = rawPhone.replace(/\D/g, '');
        if ((!parsed || !parsed.isValid()) && dialCode && digits.startsWith(dialCode)) {
            const internationalCandidate = phoneLibrary.parsePhoneNumberFromString(`+${digits}`);
            if (internationalCandidate) parsed = internationalCandidate;
        }
    }

    if (!parsed) {
        return { valid: false, message: `Enter a valid phone number for ${countryName}.` };
    }
    if (parsed.country && parsed.country !== region) {
        const actualCountry = getCountryDisplayName(parsed.country);
        return {
            valid: false,
            parsed,
            message: `This number belongs to ${actualCountry} (+${parsed.countryCallingCode}), but ${countryName} is selected.`
        };
    }
    if (!parsed.isPossible()) {
        return { valid: false, parsed, message: `The number length is not valid for ${countryName}.` };
    }
    if (!parsed.isValid()) {
        return { valid: false, parsed, message: `The starting digits or number pattern are not valid for ${countryName}.` };
    }

    return { valid: true, parsed, region, countryName };
}

function validatePhoneNumber() {
    const phoneInput = document.getElementById('cust-phone');
    const validationHint = document.getElementById('phone-validation-hint');
    if (!phoneInput) return false;

    const result = getPhoneNumberParseResult();
    phoneInput.classList.toggle('phone-valid', result.valid);
    phoneInput.classList.toggle('phone-invalid', !result.valid && !result.empty);
    phoneInput.setAttribute('aria-invalid', String(!result.valid && !result.empty));
    phoneInput.setCustomValidity(result.valid || result.empty ? '' : result.message);

    if (validationHint) {
        validationHint.innerText = result.valid
            ? `✓ Valid ${result.countryName} number (${result.parsed.formatInternational()})`
            : result.message;
        validationHint.style.color = result.valid
            ? '#16a34a'
            : result.empty ? 'var(--text-muted)' : '#dc2626';
    }
    return result.valid;
}

// Hardware Print Spooler & Reference Populator (Dynamic Live Sync with User Inputs)
function populatePrintContainers() {
    const totals = calculateTotals();
    const curr = appState.settings.currencySymbol || '₹';
    const s = appState.settings;

    const cNameEl = document.getElementById('cust-name');
    const cPhoneEl = document.getElementById('cust-phone');
    const cCodeEl = document.getElementById('country-code-select');
    const cEmailEl = document.getElementById('cust-email');
    const cAddrEl = document.getElementById('cust-addr');
    const cTaxEl = document.getElementById('cust-tax-id');
    const invNumEl = document.getElementById('inv-number');
    const salesRepEl = document.getElementById('sales-rep');
    const pModeEl = document.getElementById('payment-mode');
    const pStatusEl = document.getElementById('payment-status');

    const custName = cNameEl ? cNameEl.value.trim() || 'Valued Customer' : 'Valued Customer';
    const selectedCountry = cCodeEl ? cCodeEl.options[cCodeEl.selectedIndex] : null;
    const dialCode = selectedCountry ? selectedCountry.dataset.dialCode : '91';
    const rawPhone = cPhoneEl ? cPhoneEl.value.trim() : '';
    const phoneResult = rawPhone ? getPhoneNumberParseResult() : null;
    const custPhone = rawPhone
        ? phoneResult && phoneResult.valid
            ? phoneResult.parsed.formatInternational()
            : `+${dialCode} ${rawPhone}`
        : '-';

    const custEmail = cEmailEl ? cEmailEl.value.trim() || '-' : '-';
    const custAddr = cAddrEl ? cAddrEl.value.trim() || '-' : '-';
    const custTax = cTaxEl ? cTaxEl.value.trim() || '-' : '-';
    const invNum = invNumEl ? invNumEl.value.trim() || 'INV-2026-1013' : 'INV-2026-1013';
    const salesRep = salesRepEl ? salesRepEl.value.trim() || s.ownerName : s.ownerName;
    const payMode = pModeEl ? pModeEl.value : 'Credit Card';
    const payStatus = pStatusEl ? pStatusEl.value : 'PAID';

    const now = new Date();
    const formattedDate = formatDDMMYYYY(now);
    const formattedTime = format12HourTime(now);

    // Sync A4 Reference Document
    if (document.getElementById('p-a4-brand-name')) document.getElementById('p-a4-brand-name').innerText = s.storeName;
    if (document.getElementById('p-a4-cust-name')) document.getElementById('p-a4-cust-name').innerText = custName;
    if (document.getElementById('p-a4-cust-addr')) document.getElementById('p-a4-cust-addr').innerText = custAddr || '-';
    if (document.getElementById('p-a4-cust-phone')) document.getElementById('p-a4-cust-phone').innerText = custPhone;
    if (document.getElementById('p-a4-cust-company')) document.getElementById('p-a4-cust-company').innerText = custTax;
    if (document.getElementById('p-a4-cust-email')) document.getElementById('p-a4-cust-email').innerText = custEmail;
    if (document.getElementById('p-a4-inv-num')) document.getElementById('p-a4-inv-num').innerText = invNum;
    if (document.getElementById('p-a4-sig-name')) document.getElementById('p-a4-sig-name').innerText = salesRep;
    if (document.getElementById('p-a4-sig-role')) document.getElementById('p-a4-sig-role').innerText = s.ownerRole;
    if (document.getElementById('p-a4-inv-date')) document.getElementById('p-a4-inv-date').innerText = formattedDate;
    if (document.getElementById('p-a4-inv-time')) document.getElementById('p-a4-inv-time').innerText = formattedTime;

    const a4Tbody = document.getElementById('p-a4-table-body');
    if (a4Tbody) {
        a4Tbody.innerHTML = '';
        appState.cart.filter(i => i.title && i.title.trim() !== '').forEach(item => {
            const itemTotal = (item.price * item.qty) * (1 - item.disc / 100);
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td class="text-left">
                    <strong>${escapeHtml(item.title)}</strong>
                    ${item.serialNumber ? `<span class="ref-item-sn">S/N: ${escapeHtml(item.serialNumber)}</span>` : ''}
                </td>
                <td class="text-center">${curr}${item.price.toFixed(2)}</td>
                <td class="text-center">${item.qty}</td>
                <td class="text-right">${curr}${itemTotal.toFixed(2)}</td>
            `;
            a4Tbody.appendChild(tr);
        });
    }

    if (document.getElementById('p-a4-subtotal')) document.getElementById('p-a4-subtotal').innerText = `${curr}${totals.subtotal.toFixed(2)}`;
    if (document.getElementById('p-a4-discount')) document.getElementById('p-a4-discount').innerText = totals.discountAmount > 0 ? `${curr}${totals.discountAmount.toFixed(2)}` : '-';
    if (document.getElementById('p-a4-tax')) document.getElementById('p-a4-tax').innerText = totals.taxAmount > 0 ? `${curr}${totals.taxAmount.toFixed(2)}` : '-';
    if (document.getElementById('p-a4-grand')) document.getElementById('p-a4-grand').innerText = `${curr}${totals.grandTotal.toFixed(2)}`;

    // Sync POS Thermal Receipt Document
    if (document.getElementById('p-th-store-name')) document.getElementById('p-th-store-name').innerText = s.storeName;
    if (document.getElementById('p-th-store-sub')) document.getElementById('p-th-store-sub').innerText = s.storeTagline;
    if (document.getElementById('p-th-inv-num')) document.getElementById('p-th-inv-num').innerText = invNum;
    if (document.getElementById('p-th-inv-date')) document.getElementById('p-th-inv-date').innerText = new Date().toLocaleString();
    if (document.getElementById('p-th-cust-name')) document.getElementById('p-th-cust-name').innerText = custName;
    if (document.getElementById('p-th-cust-phone')) document.getElementById('p-th-cust-phone').innerText = custPhone;
    if (document.getElementById('p-th-pay-mode')) document.getElementById('p-th-pay-mode').innerText = payMode.toUpperCase();
    if (document.getElementById('p-th-pay-status')) document.getElementById('p-th-pay-status').innerText = payStatus;

    const thContainer = document.getElementById('p-th-items-list');
    if (thContainer) {
        thContainer.innerHTML = '';
        appState.cart.filter(i => i.title && i.title.trim() !== '').forEach(item => {
            const itemTotal = (item.price * item.qty) * (1 - item.disc / 100);
            const div = document.createElement('div');
            div.className = 'pos-item-row';
            div.innerHTML = `
                <span class="pos-item-title">${escapeHtml(item.title)}</span>
                ${item.serialNumber ? `<span class="pos-item-sn">S/N: ${escapeHtml(item.serialNumber)}</span>` : ''}
                <div class="pos-item-calc">
                    <span>${item.qty} x ${curr}${item.price.toFixed(2)}</span>
                    <strong>${curr}${itemTotal.toFixed(2)}</strong>
                </div>
            `;
            thContainer.appendChild(div);
        });
    }

    if (document.getElementById('p-th-subtotal')) document.getElementById('p-th-subtotal').innerText = `${curr}${totals.subtotal.toFixed(2)}`;
    if (document.getElementById('p-th-tax')) document.getElementById('p-th-tax').innerText = `${curr}${totals.taxAmount.toFixed(2)}`;
    if (document.getElementById('p-th-disc')) document.getElementById('p-th-disc').innerText = `-${curr}${totals.discountAmount.toFixed(2)}`;
    if (document.getElementById('p-th-ship')) document.getElementById('p-th-ship').innerText = `${curr}${totals.shippingFee.toFixed(2)}`;
    if (document.getElementById('p-th-grand')) document.getElementById('p-th-grand').innerText = `${curr}${totals.grandTotal.toFixed(2)}`;

    const qrContainerTh = document.getElementById('p-th-qrcode');
    if (qrContainerTh) {
        qrContainerTh.innerHTML = '';
        if (window.auraBilling) {
            const qrText = `https://auraoptics.com/verify?inv=${invNum}&total=${totals.grandTotal.toFixed(2)}`;
            window.auraBilling.generateQrCode(qrText).then(dataUrl => {
                if (!qrContainerTh.isConnected) return;
                const image = document.createElement('img');
                image.src = dataUrl;
                image.width = 65;
                image.height = 65;
                image.alt = 'Invoice verification QR code';
                qrContainerTh.appendChild(image);
            }).catch(error => {
                console.error('Invoice QR code generation failed:', error);
            });
        }
    }
}

function saveInvoiceToHistory() {
    const items = appState.cart.filter(item => item && item.title && item.title.trim() !== '');
    if (items.length === 0) return null;

    const readValue = id => {
        const field = document.getElementById(id);
        return field ? field.value.trim() : '';
    };
    const invoiceNumberField = document.getElementById('inv-number');
    const invNum = readValue('inv-number') || `${appState.settings.invPrefix}${appState.invCounter}`;
    if (invoiceNumberField && !invoiceNumberField.value.trim()) invoiceNumberField.value = invNum;

    const existing = appState.invoicesHistory.find(invoice => invoice.invNum === invNum);
    const totals = calculateTotals();
    const paymentStatus = readValue('payment-status') || 'PAID';
    const savedAt = Date.now();
    const countrySelect = document.getElementById('country-code-select');
    const selectedCountry = countrySelect ? countrySelect.options[countrySelect.selectedIndex] : null;
    const invoice = {
        id: existing ? existing.id : `invoice-${savedAt}-${Math.floor(Math.random() * 1000000)}`,
        invNum,
        custName: readValue('cust-name') || 'Valued Customer',
        countryCode: selectedCountry ? `+${selectedCountry.dataset.dialCode}` : '+91',
        countryRegion: selectedCountry ? selectedCountry.dataset.region : 'IN',
        phone: readValue('cust-phone'),
        email: readValue('cust-email'),
        address: readValue('cust-addr'),
        taxId: readValue('cust-tax-id'),
        salesRep: readValue('sales-rep'),
        paymentMode: readValue('payment-mode'),
        paymentStatus,
        status: paymentStatus,
        notes: readValue('inv-notes'),
        date: existing ? existing.date : new Date().toLocaleDateString(),
        amount: totals.grandTotal,
        grandTotal: totals.grandTotal,
        subtotal: totals.subtotal,
        taxPercent: totals.taxPercent,
        taxAmount: totals.taxAmount,
        globalDiscountValue: readValue('global-disc-val'),
        globalDiscountType: readValue('global-disc-type'),
        discountAmount: totals.discountAmount,
        shippingFee: totals.shippingFee,
        taxSelection: readValue('tax-preset-select'),
        customTaxValue: readValue('custom-tax-input'),
        emiMonths: readValue('emi-months'),
        currencySymbol: appState.settings.currencySymbol,
        initials: getInitials(readValue('cust-name')),
        items: items.map(item => ({ ...item })),
        createdAt: existing ? existing.createdAt || existing.updatedAt : savedAt,
        updatedAt: savedAt
    };

    if (existing) {
        appState.invoicesHistory = appState.invoicesHistory.map(item =>
            item.invNum === invNum ? invoice : item
        );
    } else {
        appState.invoicesHistory.unshift(invoice);
        const numericSuffix = invNum.match(/(\d+)$/);
        const nextCounter = numericSuffix ? Number(numericSuffix[1]) + 1 : appState.invCounter + 1;
        appState.invCounter = Math.max(appState.invCounter + 1, nextCounter);
    }

    saveStateToStorage();
    renderEnterpriseHistoryTable();
    return { invoice, isNew: !existing };
}

function executeHardwarePrint() {
    const validItems = appState.cart.filter(i => i.title && i.title.trim() !== '');
    if (validItems.length === 0) {
        showToast('Cannot print an empty invoice. Enter product items first.', 'error');
        return;
    }
    if (!validatePhoneNumber()) {
        const phoneResult = getPhoneNumberParseResult();
        showToast(phoneResult.message, 'error');
        return;
    }

    populatePrintContainers();

    const formatSelect = document.getElementById('print-format-select');
    const selectedFormat = formatSelect ? formatSelect.value : 'a4';
    appState.activePrintFormat = selectedFormat;

    setPrintFormatBodyClass(selectedFormat);
    saveInvoiceToHistory();

    showToast(`Sending to hardware printer (${selectedFormat.toUpperCase()} format)...`, 'success');

    setTimeout(() => {
        window.print();
    }, 250);
}

function renderEnterpriseHistoryTable(statusFilter = 'all', searchQuery = '') {
    const tbody = document.getElementById('history-enterprise-tbody');
    const emptyState = document.getElementById('history-enterprise-empty');
    const paginationInfo = document.getElementById('pagination-info');
    const paginationControls = document.getElementById('history-pagination-controls');
    const dateRange = document.getElementById('history-date-range');
    const curr = appState.settings.currencySymbol || '₹';
    if (!tbody) return;
    tbody.innerHTML = '';

    const range = dateRange ? dateRange.value : 'all';
    const cutoff = range === 'all' ? 0 : Date.now() - Number(range) * 24 * 60 * 60 * 1000;
    const filtered = appState.invoicesHistory.filter(inv => {
        const paymentStatus = String(inv.paymentStatus || inv.status || '').toUpperCase();
        const matchStatus = statusFilter === 'all' ||
            (statusFilter === 'Paid' && paymentStatus === 'PAID') ||
            (statusFilter === 'Pending' && paymentStatus === 'PARTIAL') ||
            (statusFilter === 'Overdue' && (paymentStatus === 'DUE' || paymentStatus === 'OVERDUE'));
        const matchSearch = String(inv.invNum || '').toLowerCase().includes(searchQuery.toLowerCase()) ||
                            String(inv.custName || '').toLowerCase().includes(searchQuery.toLowerCase());
        const dateValue = Number(inv.updatedAt || inv.createdAt) || Date.parse(inv.date || '');
        const matchDate = range === 'all' || !Number.isFinite(dateValue) || dateValue >= cutoff;
        return matchStatus && matchSearch && matchDate;
    });

    if (filtered.length === 0) {
        if (emptyState) emptyState.style.display = 'block';
        if (paginationInfo) paginationInfo.innerText = `Showing 0 to 0 of 0 results`;
        if (paginationControls) paginationControls.replaceChildren();
        historyCurrentPage = 1;
        return;
    }
    if (emptyState) emptyState.style.display = 'none';

    const pageCount = Math.ceil(filtered.length / HISTORY_PAGE_SIZE);
    historyCurrentPage = Math.min(Math.max(historyCurrentPage, 1), pageCount);
    const startIndex = (historyCurrentPage - 1) * HISTORY_PAGE_SIZE;
    const pageInvoices = filtered.slice(startIndex, startIndex + HISTORY_PAGE_SIZE);
    if (paginationInfo) {
        paginationInfo.innerText = `Showing ${startIndex + 1} to ${Math.min(startIndex + pageInvoices.length, filtered.length)} of ${filtered.length} results`;
    }

    if (paginationControls) {
        paginationControls.replaceChildren();
        const addPageButton = (label, page, className, ariaLabel) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = className;
            button.textContent = label;
            button.dataset.page = String(page);
            button.setAttribute('aria-label', ariaLabel);
            if (page === historyCurrentPage) button.classList.add('active');
            paginationControls.appendChild(button);
        };
        if (pageCount > 1) {
            addPageButton('<', historyCurrentPage - 1, 'page-nav-btn', 'Previous page');
            const firstPage = Math.max(1, historyCurrentPage - 2);
            const lastPage = Math.min(pageCount, historyCurrentPage + 2);
            if (firstPage > 1) {
                addPageButton('1', 1, 'page-num-btn', 'Page 1');
                if (firstPage > 2) {
                    const dots = document.createElement('span');
                    dots.className = 'dots';
                    dots.textContent = '...';
                    paginationControls.appendChild(dots);
                }
            }
            for (let page = firstPage; page <= lastPage; page += 1) {
                addPageButton(String(page), page, 'page-num-btn', `Page ${page}`);
            }
            if (lastPage < pageCount) {
                if (lastPage < pageCount - 1) {
                    const dots = document.createElement('span');
                    dots.className = 'dots';
                    dots.textContent = '...';
                    paginationControls.appendChild(dots);
                }
                addPageButton(String(pageCount), pageCount, 'page-num-btn', `Page ${pageCount}`);
            }
            addPageButton('>', historyCurrentPage + 1, 'page-nav-btn', 'Next page');
            const previousButton = paginationControls.querySelector('[aria-label="Previous page"]');
            const nextButton = paginationControls.querySelector('[aria-label="Next page"]');
            if (previousButton) previousButton.disabled = historyCurrentPage === 1;
            if (nextButton) nextButton.disabled = historyCurrentPage === pageCount;
        }
    }

    pageInvoices.forEach(inv => {
        const tr = document.createElement('tr');
        let badgeClass = 'paid';
        const paymentStatus = String(inv.paymentStatus || inv.status || '').toUpperCase();
        if (paymentStatus === 'DUE' || paymentStatus === 'OVERDUE') badgeClass = 'overdue';
        if (paymentStatus === 'PARTIAL') badgeClass = 'pending';
        const statusLabel = paymentStatus === 'DUE' ? 'Unpaid' :
            paymentStatus === 'PARTIAL' ? 'Pending' :
            paymentStatus === 'PAID' ? 'Paid' : (inv.status || inv.paymentStatus || '');

        const amountVal = inv.amount || inv.grandTotal || 0;

        tr.innerHTML = `
            <td><strong>${escapeHtml(inv.invNum || '')}</strong></td>
            <td>
                <div class="cust-avatar-cell">
                    <div class="avatar-circle">${escapeHtml(inv.initials || getInitials(inv.custName))}</div>
                    <span>${escapeHtml(inv.custName || '')}</span>
                </div>
            </td>
            <td>${escapeHtml(inv.date || '')}</td>
            <td><strong>${escapeHtml(curr)}${(Number(amountVal) || 0).toLocaleString('en-US', { minimumFractionDigits: 2 })}</strong></td>
            <td><span class="badge-status ${badgeClass}">${escapeHtml(statusLabel)}</span></td>
            <td class="text-right">
                <button class="btn btn-outline btn-sm btn-load-inv" data-num="${escapeHtml(inv.invNum || '')}">Load</button>
            </td>
        `;
        tbody.appendChild(tr);
    });

    document.querySelectorAll('.btn-load-inv').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const invNum = e.currentTarget.dataset.num;
            const targetInv = appState.invoicesHistory.find(i => i.invNum === invNum);
            if (targetInv) {
                const values = {
                    'inv-number': targetInv.invNum,
                    'cust-name': targetInv.custName,
                    'cust-phone': targetInv.phone,
                    'cust-email': targetInv.email,
                    'cust-addr': targetInv.address,
                    'cust-tax-id': targetInv.taxId,
                    'sales-rep': targetInv.salesRep,
                    'payment-mode': targetInv.paymentMode,
                    'payment-status': targetInv.paymentStatus,
                    'inv-notes': targetInv.notes,
                    'tax-preset-select': targetInv.taxSelection,
                    'custom-tax-input': targetInv.customTaxValue,
                    'global-disc-val': targetInv.globalDiscountValue,
                    'global-disc-type': targetInv.globalDiscountType,
                    'shipping-fee': targetInv.shippingFee,
                    'emi-months': targetInv.emiMonths
                };
                Object.entries(values).forEach(([fieldId, value]) => {
                    const field = document.getElementById(fieldId);
                    if (field && value !== undefined && value !== null) field.value = value;
                });
                const countrySelect = document.getElementById('country-code-select');
                if (countrySelect) {
                    let region = targetInv.countryRegion;
                    if (!region && targetInv.phone && window.libphonenumber) {
                        const parsedPhone = window.libphonenumber.parsePhoneNumberFromString(targetInv.phone);
                        region = parsedPhone ? parsedPhone.country : '';
                    }
                    if (!region && targetInv.countryCode) {
                        const dialCode = String(targetInv.countryCode).replace(/\D/g, '');
                        const matchingOption = Array.from(countrySelect.options).find(option =>
                            option.dataset.dialCode === dialCode
                        );
                        region = matchingOption ? matchingOption.dataset.region : '';
                    }
                    if (region && Array.from(countrySelect.options).some(option => option.value === region)) {
                        countrySelect.value = region;
                    }
                }
                appState.cart = Array.isArray(targetInv.items)
                    ? targetInv.items.map(item => ({ ...item }))
                    : [];
                renderCartTable();
                updateEMIBreakdown();
                updateCalculations();
                validatePhoneNumber();
                populatePrintContainers();
                switchToDashboardAfterLoad();
                showToast(`Loaded invoice ${targetInv.invNum}`, 'success');
            }
        });
    });
}

function switchToDashboardAfterLoad() {
    const dashboard = document.getElementById('view-dashboard');
    const history = document.getElementById('view-history');
    const settings = document.getElementById('view-settings');
    const products = document.getElementById('view-products');
    if (dashboard) dashboard.style.display = 'grid';
    if (history) history.style.display = 'none';
    if (settings) settings.style.display = 'none';
    if (products) products.style.display = 'none';
    document.body.classList.add('dashboard-active', 'mobile-show-invoice');
    document.body.classList.remove('mobile-show-catalog');
    const invoiceTab = document.getElementById('mtab-invoice');
    const catalogTab = document.getElementById('mtab-catalog');
    if (invoiceTab) invoiceTab.classList.add('active');
    if (catalogTab) catalogTab.classList.remove('active');
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function getInitials(name) {
    if (!name) return 'CU';
    const parts = name.trim().split(' ');
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return parts[0].substring(0, 2).toUpperCase();
}

// Event Listeners Binding
function renderProductManagementTable() {
    const tbody = document.getElementById('product-table-body');
    const count = document.getElementById('product-count');
    if (!tbody) return;

    tbody.replaceChildren();
    const products = getActiveProducts();
    if (count) count.textContent = products.length.toString();

    if (products.length === 0) {
        const row = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = 6;
        cell.className = 'empty-products';
        cell.textContent = 'No products yet. Add a product to make it available in the invoice catalog.';
        row.appendChild(cell);
        tbody.appendChild(row);
        return;
    }

    const currency = appState.settings.currencySymbol || '₹';
    products.forEach(product => {
        const row = document.createElement('tr');
        [
            product.title,
            product.sku || '-',
            product.cat,
            `${currency}${Number(product.price).toFixed(2)}`,
            product.requiresSerial ? 'Yes' : 'No'
        ].forEach(value => {
            const cell = document.createElement('td');
            cell.textContent = value;
            row.appendChild(cell);
        });

        const actionsCell = document.createElement('td');
        actionsCell.className = 'product-table-actions';
        [
            { action: 'edit', label: 'Edit', className: 'btn btn-secondary' },
            { action: 'delete', label: 'Delete', className: 'btn btn-outline' }
        ].forEach(action => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = action.className;
            button.dataset.productAction = action.action;
            button.dataset.productId = product.id;
            button.textContent = action.label;
            actionsCell.appendChild(button);
        });
        row.appendChild(actionsCell);
        tbody.appendChild(row);
    });
}

function openProductModal(product = null) {
    const form = document.getElementById('product-form');
    const modal = document.getElementById('modal-product');
    if (!form || !modal) return;

    form.reset();
    document.getElementById('product-id').value = product ? product.id : '';
    document.getElementById('product-name').value = product ? product.title : '';
    document.getElementById('product-sku').value = product ? product.sku : '';
    document.getElementById('product-category').value = product ? product.cat : '';
    document.getElementById('product-price').value = product ? product.price : '';
    document.getElementById('product-requires-serial').checked = product ? !!product.requiresSerial : false;
    document.getElementById('product-modal-title').textContent = product ? 'Edit Product' : 'Add Product';
    document.getElementById('btn-save-product').textContent = product ? 'Save Changes' : 'Save Product';
    modal.style.display = 'flex';
    document.getElementById('product-name').focus();
}

function closeProductModal() {
    const modal = document.getElementById('modal-product');
    if (modal) modal.style.display = 'none';
}

function setupEventListeners() {
    // App Settings Page Controls
    const btnSaveSettings = document.getElementById('btn-settings-save');
    if (btnSaveSettings) {
        btnSaveSettings.addEventListener('click', () => {
            const sName = document.getElementById('set-store-name');
            const sTax = document.getElementById('set-tax-id');
            const sCurr = document.getElementById('set-currency-symbol');
            const sEmail = document.getElementById('set-support-email');
            const sDefTax = document.getElementById('set-default-tax');
            const sPrefix = document.getElementById('set-inv-prefix');
            const sPrinter = document.getElementById('set-printer-hardware');
            const activeFormat = document.querySelector('.pill-btn.active[data-fmt]');

            if (sName) appState.settings.storeName = sName.value.trim() || 'AURA OPTICS';
            if (sTax) appState.settings.taxId = sTax.value.trim();
            if (sCurr) appState.settings.currencySymbol = sCurr.value;
            if (sEmail) appState.settings.supportEmail = sEmail.value.trim();
            if (sDefTax) appState.settings.defaultTax = sDefTax.value;
            if (sPrefix) appState.settings.invPrefix = sPrefix.value.trim() || 'INV-AO-';
            if (sPrinter) appState.settings.hardwarePrinter = sPrinter.value;
            if (activeFormat) appState.settings.pageFormat = activeFormat.dataset.fmt;
            appState.settingsUpdatedAt = Date.now();

            saveStateToStorage();
            applySettingsUI();
            renderCatalog('all');
            renderCartTable();
            updateCalculations();

            showToast('App Settings saved successfully!', 'success');
        });
    }

    const btnAddProduct = document.getElementById('btn-add-product');
    const btnCloseProduct = document.getElementById('close-product-modal');
    const btnCancelProduct = document.getElementById('btn-cancel-product');
    const productForm = document.getElementById('product-form');
    const productTable = document.getElementById('product-table-body');

    if (btnAddProduct) btnAddProduct.addEventListener('click', () => openProductModal());
    if (btnCloseProduct) btnCloseProduct.addEventListener('click', closeProductModal);
    if (btnCancelProduct) btnCancelProduct.addEventListener('click', closeProductModal);

    if (productForm) {
        productForm.addEventListener('submit', event => {
            event.preventDefault();

            const id = document.getElementById('product-id').value;
            const title = document.getElementById('product-name').value.trim();
            const sku = document.getElementById('product-sku').value.trim();
            const category = document.getElementById('product-category').value.trim();
            const priceValue = document.getElementById('product-price').value;
            const price = Number(priceValue);
            const requiresSerial = document.getElementById('product-requires-serial').checked;

            if (!title || !category || priceValue === '' || !Number.isFinite(price) || price < 0) {
                showToast('Enter a product name, category, and valid non-negative price.', 'error');
                return;
            }
            if (category.toLowerCase() === 'all') {
                showToast('"All" is reserved for the catalog filter. Choose another category.', 'error');
                return;
            }
            if (sku && getActiveProducts().some(product =>
                product.id !== id && product.sku && product.sku.toLowerCase() === sku.toLowerCase()
            )) {
                showToast('That product code is already in use.', 'error');
                return;
            }

            const existingProduct = id ? appState.products.find(existing => existing.id === id) : null;
            const product = {
                id: id || `product-${Date.now()}-${Math.floor(Math.random() * 1000000)}`,
                title,
                sku,
                cat: category,
                price,
                requiresSerial,
                createdAt: existingProduct ? existingProduct.createdAt || existingProduct.updatedAt : Date.now(),
                updatedAt: Date.now()
            };

            if (id) {
                appState.products = appState.products.map(existing => existing.id === id ? product : existing);
            } else {
                appState.products.push(product);
            }

            saveStateToStorage();
            renderProductManagementTable();
            renderCatalog('all', document.getElementById('catalog-search').value);
            renderCartTable();
            closeProductModal();
            showToast(id ? 'Product updated.' : 'Product added to catalog.', 'success');
        });
    }

    if (productTable) {
        productTable.addEventListener('click', event => {
            const button = event.target.closest('[data-product-action]');
            if (!button || !productTable.contains(button)) return;

            const product = appState.products.find(item => item.id === button.dataset.productId);
            if (!product) return;

            if (button.dataset.productAction === 'edit') {
                openProductModal(product);
            } else if (button.dataset.productAction === 'delete' &&
                confirm(`Delete "${product.title}" from the catalog? Existing invoices will not be changed.`)) {
                const deletedAt = Date.now();
                appState.products = appState.products.map(item => item.id === product.id
                    ? { ...item, deletedAt, updatedAt: deletedAt }
                    : item);
                saveStateToStorage();
                renderProductManagementTable();
                renderCatalog('all', document.getElementById('catalog-search').value);
                renderCartTable();
                showToast('Product removed from catalog.', 'success');
            }
        });
    }

    // App storage check
    const btnDiagnostics = document.getElementById('btn-run-diagnostics');
    if (btnDiagnostics) {
        btnDiagnostics.addEventListener('click', () => {
            const probeKey = 'aura_storage_diagnostic_probe';
            try {
                localStorage.setItem(probeKey, 'ok');
                const storageWorks = localStorage.getItem(probeKey) === 'ok';
                localStorage.removeItem(probeKey);
                if (!storageWorks) throw new Error('The saved value could not be read back.');
                showToast('App storage is working. Printer output must be checked from the system print dialog.', 'success');
            } catch (error) {
                showToast(`App storage check failed: ${error.message}`, 'error');
            }
        });
    }

    document.querySelectorAll('.pill-btn[data-fmt]').forEach(button => {
        button.addEventListener('click', () => {
            document.querySelectorAll('.pill-btn[data-fmt]').forEach(pill => pill.classList.remove('active'));
            button.classList.add('active');
            appState.settings.pageFormat = button.dataset.fmt;
            const formatMap = { A4: 'a4', Letter: 'letter', Receipt: 'thermal80' };
            const selectedFormat = formatMap[button.dataset.fmt] || 'a4';
            const formatSelect = document.getElementById('print-format-select');
            if (formatSelect) formatSelect.value = selectedFormat;
            appState.activePrintFormat = selectedFormat;
            setPrintFormatBodyClass(selectedFormat);
        });
    });

    // Catalog Search & Filters
    const searchInput = document.getElementById('catalog-search');
    const clearBtn = document.getElementById('clear-search');
    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            const query = e.target.value;
            if (clearBtn) clearBtn.style.display = query ? 'block' : 'none';
            const activeTabEl = document.querySelector('.cat-tab.active');
            const activeTab = activeTabEl ? activeTabEl.dataset.cat : 'all';
            renderCatalog(activeTab, query);
        });
    }
    if (clearBtn) {
        clearBtn.addEventListener('click', () => {
            if (searchInput) searchInput.value = '';
            clearBtn.style.display = 'none';
            const activeTabEl = document.querySelector('.cat-tab.active');
            const activeTab = activeTabEl ? activeTabEl.dataset.cat : 'all';
            renderCatalog(activeTab, '');
        });
    }

    const categoryTabs = document.getElementById('category-tabs');
    if (categoryTabs) {
        categoryTabs.addEventListener('click', event => {
            const tab = event.target.closest('.cat-tab');
            if (!tab || !categoryTabs.contains(tab)) return;

            const searchVal = searchInput ? searchInput.value : '';
            renderCatalog(tab.dataset.cat, searchVal);
        });
    }

    // Invoices Log View Filters
    const historySearch = document.getElementById('history-search-input');
    if (historySearch) {
        historySearch.addEventListener('input', (e) => {
            const activeStatusEl = document.querySelector('.status-pill-btn.active');
            const activeStatus = activeStatusEl ? activeStatusEl.dataset.status : 'all';
            historyCurrentPage = 1;
            renderEnterpriseHistoryTable(activeStatus, e.target.value);
        });
    }

    document.querySelectorAll('.status-pill-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('.status-pill-btn').forEach(b => b.classList.remove('active'));
            e.currentTarget.classList.add('active');
            const searchVal = historySearch ? historySearch.value : '';
            historyCurrentPage = 1;
            renderEnterpriseHistoryTable(e.currentTarget.dataset.status, searchVal);
        });
    });
    const historyDateRange = document.getElementById('history-date-range');
    if (historyDateRange) {
        historyDateRange.addEventListener('change', () => {
            const activeStatusEl = document.querySelector('.status-pill-btn.active');
            historyCurrentPage = 1;
            renderEnterpriseHistoryTable(
                activeStatusEl ? activeStatusEl.dataset.status : 'all',
                historySearch ? historySearch.value : ''
            );
        });
    }
    const historyPagination = document.getElementById('history-pagination-controls');
    if (historyPagination) {
        historyPagination.addEventListener('click', event => {
            const button = event.target.closest('button[data-page]');
            if (!button || !historyPagination.contains(button) || button.disabled) return;
            historyCurrentPage = Number(button.dataset.page);
            const activeStatusEl = document.querySelector('.status-pill-btn.active');
            renderEnterpriseHistoryTable(
                activeStatusEl ? activeStatusEl.dataset.status : 'all',
                historySearch ? historySearch.value : ''
            );
        });
    }

    const btnExportCSV = document.getElementById('btn-history-export-csv');
    if (btnExportCSV) btnExportCSV.addEventListener('click', exportHistoryToCSV);

    // Serial Modal Actions
    const btnConfSerial = document.getElementById('btn-confirm-serial');
    const btnSkipSerial = document.getElementById('btn-skip-serial');
    const btnCloseSerial = document.getElementById('close-serial-modal');
    if (btnConfSerial) {
        btnConfSerial.addEventListener('click', () => {
            const sInput = document.getElementById('input-serial-num');
            const serial = sInput ? sInput.value.trim() : '';
            if (appState.pendingSerialItem) {
                addToCart(appState.pendingSerialItem, serial);
                appState.pendingSerialItem = null;
            }
            const modalEl = document.getElementById('modal-serial');
            if (modalEl) modalEl.style.display = 'none';
        });
    }
    if (btnSkipSerial) {
        btnSkipSerial.addEventListener('click', () => {
            if (appState.pendingSerialItem) {
                addToCart(appState.pendingSerialItem, '');
                appState.pendingSerialItem = null;
            }
            const modalEl = document.getElementById('modal-serial');
            if (modalEl) modalEl.style.display = 'none';
        });
    }
    if (btnCloseSerial) {
        btnCloseSerial.addEventListener('click', () => {
            const modalEl = document.getElementById('modal-serial');
            if (modalEl) modalEl.style.display = 'none';
        });
    }

    // Add Item Custom Modal Handlers
    const btnCustomItem = document.getElementById('btn-add-custom-item');
    const btnCloseCustom = document.getElementById('close-custom-modal');
    const btnCancelCustom = document.getElementById('btn-cancel-custom');
    const btnSaveCustom = document.getElementById('btn-save-custom');
    if (btnCustomItem) btnCustomItem.addEventListener('click', () => { const m = document.getElementById('modal-custom-item'); if (m) m.style.display = 'flex'; });
    if (btnCloseCustom) btnCloseCustom.addEventListener('click', () => { const m = document.getElementById('modal-custom-item'); if (m) m.style.display = 'none'; });
    if (btnCancelCustom) btnCancelCustom.addEventListener('click', () => { const m = document.getElementById('modal-custom-item'); if (m) m.style.display = 'none'; });
    if (btnSaveCustom) {
        btnSaveCustom.addEventListener('click', () => {
            const title = document.getElementById('custom-title').value.trim();
            const price = parseFloat(document.getElementById('custom-price').value) || 0;
            const serial = document.getElementById('custom-serial').value.trim();
            const qty = parseInt(document.getElementById('custom-qty').value, 10) || 1;
            const cat = document.getElementById('custom-cat').value;

            if (!title) {
                showToast('Please enter an item description', 'error');
                return;
            }

            const customObj = {
                id: `custom-${Date.now()}`,
                title,
                cat,
                sku: 'MANUAL-ITEM',
                price,
                qty,
                disc: 0,
                serialNumber: serial
            };

            appState.cart.push(customObj);
            renderCartTable();
            updateCalculations();
            const m = document.getElementById('modal-custom-item');
            if (m) m.style.display = 'none';
            document.getElementById('custom-title').value = '';
            document.getElementById('custom-price').value = '';
            showToast('Manual item added to table', 'success');
        });
    }

    // Live input listeners for real-time print document synchronization & phone validation
    const phoneInputEl = document.getElementById('cust-phone');
    const countrySelectEl = document.getElementById('country-code-select');
    if (phoneInputEl) {
        phoneInputEl.addEventListener('input', () => { validatePhoneNumber(); populatePrintContainers(); });
        phoneInputEl.addEventListener('keyup', () => { validatePhoneNumber(); populatePrintContainers(); });
    }
    if (countrySelectEl) {
        countrySelectEl.addEventListener('change', () => { validatePhoneNumber(); populatePrintContainers(); });
    }
    validatePhoneNumber();

    const emiSelectEl = document.getElementById('emi-months');
    if (emiSelectEl) {
        emiSelectEl.addEventListener('change', () => { updateEMIBreakdown(); populatePrintContainers(); });
    }

    ['cust-name', 'cust-email', 'cust-addr', 'cust-tax-id', 'inv-number', 'sales-rep', 'payment-mode', 'payment-status', 'inv-notes'].forEach(fieldId => {
        const el = document.getElementById(fieldId);
        if (el) {
            el.addEventListener('input', () => {
                if (fieldId === 'payment-mode') updateEMIBreakdown();
                populatePrintContainers();
            });
            el.addEventListener('change', () => {
                if (fieldId === 'payment-mode') updateEMIBreakdown();
                populatePrintContainers();
            });
        }
    });

    // Format Dropdown Selector
    const printFormatEl = document.getElementById('print-format-select');
    if (printFormatEl) {
        printFormatEl.addEventListener('change', (e) => {
            appState.activePrintFormat = e.target.value;
            setPrintFormatBodyClass(e.target.value);
            const settingsFormat = { a4: 'A4', a5: 'A4', letter: 'Letter', thermal80: 'Receipt', thermal58: 'Receipt' };
            appState.settings.pageFormat = settingsFormat[e.target.value] || 'A4';
            document.querySelectorAll('.pill-btn[data-fmt]').forEach(button => {
                button.classList.toggle('active', button.dataset.fmt === appState.settings.pageFormat);
            });
            showToast(`Print paper format set to ${e.target.value.toUpperCase()}`, 'info');
        });
    }

    // Print Button
    const btnPrintHw = document.getElementById('btn-print-hardware');
    if (btnPrintHw) btnPrintHw.addEventListener('click', executeHardwarePrint);

    // Save Draft
    const btnSaveDraft = document.getElementById('btn-save-draft');
    if (btnSaveDraft) {
        btnSaveDraft.addEventListener('click', () => {
            const validItems = appState.cart.filter(i => i.title && i.title.trim() !== '');
            if (validItems.length === 0) {
                showToast('Cannot save an empty invoice', 'error');
                return;
            }
            if (!validatePhoneNumber()) {
                const phoneResult = getPhoneNumberParseResult();
                showToast(phoneResult.message, 'error');
                return;
            }
            const result = saveInvoiceToHistory();
            showToast(result.isNew ? 'Bill saved to invoice history.' : 'Bill changes saved.', 'success');
        });
    }

    // Preview Modal & Format Toggle Pills
    const btnPrevModal = document.getElementById('btn-preview-modal');
    const closePrevModal = document.getElementById('close-preview-modal');
    const btnClosePrev = document.getElementById('btn-close-prev');
    const btnPrintFromModal = document.getElementById('btn-print-from-modal');
    const prevPillA4 = document.getElementById('prev-pill-a4');
    const prevPillThermal = document.getElementById('prev-pill-thermal');

    if (btnPrevModal) {
        btnPrevModal.addEventListener('click', () => {
            const validItems = appState.cart.filter(i => i && i.title && i.title.trim() !== '');
            if (validItems.length === 0) {
                showToast('Cart is empty. Enter items to preview.', 'error');
                return;
            }
            if (!validatePhoneNumber()) {
                const phoneResult = getPhoneNumberParseResult();
                showToast(phoneResult.message, 'error');
                return;
            }
            populatePrintContainers();
            const formatSelect = document.getElementById('print-format-select');
            const activeFmt = formatSelect ? formatSelect.value : 'a4';
            renderPreviewModalContent(activeFmt);
            const m = document.getElementById('modal-preview');
            if (m) m.style.display = 'flex';
        });
    }

    if (prevPillA4) {
        prevPillA4.addEventListener('click', () => {
            if (printFormatEl) printFormatEl.value = 'a4';
            appState.activePrintFormat = 'a4';
            setPrintFormatBodyClass('a4');
            renderPreviewModalContent('a4');
        });
    }
    if (prevPillThermal) {
        prevPillThermal.addEventListener('click', () => {
            if (printFormatEl) printFormatEl.value = 'thermal80';
            appState.activePrintFormat = 'thermal80';
            setPrintFormatBodyClass('thermal80');
            renderPreviewModalContent('thermal80');
        });
    }

    if (closePrevModal) closePrevModal.addEventListener('click', () => { const m = document.getElementById('modal-preview'); if (m) m.style.display = 'none'; });
    if (btnClosePrev) btnClosePrev.addEventListener('click', () => { const m = document.getElementById('modal-preview'); if (m) m.style.display = 'none'; });
    if (btnPrintFromModal) {
        btnPrintFromModal.addEventListener('click', () => {
            if (appState.cart.length === 0) {
                executeHardwarePrint();
                return;
            }
            const m = document.getElementById('modal-preview');
            if (m) m.style.display = 'none';
            executeHardwarePrint();
        });
    }

    // Printer Setup Modal
    const btnPrinterHelp = document.getElementById('btn-open-printer-help');
    const closePrinterHelp = document.getElementById('close-printer-help');
    const btnClosePrinterHelp = document.getElementById('btn-close-printer-help');
    const btnTestPrint = document.getElementById('btn-test-print');
    if (btnPrinterHelp) btnPrinterHelp.addEventListener('click', () => { const m = document.getElementById('modal-printer-help'); if (m) m.style.display = 'flex'; });
    if (closePrinterHelp) closePrinterHelp.addEventListener('click', () => { const m = document.getElementById('modal-printer-help'); if (m) m.style.display = 'none'; });
    if (btnClosePrinterHelp) btnClosePrinterHelp.addEventListener('click', () => { const m = document.getElementById('modal-printer-help'); if (m) m.style.display = 'none'; });
    if (btnTestPrint) {
        btnTestPrint.addEventListener('click', () => {
            if (appState.cart.length === 0) {
                executeHardwarePrint();
                return;
            }
            const m = document.getElementById('modal-printer-help');
            if (m) m.style.display = 'none';
            executeHardwarePrint();
        });
    }
}

function renderPreviewModalContent(overrideFormat = null) {
    const wrapper = document.getElementById('preview-render-wrapper');
    if (!wrapper) return;
    wrapper.innerHTML = '';
    
    const formatEl = document.getElementById('print-format-select');
    const selectedFormat = overrideFormat || (formatEl ? formatEl.value : 'a4');
    const isThermal = selectedFormat.startsWith('thermal');

    // Update Pill Buttons
    const pillA4 = document.getElementById('prev-pill-a4');
    const pillThermal = document.getElementById('prev-pill-thermal');
    if (pillA4 && pillThermal) {
        if (isThermal) {
            pillA4.style.backgroundColor = 'transparent';
            pillA4.style.color = '#94a3b8';
            pillThermal.style.backgroundColor = '#2563eb';
            pillThermal.style.color = '#ffffff';
        } else {
            pillA4.style.backgroundColor = '#2563eb';
            pillA4.style.color = '#ffffff';
            pillThermal.style.backgroundColor = 'transparent';
            pillThermal.style.color = '#94a3b8';
        }
    }

    const targetId = isThermal ? 'print-area-thermal' : 'print-area-a4';
    const sourceEl = document.getElementById(targetId);
    if (!sourceEl) return;

    const clone = sourceEl.cloneNode(true);
    clone.style.display = isThermal ? 'block' : 'flex';
    wrapper.appendChild(clone);
}

function exportHistoryToCSV() {
    if (appState.invoicesHistory.length === 0) {
        showToast('No invoices to export', 'error');
        return;
    }
    const curr = appState.settings.currencySymbol || '₹';
    let csv = 'Invoice #,Date,Customer Name,Amount,Status\n';
    appState.invoicesHistory.forEach(inv => {
        csv += `"${inv.invNum}","${inv.date}","${inv.custName}","${curr}${(inv.amount || inv.grandTotal || 0).toFixed(2)}","${inv.status || inv.paymentStatus}"\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Aura_Optics_Invoices_Log_${Date.now()}.csv`;
    a.click();
    showToast('Exported enterprise billing records to CSV', 'success');
}

function showToast(msg, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    let iconName = 'info';
    if (type === 'success') iconName = 'check-circle';
    if (type === 'error') iconName = 'alert-triangle';

    toast.innerHTML = `<i data-lucide="${iconName}"></i> <span>${msg}</span>`;
    container.appendChild(toast);
    initLucide();

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(100%)';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}
