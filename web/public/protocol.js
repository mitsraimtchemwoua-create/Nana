export const PROTOCOL_VERSION = 1;
export const CHUNK_SIZE = 16 * 1024;

export function normalizeRoomCode(value) {
  const code = String(value ?? '').trim();
  if (!/^\d{6}$/.test(code)) {
    throw new Error('Le code de session doit contenir 6 chiffres.');
  }
  return code;
}

export function createRoomCode() {
  if (globalThis.crypto?.getRandomValues) {
    const values = new Uint32Array(1);
    globalThis.crypto.getRandomValues(values);
    return String(100000 + (values[0] % 900000)).padStart(6, '0');
  }
  return String(100000 + Math.floor(Math.random() * 900000));
}

export function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function sanitizeFileName(name) {
  const replaced = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim()
    .replace(/^\.+/, '')
    .trim();
  if (!replaced) return 'fichier';
  if (replaced.length <= 180) return replaced;
  const dot = replaced.lastIndexOf('.');
  const extension = dot > 0 && replaced.length - dot <= 40 ? replaced.slice(dot) : '';
  const keep = Math.max(1, 180 - extension.length);
  return replaced.slice(0, keep) + extension;
}

export function fileMetadata(file, transferId) {
  const size = Number(file.size);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Taille de fichier invalide.');
  return {
    kind: 'file-meta',
    version: PROTOCOL_VERSION,
    transferId,
    name: sanitizeFileName(file.name),
    size,
    mime: file.type || 'application/octet-stream'
  };
}

export function validateFileMetadata(message) {
  if (!message || message.kind !== 'file-meta' || message.version !== PROTOCOL_VERSION) {
    throw new Error('Métadonnées de fichier incompatibles.');
  }
  if (typeof message.transferId !== 'string' || !message.transferId) {
    throw new Error('Identifiant de transfert invalide.');
  }
  if (typeof message.name !== 'string' || !message.name || message.name.length > 255) {
    throw new Error('Nom de fichier invalide.');
  }
  if (!Number.isSafeInteger(message.size) || message.size < 0) {
    throw new Error('Taille de fichier invalide.');
  }
  if (typeof message.mime !== 'string') throw new Error('Type de fichier invalide.');
  return { ...message, name: sanitizeFileName(message.name) };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 o';
  if (bytes < 1024) return `${bytes} o`;
  const units = ['Ko', 'Mo', 'Go', 'To'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1).replace('.', ',')} ${units[unit]}`;
}
