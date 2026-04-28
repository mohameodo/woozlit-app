const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('woozlit', {
  // Send a non-streaming chat request to Ollama
  ollamaChat: (model, messages) =>
    ipcRenderer.invoke('ollama-chat', { model, messages }),

  // List installed Ollama models
  ollamaListModels: () => ipcRenderer.invoke('ollama-list-models'),

  // Streaming chat: emits tokens via callback, returns requestId
  ollamaStream: (model, messages, onToken) => {
    const requestId = Date.now().toString(36) + Math.random().toString(36).slice(2);

    const handler = (_event, data) => {
      if (data.requestId !== requestId) return;
      onToken(data);
      if (data.done) {
        ipcRenderer.removeListener('ollama-stream-token', handler);
      }
    };

    ipcRenderer.on('ollama-stream-token', handler);
    ipcRenderer.send('ollama-stream', { model, messages, requestId });

    return requestId;
  },
});
