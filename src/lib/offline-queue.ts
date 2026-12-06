'use client';
/**
 * Captures made without a connection, kept in IndexedDB on this device until they can be sent to the inbox.
 * public/offline.html writes to the same database (name, version and store must stay in sync with it).
 */
import type { OfflineCapture } from './domain/experience';

const DB = 'lifeos-offline';
const STORE = 'captures';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = run(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const offlineQueue = {
  supported: () => typeof indexedDB !== 'undefined',
  list: () => tx<OfflineCapture[]>('readonly', (s) => s.getAll() as IDBRequest<OfflineCapture[]>),
  add: (c: Omit<OfflineCapture, 'id' | 'created_at'>) => tx('readwrite', (s) => s.put({ ...c, id: crypto.randomUUID(), created_at: new Date().toISOString(), attempts: 0 })),
  put: (c: OfflineCapture) => tx('readwrite', (s) => s.put(c)),
  remove: (id: string) => tx('readwrite', (s) => s.delete(id)),
};

/** Fires when captures were added or sent, so badges can update. */
export const QUEUE_EVENT = 'lifeos:offline-queue';
export function announceQueue() { window.dispatchEvent(new Event(QUEUE_EVENT)); }
