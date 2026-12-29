import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoomCode,
  fileMetadata,
  formatBytes,
  normalizeRoomCode,
  sanitizeFileName,
  validateFileMetadata
} from '../public/protocol.js';

test('normalizeRoomCode accepte uniquement six chiffres', () => {
  assert.equal(normalizeRoomCode(' 123456 '), '123456');
  assert.throws(() => normalizeRoomCode('12ab56'), /6 chiffres/);
  assert.throws(() => normalizeRoomCode('1234'), /6 chiffres/);
});

test('createRoomCode produit un code valide', () => {
  assert.match(createRoomCode(), /^\d{6}$/);
});

test('sanitizeFileName supprime les chemins et limite la longueur', () => {
  assert.equal(sanitizeFileName('../rapport:2024?.pdf'), '_rapport_2024_.pdf');
  assert.equal(sanitizeFileName(''), 'fichier');
  const longName = sanitizeFileName(`${'a'.repeat(300)}.pdf`);
  assert.equal(longName.length, 180);
  assert.ok(longName.endsWith('.pdf'));
});

test('fileMetadata et validateFileMetadata préservent les informations', () => {
  const metadata = fileMetadata({ name: 'photo.jpg', size: 128, type: 'image/jpeg' }, 'transfert-1');
  assert.equal(metadata.kind, 'file-meta');
  assert.equal(metadata.size, 128);
  assert.deepEqual(validateFileMetadata(metadata), metadata);
  assert.throws(() => validateFileMetadata({ ...metadata, size: -1 }), /taille/i);
});

test('formatBytes utilise des unités lisibles', () => {
  assert.equal(formatBytes(512), '512 o');
  assert.equal(formatBytes(1024), '1,0 Ko');
  assert.equal(formatBytes(1024 * 1024), '1,0 Mo');
});
