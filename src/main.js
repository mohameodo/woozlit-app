const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const https = require('https');
const http = require('http');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#0f172a',
    show: false,
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About Woozlit',
          click: () => {
            shell.openExternal('https://github.com/mohameodo/woozlit-app');
          },
        },
        {
          label: 'Ollama Setup Guide',
          click: () => {
            shell.openExternal('https://ollama.ai');
          },
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(() => {
  createWindow();
  buildMenu();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ─── IPC: Send chat message to Ollama ────────────────────────────────────────

ipcMain.handle('ollama-chat', async (_event, { model, messages }) => {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      model: model || 'llama3',
      messages,
      stream: false,
    });

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 11434,
        path: '/api/chat',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            resolve({ ok: true, message: parsed.message?.content || '' });
          } catch {
            resolve({ ok: false, error: 'Failed to parse Ollama response.' });
          }
        });
      }
    );

    req.on('error', (err) => {
      resolve({
        ok: false,
        error:
          'Cannot reach Ollama. Make sure Ollama is running on localhost:11434.\n' +
          err.message,
      });
    });

    req.setTimeout(60000, () => {
      req.destroy();
      resolve({ ok: false, error: 'Request timed out (60 s).' });
    });

    req.write(body);
    req.end();
  });
});

// ─── IPC: List available Ollama models ────────────────────────────────────────

ipcMain.handle('ollama-list-models', async () => {
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 11434,
        path: '/api/tags',
        method: 'GET',
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            const models = (parsed.models || []).map((m) => m.name);
            resolve({ ok: true, models });
          } catch {
            resolve({ ok: false, models: [] });
          }
        });
      }
    );
    req.on('error', () => resolve({ ok: false, models: [] }));
    req.end();
  });
});

// ─── IPC: Stream chat token-by-token ─────────────────────────────────────────

ipcMain.on('ollama-stream', (event, { model, messages, requestId }) => {
  const body = JSON.stringify({
    model: model || 'llama3',
    messages,
    stream: true,
  });

  const req = http.request(
    {
      hostname: '127.0.0.1',
      port: 11434,
      path: '/api/chat',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    },
    (res) => {
      res.on('data', (chunk) => {
        const lines = chunk.toString().split('\n').filter(Boolean);
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line);
            const token = parsed.message?.content || '';
            event.sender.send('ollama-stream-token', { requestId, token, done: !!parsed.done });
          } catch {
            // skip malformed line
          }
        }
      });
      res.on('end', () => {
        event.sender.send('ollama-stream-token', { requestId, token: '', done: true });
      });
    }
  );

  req.on('error', (err) => {
    event.sender.send('ollama-stream-token', {
      requestId,
      token: '',
      done: true,
      error: 'Cannot reach Ollama: ' + err.message,
    });
  });

  req.setTimeout(120000, () => {
    req.destroy();
    event.sender.send('ollama-stream-token', {
      requestId,
      token: '',
      done: true,
      error: 'Request timed out.',
    });
  });

  req.write(body);
  req.end();
});
