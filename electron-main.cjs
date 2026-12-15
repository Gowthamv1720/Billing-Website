const { app, BrowserWindow, dialog, ipcMain, safeStorage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const QRCode = require('qrcode');

const appRoot = path.resolve(__dirname);
const appServerPort = 41739;
const syncServerPort = 41740;
let localServer;
let syncServer;
let syncDatabase;
let syncToken;
let syncHostEnabled = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
    app.quit();
}

function startLocalServer() {
    localServer = http.createServer(async (request, response) => {
        let pathname;

        try {
            pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
        } catch {
            response.writeHead(400).end('Bad request');
            return;
        }

        const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
        const filePath = path.resolve(appRoot, relativePath);
        const appRootPrefix = `${appRoot}${path.sep}`;

        if (!filePath.toLowerCase().startsWith(appRootPrefix.toLowerCase())) {
            response.writeHead(403).end('Forbidden');
            return;
        }

        try {
            const content = await fs.readFile(filePath);
            const extension = path.extname(filePath).toLowerCase();
            const contentType = {
                '.css': 'text/css; charset=utf-8',
                '.html': 'text/html; charset=utf-8',
                '.jpg': 'image/jpeg',
                '.js': 'text/javascript; charset=utf-8',
                '.png': 'image/png',
                '.svg': 'image/svg+xml',
                '.webp': 'image/webp'
            }[extension] || 'application/octet-stream';

            response.writeHead(200, {
                'Cache-Control': 'no-store',
                'Content-Type': contentType
            }).end(content);
        } catch (error) {
            if (error.code === 'ENOENT' || error.code === 'EISDIR') {
                response.writeHead(404).end('Not found');
                return;
            }

            console.error('Failed to serve app file:', error);
            response.writeHead(500).end('Internal server error');
        }
    });

    return new Promise((resolve, reject) => {
        localServer.once('error', reject);
        localServer.listen(appServerPort, '127.0.0.1', () => {
            resolve(appServerPort);
        });
    });
}

function createWindow(port) {
    const mainWindow = new BrowserWindow({
        width: 1440,
        height: 950,
        minWidth: 1000,
        minHeight: 700,
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            preload: path.join(appRoot, 'preload.cjs')
        }
    });

    mainWindow.loadURL(`http://127.0.0.1:${port}/`).catch(error => {
        console.error('Failed to load the billing app:', error);
        app.quit();
    });
}

async function initializeSyncDatabase() {
    const databasePath = path.join(app.getPath('userData'), 'aura-shared.sqlite');
    syncDatabase = new DatabaseSync(databasePath);
    syncDatabase.exec(`
        CREATE TABLE IF NOT EXISTS shared_state (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            revision INTEGER NOT NULL,
            data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        INSERT OR IGNORE INTO shared_state (id, revision, data)
            VALUES (1, 0, '{"products":[],"invoicesHistory":[],"invCounter":1013,"settings":{}}');
    `);

    let tokenRow = syncDatabase.prepare('SELECT value FROM app_meta WHERE key = ?').get('access_token');
    if (!await safeStorage.isAsyncEncryptionAvailable()) {
        throw new Error('Windows secure storage is unavailable; the sync access token cannot be protected.');
    }
    if (!tokenRow) {
        syncToken = crypto.randomBytes(32).toString('hex');
        const encryptedToken = (await safeStorage.encryptStringAsync(syncToken)).toString('base64');
        syncDatabase.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)').run('access_token', encryptedToken);
    } else {
        try {
            const decryptedToken = await safeStorage.decryptStringAsync(Buffer.from(tokenRow.value, 'base64'));
            syncToken = decryptedToken.result;
            if (decryptedToken.shouldReEncrypt) {
                const encryptedToken = (await safeStorage.encryptStringAsync(syncToken)).toString('base64');
                syncDatabase.prepare('UPDATE app_meta SET value = ? WHERE key = ?')
                    .run(encryptedToken, 'access_token');
            }
        } catch (error) {
            throw new Error(`The saved sync access token could not be decrypted: ${error.message}`);
        }
    }
}

function sendJson(response, status, body, corsHeaders = {}) {
    response.writeHead(status, {
        'Cache-Control': 'no-store',
        'Content-Type': 'application/json; charset=utf-8',
        ...corsHeaders
    });
    response.end(JSON.stringify(body));
}

function readJsonBody(request) {
    return new Promise((resolve, reject) => {
        let body = '';
        let size = 0;
        const maxSize = 8 * 1024 * 1024;
        let tooLarge = false;

        request.on('data', chunk => {
            size += chunk.length;
            if (size > maxSize) {
                tooLarge = true;
                body = '';
                return;
            }
            if (!tooLarge) body += chunk;
        });
        request.on('end', () => {
            if (tooLarge) {
                const error = new Error('Request body exceeds 8 MB.');
                error.statusCode = 413;
                reject(error);
                return;
            }
            try {
                resolve(JSON.parse(body));
            } catch {
                const error = new Error('Request body must be valid JSON.');
                error.statusCode = 400;
                reject(error);
            }
        });
        request.on('error', reject);
    });
}

function isValidState(data) {
    return data && typeof data === 'object' && !Array.isArray(data) &&
        Array.isArray(data.products) &&
        Array.isArray(data.invoicesHistory) &&
        Number.isFinite(data.invCounter) &&
        data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings);
}

function createSyncRequestHandler() {
    return async (request, response) => {
        const origin = request.headers.origin;
        if (origin && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) {
            sendJson(response, 403, { error: 'Origin not allowed.' });
            return;
        }

        const corsHeaders = origin ? {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Vary': 'Origin'
        } : {};

        if (request.method === 'OPTIONS') {
            response.writeHead(204, corsHeaders).end();
            return;
        }

        const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
        if (pathname === '/api/health' && request.method === 'GET') {
            sendJson(response, 200, { ok: true }, corsHeaders);
            return;
        }
        if (pathname !== '/api/state') {
            sendJson(response, 404, { error: 'Not found.' }, corsHeaders);
            return;
        }

        const authorization = request.headers.authorization || '';
        const suppliedToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        const expected = Buffer.from(syncToken);
        const supplied = Buffer.from(suppliedToken);
        if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
            sendJson(response, 401, { error: 'Invalid access token.' }, corsHeaders);
            return;
        }

        try {
            if (request.method === 'GET') {
                const current = syncDatabase.prepare('SELECT revision, data FROM shared_state WHERE id = 1').get();
                const currentState = JSON.parse(current.data);
                sendJson(response, 200, { revision: current.revision, data: currentState }, corsHeaders);
                return;
            }
            if (request.method !== 'PUT') {
                sendJson(response, 405, { error: 'Method not allowed.' }, corsHeaders);
                return;
            }

            const body = await readJsonBody(request);
            if (!body || typeof body !== 'object' ||
                !Number.isSafeInteger(body.revision) || !isValidState(body.data)) {
                sendJson(response, 400, { error: 'Invalid shared state payload.' }, corsHeaders);
                return;
            }
            const current = syncDatabase.prepare('SELECT revision, data FROM shared_state WHERE id = 1').get();
            const currentState = JSON.parse(current.data);
            if (body.revision !== current.revision) {
                sendJson(response, 409, {
                    error: 'Shared data changed on another computer.',
                    revision: current.revision,
                    data: currentState
                }, corsHeaders);
                return;
            }

            const nextRevision = current.revision + 1;
            syncDatabase.prepare('UPDATE shared_state SET revision = ?, data = ? WHERE id = 1')
                .run(nextRevision, JSON.stringify(body.data));
            sendJson(response, 200, { revision: nextRevision }, corsHeaders);
        } catch (error) {
            console.error('Shared database request failed:', error);
            sendJson(response, error.statusCode || 500, {
                error: error.statusCode ? error.message : 'Shared database request failed.'
            }, corsHeaders);
        }
    };
}

function setSyncHostMode(enabled) {
    if (syncHostEnabled === enabled && syncServer && syncServer.listening) {
        return Promise.resolve({ port: syncServerPort, token: syncToken });
    }

    const startServer = () => new Promise((resolve, reject) => {
        syncServer = http.createServer(createSyncRequestHandler());
        syncServer.once('error', error => {
            syncServer = null;
            reject(error);
        });
        syncServer.listen(syncServerPort, enabled ? '0.0.0.0' : '127.0.0.1', () => {
            syncHostEnabled = enabled;
            resolve({ port: syncServerPort, token: syncToken });
        });
    });

    if (!syncServer || !syncServer.listening) {
        syncServer = null;
        return startServer();
    }

    return new Promise((resolve, reject) => {
        syncServer.close(error => {
            if (error) {
                reject(error);
                return;
            }
            syncServer = null;
            startServer().then(resolve, reject);
        });
    });
}

if (hasSingleInstanceLock) {
    ipcMain.handle('sync:set-host-mode', async (_event, enabled) => {
        if (typeof enabled !== 'boolean') throw new TypeError('Host mode must be a boolean.');
        return setSyncHostMode(enabled);
    });

    ipcMain.handle('sync:get-host-info', () => ({
        port: syncServerPort,
        token: syncToken
    }));
    ipcMain.handle('sync:store-client-token', async (_event, token) => {
        if (typeof token !== 'string') throw new TypeError('Access token must be text.');
        const tokenPath = path.join(app.getPath('userData'), 'sync-client-token.bin');
        if (!token) {
            try {
                await fs.unlink(tokenPath);
            } catch (error) {
                if (error.code !== 'ENOENT') throw error;
            }
            return;
        }
        if (!await safeStorage.isAsyncEncryptionAvailable()) {
            throw new Error('Windows secure storage is unavailable; the sync access token cannot be protected.');
        }
        await fs.writeFile(tokenPath, await safeStorage.encryptStringAsync(token));
    });
    ipcMain.handle('sync:get-client-token', async () => {
        const tokenPath = path.join(app.getPath('userData'), 'sync-client-token.bin');
        try {
            const encryptedToken = await fs.readFile(tokenPath);
            const decryptedToken = await safeStorage.decryptStringAsync(encryptedToken);
            if (decryptedToken.shouldReEncrypt) {
                await fs.writeFile(tokenPath, await safeStorage.encryptStringAsync(decryptedToken.result));
            }
            return decryptedToken.result;
        } catch (error) {
            if (error.code === 'ENOENT') return '';
            throw new Error(`The saved client access token could not be read: ${error.message}`);
        }
    });
    ipcMain.handle('qr:generate', async (_event, text) => {
        if (typeof text !== 'string' || text.length > 2048) {
            throw new TypeError('QR code content must be text no longer than 2048 characters.');
        }
        return QRCode.toDataURL(text, { width: 65, margin: 1 });
    });
}

app.whenReady().then(async () => {
    if (!hasSingleInstanceLock) return;
    await initializeSyncDatabase();
    await setSyncHostMode(false);
    const port = await startLocalServer();
    createWindow(port);

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createWindow(port);
        }
    });
}).catch(error => {
    console.error('Failed to start the billing app:', error);
    dialog.showErrorBox(
        'Aura Billing could not start',
        `The application could not start its local services. Close another Aura Billing instance or check that ports ${appServerPort} and ${syncServerPort} are available, then try again.\n\n${error.message}`
    );
    app.quit();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('before-quit', () => {
    if (localServer) {
        localServer.close();
    }
    if (syncServer) {
        syncServer.close();
    }
    if (syncDatabase) {
        syncDatabase.close();
    }
});
