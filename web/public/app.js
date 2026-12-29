import {
  CHUNK_SIZE,
  createId,
  createRoomCode,
  fileMetadata,
  formatBytes,
  normalizeRoomCode,
  validateFileMetadata
} from './protocol.js';

const byId = (id) => document.getElementById(id);
const ui = {
  roomCode: byId('roomCode'),
  createSession: byId('createSession'),
  joinSession: byId('joinSession'),
  leaveSession: byId('leaveSession'),
  sessionCode: byId('sessionCode'),
  connectionBadge: byId('connectionBadge'),
  directoryButton: byId('directoryButton'),
  directoryName: byId('directoryName'),
  fileInput: byId('fileInput'),
  chooseFiles: byId('chooseFiles'),
  sendFiles: byId('sendFiles'),
  progress: byId('progress'),
  progressText: byId('progressText'),
  statusMessage: byId('statusMessage'),
  log: byId('log')
};

const state = {
  role: null,
  room: null,
  clientId: null,
  peerClientId: null,
  peer: null,
  dataChannel: null,
  polling: false,
  stopped: true,
  offerStarted: false,
  pendingIce: [],
  incoming: null,
  directoryHandle: null,
  sending: false,
  sentBase: 0,
  totalSize: 0
};

const controlWaiters = new Map();
const maximumBufferedAmount = 1024 * 1024;

function setStatus(message, tone = '') {
  ui.statusMessage.textContent = message;
  ui.statusMessage.dataset.tone = tone;
}

function setBadge(label, tone = '') {
  ui.connectionBadge.textContent = label;
  ui.connectionBadge.className = `badge ${tone}`.trim();
}

function log(message) {
  const entry = document.createElement('p');
  entry.textContent = message;
  ui.log.append(entry);
  while (ui.log.children.length > 8) ui.log.firstElementChild.remove();
  ui.log.scrollTop = ui.log.scrollHeight;
}

function showError(error) {
  const message = error?.message || String(error);
  setStatus(message, 'error');
  log(message);
}

async function api(path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers };
  const response = await fetch(path, { ...options, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Erreur HTTP ${response.status}`);
  return body;
}

function updateSendButton() {
  const hasFiles = Boolean(ui.fileInput.files?.length);
  ui.sendFiles.disabled = state.sending || !hasFiles || state.dataChannel?.readyState !== 'open';
  ui.leaveSession.disabled = !state.room;
}

function setJoining(busy) {
  ui.createSession.disabled = busy;
  ui.joinSession.disabled = busy;
}

function closeSession() {
  state.polling = false;
  state.stopped = true;
  for (const waiter of [...controlWaiters.values()]) waiter.reject(new Error('Session fermée.'));
  controlWaiters.clear();
  const channel = state.dataChannel;
  const peer = state.peer;
  Object.assign(state, {
    role: null,
    room: null,
    clientId: null,
    peerClientId: null,
    peer: null,
    dataChannel: null,
    offerStarted: false,
    pendingIce: [],
    incoming: null,
    sending: false,
    sentBase: 0,
    totalSize: 0
  });
  try { channel?.close(); } catch {}
  try { peer?.close(); } catch {}
  ui.sessionCode.textContent = '';
  setBadge('Hors ligne');
  updateSendButton();
}

async function joinRoom(role, code) {
  if (state.polling) {
    showError(new Error('Quitte la session actuelle avant d’en rejoindre une autre.'));
    return;
  }
  let room;
  try {
    room = normalizeRoomCode(code);
  } catch (error) {
    showError(error);
    return;
  }
  setJoining(true);
  try {
    const clientId = createId();
    const result = await api('/api/join', {
      method: 'POST',
      body: JSON.stringify({ room, clientId })
    });
    closeSession();
    Object.assign(state, {
      role,
      room,
      clientId,
      peerClientId: result.peers[0] || null,
      polling: true,
      stopped: false
    });
    ui.roomCode.value = room;
    ui.sessionCode.textContent = `Code de session : ${room}`;
    setBadge(role === 'host' ? 'En attente' : 'Serveur connecté', 'waiting');
    setStatus(role === 'host' ? 'Session créée. En attente d’un autre appareil…' : 'Session rejointe. Connexion WebRTC…');
    log(`${role === 'host' ? 'Session créée' : 'Session rejointe'} : ${room}`);
    updateSendButton();
    void pollLoop();
    if (role === 'guest' && state.peerClientId) await maybeStartOffer();
  } catch (error) {
    closeSession();
    showError(error);
  } finally {
    setJoining(false);
  }
}

async function pollLoop() {
  while (state.polling && !state.stopped) {
    try {
      const result = await api(`/api/poll?room=${encodeURIComponent(state.room)}&clientId=${encodeURIComponent(state.clientId)}`);
      for (const message of result.messages) {
        try {
          await handleInboxMessage(message);
        } catch (error) {
          showError(error);
        }
      }
    } catch (error) {
      if (!state.polling || state.stopped) break;
      setStatus(`Serveur de session : ${error.message}`, 'error');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function handleInboxMessage(message) {
  if (message.kind === 'presence') {
    state.peerClientId = message.clientId;
    setStatus('Un autre appareil a rejoint la session.');
    log(`Appareil détecté : ${message.clientId}`);
    if (state.role === 'guest') await maybeStartOffer();
    return;
  }
  if (message.kind === 'signal') {
    state.peerClientId = message.from;
    await handleSignal(message.payload);
  }
}

function createPeer() {
  if (state.peer) return state.peer;
  const peer = new RTCPeerConnection();
  state.peer = peer;
  peer.onicecandidate = (event) => {
    if (event.candidate && state.room) {
      sendSignal({ type: 'ice', candidate: event.candidate.toJSON() }).catch(showError);
    }
  };
  peer.onconnectionstatechange = () => {
    if (state.peer !== peer) return;
    if (peer.connectionState === 'connected') {
      setBadge('Connecté', 'online');
    } else if (peer.connectionState === 'failed') {
      rejectAllControlWaiters(new Error('La connexion WebRTC a échoué.'));
      setBadge('Connexion impossible', 'error');
      setStatus('La connexion WebRTC a échoué. Vérifiez que les appareils sont sur le même réseau.', 'error');
    } else if (peer.connectionState === 'disconnected') {
      rejectAllControlWaiters(new Error('La connexion WebRTC est perdue.'));
      setBadge('Connexion perdue', 'error');
    }
  };
  peer.ondatachannel = (event) => setupDataChannel(event.channel);
  return peer;
}

async function maybeStartOffer() {
  if (state.role !== 'guest' || !state.peerClientId || state.offerStarted || state.dataChannel) return;
  state.offerStarted = true;
  try {
    const peer = createPeer();
    setupDataChannel(peer.createDataChannel('files', { ordered: true }));
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    await sendSignal({ type: 'offer', sdp: peer.localDescription });
    setStatus('Connexion WebRTC en cours…');
  } catch (error) {
    state.offerStarted = false;
    showError(error);
  }
}

async function flushIceCandidates(peer) {
  while (state.pendingIce.length) {
    await peer.addIceCandidate(state.pendingIce.shift());
  }
}

async function handleSignal(signal) {
  if (!signal || typeof signal.type !== 'string') throw new Error('Signal WebRTC invalide.');
  if (signal.type === 'offer') {
    const peer = createPeer();
    await peer.setRemoteDescription(signal.sdp);
    await flushIceCandidates(peer);
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    await sendSignal({ type: 'answer', sdp: peer.localDescription });
    setStatus('Réponse WebRTC envoyée. Connexion en cours…');
    return;
  }
  if (signal.type === 'answer') {
    if (!state.peer) throw new Error('Réponse WebRTC inattendue.');
    await state.peer.setRemoteDescription(signal.sdp);
    await flushIceCandidates(state.peer);
    return;
  }
  if (signal.type === 'ice') {
    if (state.peer?.remoteDescription) {
      await state.peer.addIceCandidate(signal.candidate);
    } else {
      state.pendingIce.push(signal.candidate);
    }
  }
}

async function sendSignal(payload) {
  if (!state.room || !state.clientId) return;
  if (!state.peerClientId) throw new Error('Aucun autre appareil n’est encore connecté à la session.');
  await api('/api/signal', {
    method: 'POST',
    body: JSON.stringify({
      room: state.room,
      from: state.clientId,
      to: state.peerClientId,
      payload
    })
  });
}

function setupDataChannel(channel) {
  state.dataChannel = channel;
  channel.binaryType = 'arraybuffer';
  channel.onopen = () => {
    if (state.dataChannel !== channel) return;
    setBadge('Connecté', 'online');
    setStatus('Connexion directe établie. Vous pouvez envoyer ou recevoir des fichiers.', 'success');
    log('Canal de transfert WebRTC ouvert.');
    updateSendButton();
  };
  channel.onclose = () => {
    if (state.dataChannel !== channel) return;
    state.dataChannel = null;
    rejectAllControlWaiters(new Error('Le canal de transfert s’est fermé.'));
    setBadge('Déconnecté', 'error');
    setStatus('Le canal de transfert est fermé. Rejoignez de nouveau la session pour reconnecter.', 'error');
    updateSendButton();
  };
  channel.onerror = () => showError(new Error('Erreur sur le canal de transfert WebRTC.'));
  channel.onmessage = (event) => {
    handleDataMessage(event).catch(showError);
  };
  updateSendButton();
}

async function handleDataMessage(event) {
  if (typeof event.data === 'string') {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      throw new Error('Message de contrôle illisible.');
    }
    await handleControlMessage(message);
    return;
  }
  const buffer = event.data instanceof ArrayBuffer ? event.data : await event.data.arrayBuffer();
  handleBinaryChunk(buffer);
}

function controlKey(kind, transferId) {
  return `${kind}:${transferId}`;
}

function waitForControl(kind, transferId, timeoutMs) {
  const key = controlKey(kind, transferId);
  return new Promise((resolve, reject) => {
    const timer = timeoutMs > 0 ? setTimeout(() => {
      controlWaiters.delete(key);
      reject(new Error(`Délai dépassé pour ${kind}.`));
    }, timeoutMs) : null;
    controlWaiters.set(key, {
      resolve: (message) => {
        if (timer) clearTimeout(timer);
        controlWaiters.delete(key);
        resolve(message);
      },
      reject: (error) => {
        if (timer) clearTimeout(timer);
        controlWaiters.delete(key);
        reject(error);
      }
    });
  });
}

function resolveControl(kind, transferId, message) {
  controlWaiters.get(controlKey(kind, transferId))?.resolve(message);
}

function cancelControlWaiter(kind, transferId) {
  controlWaiters.get(controlKey(kind, transferId))?.reject(new Error('Transfert annulé.'));
}

function rejectControlForTransfer(transferId, error) {
  for (const [key, waiter] of [...controlWaiters]) {
    if (key.endsWith(`:${transferId}`)) waiter.reject(error);
  }
}

function rejectAllControlWaiters(error) {
  for (const waiter of [...controlWaiters.values()]) waiter.reject(error);
  controlWaiters.clear();
}

function sendControl(message) {
  if (state.dataChannel?.readyState !== 'open') throw new Error('Le canal de transfert n’est pas ouvert.');
  state.dataChannel.send(JSON.stringify(message));
}

async function handleControlMessage(message) {
  if (message.kind === 'file-meta') {
    await startIncoming(message);
    return;
  }
  if (message.kind === 'ready') {
    resolveControl('ready', message.transferId, message);
    return;
  }
  if (message.kind === 'file-done') {
    resolveControl('file-done', message.transferId, message);
    return;
  }
  if (message.kind === 'error') {
    const error = new Error(message.message || 'Erreur signalée par l’autre appareil.');
    rejectControlForTransfer(message.transferId, error);
    if (state.incoming?.metadata.transferId === message.transferId) {
      const incoming = state.incoming;
      incoming.failed = true;
      void Promise.resolve(incoming.store.abort?.()).catch(() => {});
      state.incoming = null;
    }
    setStatus(`Erreur de transfert : ${error.message}`, 'error');
  }
}

async function startIncoming(message) {
  if (state.incoming) {
    const error = 'Un autre fichier est déjà en cours de réception.';
    sendControl({ kind: 'error', transferId: message.transferId, message: error });
    setStatus(error, 'error');
    return;
  }
  let metadata;
  try {
    metadata = validateFileMetadata(message);
  } catch (error) {
    sendControl({ kind: 'error', transferId: message.transferId, message: error.message });
    showError(error);
    return;
  }
  try {
    const store = await prepareIncomingStore(metadata);
    const incoming = {
      metadata,
      store,
      received: 0,
      written: 0,
      writeChain: Promise.resolve(),
      completed: false,
      failed: false
    };
    state.incoming = incoming;
    setStatus(`Réception de ${metadata.name}…`);
    log(`Réception de ${metadata.name} (${formatBytes(metadata.size)}).`);
    sendControl({ kind: 'ready', transferId: metadata.transferId });
    if (metadata.size === 0) {
      incoming.completed = true;
      incoming.writeChain = incoming.writeChain
        .then(() => finishIncoming(incoming))
        .catch((error) => failIncoming(incoming, error));
    }
  } catch (error) {
    try {
      sendControl({ kind: 'error', transferId: message.transferId, message: error.message });
    } catch {}
    showError(error);
  }
}

function handleBinaryChunk(buffer) {
  const incoming = state.incoming;
  if (!incoming || incoming.failed) return;
  if (incoming.received + buffer.byteLength > incoming.metadata.size) {
    void failIncoming(incoming, new Error('Le fichier reçu est plus volumineux que prévu.'));
    return;
  }
  incoming.received += buffer.byteLength;
  incoming.writeChain = incoming.writeChain
    .then(async () => {
      if (incoming.failed) return;
      await incoming.store.write(buffer);
      incoming.written += buffer.byteLength;
      updateReceiveProgress(incoming);
      if (incoming.written === incoming.metadata.size && !incoming.completed) {
        incoming.completed = true;
        await finishIncoming(incoming);
      }
    })
    .catch((error) => failIncoming(incoming, error));
}

async function finishIncoming(incoming) {
  if (incoming.failed) return;
  await incoming.store.close();
  sendControl({ kind: 'file-done', transferId: incoming.metadata.transferId });
  setStatus(`Réception terminée : ${incoming.metadata.name}.`, 'success');
  log(`Fichier reçu : ${incoming.metadata.name}.`);
  if (state.incoming === incoming) state.incoming = null;
  ui.progress.value = 1000;
}

async function failIncoming(incoming, error) {
  if (incoming.failed) return;
  incoming.failed = true;
  try { await incoming.store.abort?.(); } catch {}
  if (state.incoming === incoming) state.incoming = null;
  try {
    sendControl({ kind: 'error', transferId: incoming.metadata.transferId, message: error.message });
  } catch {}
  setStatus(`Réception impossible : ${error.message}`, 'error');
  log(error.message);
}

function updateReceiveProgress(incoming) {
  const { written, metadata } = incoming;
  ui.progress.value = metadata.size ? Math.round((written / metadata.size) * 1000) : 1000;
  ui.progressText.textContent = `${metadata.name} : ${formatBytes(written)} / ${formatBytes(metadata.size)}`;
}

class StreamStore {
  constructor(writable, onClose = null) {
    this.writable = writable;
    this.onClose = onClose;
  }

  async write(chunk) {
    await this.writable.write(chunk);
  }

  async close() {
    await this.writable.close();
    if (this.onClose) await this.onClose();
  }

  async abort() {
    await this.writable.abort();
  }
}

class MemoryStore {
  constructor(metadata) {
    this.metadata = metadata;
    this.chunks = [];
  }

  async write(chunk) {
    this.chunks.push(new Uint8Array(chunk));
  }

  async close() {
    downloadBlob(new Blob(this.chunks, { type: this.metadata.mime }), this.metadata.name);
  }

  async abort() {
    this.chunks = [];
  }
}

async function prepareIncomingStore(metadata) {
  if (state.directoryHandle) {
    const handle = await state.directoryHandle.getFileHandle(metadata.name, { create: true });
    const writable = await handle.createWritable();
    return new StreamStore(writable);
  }
  if (navigator.storage?.getDirectory) {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle('nana-drop-incoming', { create: true });
    const handle = await directory.getFileHandle(metadata.name, { create: true });
    const writable = await handle.createWritable();
    return new StreamStore(writable, async () => {
      const file = await handle.getFile();
      downloadBlob(file, metadata.name);
    });
  }
  return new MemoryStore(metadata);
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function waitForBuffer() {
  while (state.dataChannel && state.dataChannel.bufferedAmount > maximumBufferedAmount) {
    if (state.dataChannel.readyState !== 'open') throw new Error('Le canal de transfert s’est fermé.');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (state.dataChannel?.readyState !== 'open') throw new Error('Le canal de transfert n’est pas ouvert.');
}

function updateSendProgress(transferred, total, name, index, count) {
  ui.progress.value = total ? Math.round((transferred / total) * 1000) : 1000;
  ui.progressText.textContent = `${name} (${index + 1}/${count}) : ${formatBytes(transferred)} / ${formatBytes(total)}`;
}

async function sendFile(file, index, count) {
  const transferId = createId();
  const ready = waitForControl('ready', transferId, 30000);
  const done = waitForControl('file-done', transferId, 0);
  let transferError = null;
  ready.catch(() => {});
  done.catch((error) => { transferError = error; });
  try {
    sendControl(fileMetadata(file, transferId));
    await ready;
    let offset = 0;
    while (offset < file.size) {
      if (transferError) throw transferError;
      const end = Math.min(offset + CHUNK_SIZE, file.size);
      const chunk = await file.slice(offset, end).arrayBuffer();
      await waitForBuffer();
      state.dataChannel.send(chunk);
      offset = end;
      updateSendProgress(state.sentBase + offset, state.totalSize, file.name, index, count);
    }
    if (transferError) throw transferError;
    await done;
  } finally {
    cancelControlWaiter('ready', transferId);
    cancelControlWaiter('file-done', transferId);
  }
}

async function sendSelectedFiles() {
  if (state.sending) return;
  const files = [...(ui.fileInput.files || [])];
  if (!files.length) {
    showError(new Error('Choisissez d’abord des fichiers.'));
    return;
  }
  if (state.dataChannel?.readyState !== 'open') {
    showError(new Error('Connectez les deux appareils avant d’envoyer des fichiers.'));
    return;
  }
  state.sending = true;
  state.sentBase = 0;
  state.totalSize = files.reduce((total, file) => total + file.size, 0);
  updateSendButton();
  try {
    for (let index = 0; index < files.length; index += 1) {
      await sendFile(files[index], index, files.length);
      state.sentBase += files[index].size;
    }
    setStatus('Envoi terminé et confirmé par l’autre appareil.', 'success');
    log(`${files.length} fichier(s) envoyé(s).`);
    ui.fileInput.value = '';
    ui.progress.value = 1000;
  } catch (error) {
    showError(new Error(`Envoi impossible : ${error.message}`));
  } finally {
    state.sending = false;
    updateSendButton();
  }
}

async function pickDirectory() {
  if (!window.showDirectoryPicker) {
    setStatus('Ce navigateur ne permet pas de choisir un dossier. Les fichiers seront téléchargés automatiquement.', 'error');
    return;
  }
  try {
    state.directoryHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
    ui.directoryName.textContent = `Dossier de réception : ${state.directoryHandle.name}`;
    setStatus('Dossier de réception sélectionné.');
  } catch (error) {
    if (error.name !== 'AbortError') showError(error);
  }
}

ui.createSession.addEventListener('click', () => {
  try {
    const code = ui.roomCode.value.trim() ? normalizeRoomCode(ui.roomCode.value) : createRoomCode();
    ui.roomCode.value = code;
    void joinRoom('host', code);
  } catch (error) {
    showError(error);
  }
});
ui.joinSession.addEventListener('click', () => void joinRoom('guest', ui.roomCode.value));
ui.leaveSession.addEventListener('click', () => {
  closeSession();
  setStatus('Session fermée.');
});
ui.directoryButton.addEventListener('click', () => void pickDirectory());
ui.chooseFiles.addEventListener('click', () => ui.fileInput.click());
ui.fileInput.addEventListener('change', () => {
  const files = [...(ui.fileInput.files || [])];
  const total = files.reduce((sum, file) => sum + file.size, 0);
  ui.progressText.textContent = files.length ? `${files.length} fichier(s) sélectionné(s) : ${formatBytes(total)}` : 'Aucun transfert en cours.';
  updateSendButton();
});
ui.sendFiles.addEventListener('click', () => void sendSelectedFiles());
window.addEventListener('beforeunload', () => {
  state.polling = false;
  state.stopped = true;
  state.dataChannel?.close();
  state.peer?.close();
});

updateSendButton();
