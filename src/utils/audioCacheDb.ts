export type BookAudioStatusState = 'idle' | 'generating' | 'ready' | 'error';

export interface StoredAudioChunk {
  id: string;
  bookId: string;
  voiceId: string;
  chapterIndex: number;
  sentenceIndex: number;
  textHash: string;
  blob: Blob;
  createdAt: number;
}

export interface StoredBookAudioMeta {
  id: string;
  bookId: string;
  voiceId: string;
  totalChunks: number;
  savedChunks: number;
  status: BookAudioStatusState;
  error?: string;
  updatedAt: number;
  pronunciationSig: string;
}

const DB_NAME = 'yubooks_edge_tts_audio_v1';
const DB_VERSION = 1;
const CHUNKS_STORE = 'chunks';
const META_STORE = 'books_meta';

let dbPromise: Promise<IDBDatabase> | null = null;

function openAudioCacheDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB indisponível neste ambiente.'));
  }
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(CHUNKS_STORE)) {
          const chunks = db.createObjectStore(CHUNKS_STORE, { keyPath: 'id' });
          chunks.createIndex('by_book', 'bookId', { unique: false });
          chunks.createIndex('by_book_voice', ['bookId', 'voiceId'], { unique: false });
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          const meta = db.createObjectStore(META_STORE, { keyPath: 'id' });
          meta.createIndex('by_book', 'bookId', { unique: false });
          meta.createIndex('by_voice', 'voiceId', { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Falha ao abrir cache de áudio offline.'));
      };
      request.onblocked = () => {
        // Keep promise pending until unblocked
      };
    });
  }
  return dbPromise;
}

export function hashText(text: string): string {
  // Fast deterministic FNV-1a 32-bit hash encoded in base36 + length
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(36)}_${text.length}`;
}

export function buildChunkId(
  bookId: string,
  voiceId: string,
  chapterIndex: number,
  sentenceIndex: number
): string {
  return `${bookId}|${voiceId}|${chapterIndex}|${sentenceIndex}`;
}

export function buildBookMetaId(bookId: string, voiceId: string): string {
  return `${bookId}|${voiceId}`;
}

export async function getAudioChunk(
  bookId: string,
  voiceId: string,
  chapterIndex: number,
  sentenceIndex: number
): Promise<StoredAudioChunk | null> {
  try {
    const db = await openAudioCacheDb();
    const id = buildChunkId(bookId, voiceId, chapterIndex, sentenceIndex);
    return await new Promise<StoredAudioChunk | null>((resolve) => {
      const tx = db.transaction(CHUNKS_STORE, 'readonly');
      const store = tx.objectStore(CHUNKS_STORE);
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as StoredAudioChunk | undefined) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function getAudioChunkBlob(
  bookId: string,
  voiceId: string,
  chapterIndex: number,
  sentenceIndex: number,
  expectedTextHash?: string
): Promise<Blob | null> {
  const chunk = await getAudioChunk(bookId, voiceId, chapterIndex, sentenceIndex);
  if (!chunk || !(chunk.blob instanceof Blob) || chunk.blob.size < 256) {
    return null;
  }
  if (expectedTextHash && chunk.textHash !== expectedTextHash) {
    return null;
  }
  return chunk.blob;
}

export async function saveAudioChunkBlob(
  bookId: string,
  voiceId: string,
  chapterIndex: number,
  sentenceIndex: number,
  textHash: string,
  blob: Blob
): Promise<void> {
  const db = await openAudioCacheDb();
  const record: StoredAudioChunk = {
    id: buildChunkId(bookId, voiceId, chapterIndex, sentenceIndex),
    bookId,
    voiceId,
    chapterIndex,
    sentenceIndex,
    textHash,
    blob,
    createdAt: Date.now(),
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(CHUNKS_STORE, 'readwrite');
    const store = tx.objectStore(CHUNKS_STORE);
    store.put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Erro ao salvar áudio no IndexedDB.'));
    tx.onabort = () => reject(tx.error || new Error('Transação abortada ao salvar áudio.'));
  });
}

export async function getSavedChunkHashesForBookVoice(
  bookId: string,
  voiceId: string
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(CHUNKS_STORE, 'readonly');
      const index = tx.objectStore(CHUNKS_STORE).index('by_book_voice');
      const range = IDBKeyRange.only([bookId, voiceId]);
      const req = index.openCursor(range);
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const val = cursor.value as StoredAudioChunk;
          if (val && val.blob instanceof Blob && val.blob.size >= 256) {
            map.set(val.id, val.textHash);
          }
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    });
  } catch {
    // Return empty map on read error
  }
  return map;
}

export async function getBookAudioMeta(
  bookId: string,
  voiceId: string
): Promise<StoredBookAudioMeta | null> {
  try {
    const db = await openAudioCacheDb();
    const id = buildBookMetaId(bookId, voiceId);
    return await new Promise<StoredBookAudioMeta | null>((resolve) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const req = tx.objectStore(META_STORE).get(id);
      req.onsuccess = () => resolve((req.result as StoredBookAudioMeta | undefined) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function getAllBookAudioMetaForVoice(
  voiceId: string
): Promise<StoredBookAudioMeta[]> {
  try {
    const db = await openAudioCacheDb();
    return await new Promise<StoredBookAudioMeta[]>((resolve) => {
      const tx = db.transaction(META_STORE, 'readonly');
      const index = tx.objectStore(META_STORE).index('by_voice');
      const req = index.getAll(IDBKeyRange.only(voiceId));
      req.onsuccess = () => resolve((req.result as StoredBookAudioMeta[]) || []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function saveBookAudioMeta(meta: StoredBookAudioMeta): Promise<void> {
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(META_STORE, 'readwrite');
      tx.objectStore(META_STORE).put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Erro ao salvar status de áudio.'));
    });
  } catch {
    // Non-fatal metadata write failure
  }
}

export async function deleteAudioForBook(bookId: string): Promise<void> {
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([CHUNKS_STORE, META_STORE], 'readwrite');
      const chunksIndex = tx.objectStore(CHUNKS_STORE).index('by_book');
      const chunkReq = chunksIndex.openKeyCursor(IDBKeyRange.only(bookId));
      chunkReq.onsuccess = () => {
        const cursor = chunkReq.result;
        if (cursor) {
          tx.objectStore(CHUNKS_STORE).delete(cursor.primaryKey);
          cursor.continue();
        }
      };

      const metaIndex = tx.objectStore(META_STORE).index('by_book');
      const metaReq = metaIndex.openKeyCursor(IDBKeyRange.only(bookId));
      metaReq.onsuccess = () => {
        const cursor = metaReq.result;
        if (cursor) {
          tx.objectStore(META_STORE).delete(cursor.primaryKey);
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function deleteAudioForBookVoice(bookId: string, voiceId: string): Promise<void> {
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([CHUNKS_STORE, META_STORE], 'readwrite');
      const chunksIndex = tx.objectStore(CHUNKS_STORE).index('by_book_voice');
      const req = chunksIndex.openKeyCursor(IDBKeyRange.only([bookId, voiceId]));
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          tx.objectStore(CHUNKS_STORE).delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      tx.objectStore(META_STORE).delete(buildBookMetaId(bookId, voiceId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function getAudioCacheSizeBytes(): Promise<number> {
  try {
    const db = await openAudioCacheDb();
    return await new Promise<number>((resolve) => {
      let total = 0;
      const tx = db.transaction(CHUNKS_STORE, 'readonly');
      const req = tx.objectStore(CHUNKS_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          const val = cursor.value as StoredAudioChunk | undefined;
          if (val && val.blob instanceof Blob) {
            total += val.blob.size;
          }
          cursor.continue();
        } else {
          resolve(total);
        }
      };
      req.onerror = () => resolve(total);
    });
  } catch {
    return 0;
  }
}

export async function clearAllAudioCache(): Promise<void> {
  try {
    const db = await openAudioCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([CHUNKS_STORE, META_STORE], 'readwrite');
      tx.objectStore(CHUNKS_STORE).clear();
      tx.objectStore(META_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Ignore cleanup errors
  }
}

