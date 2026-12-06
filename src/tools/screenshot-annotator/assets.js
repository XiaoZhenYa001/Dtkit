const DATABASE = 'dtkit-screenshot-assets';
const DB_VERSION = 2;
const MAX_CACHE_BYTES = 160 * 1024 * 1024;
const MAX_CACHE_ITEMS = 20;

let opening;

function database() {
    if (!opening) {
        opening = new Promise((resolve, reject) => {
            const request = indexedDB.open(DATABASE, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains('images')) {
                    db.createObjectStore('images', { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains('meta')) {
                    db.createObjectStore('meta', { keyPath: 'id' });
                }
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => { db.close(); opening = null; };
                resolve(db);
            };
        }).catch(error => { opening = null; throw error; });
    }
    return opening;
}

// The page journal stores only this reference; image bytes never enter localStorage.
export async function storeImage(file, meta = {}) {
    const db = await database(), id = crypto.randomUUID();
    const created = Date.now();
    const metaRecord = {
        id,
        name: String(meta.name || file.name || '截图.png').slice(0, 120),
        width: Number(meta.width) || 0,
        height: Number(meta.height) || 0,
        size: Number(file.size) || 0,
        thumb: typeof meta.thumb === 'string' ? meta.thumb : null,
        created,
    };

    await new Promise((resolve, reject) => {
        const transaction = db.transaction(['images', 'meta'], 'readwrite');
        const imageStore = transaction.objectStore('images');
        const metaStore = transaction.objectStore('meta');
        const readMeta = metaStore.getAll();
        readMeta.onsuccess = () => {
            const entries = (readMeta.result || []).sort((a, b) => a.created - b.created);
            let bytes = entries.reduce((total, entry) => total + (entry.size || 0), 0);
            while (entries.length && (bytes + file.size > MAX_CACHE_BYTES || entries.length >= MAX_CACHE_ITEMS)) {
                const oldest = entries.shift();
                imageStore.delete(oldest.id);
                metaStore.delete(oldest.id);
                bytes -= oldest.size || 0;
            }
            imageStore.put({ id, file, created });
            metaStore.put(metaRecord);
        };
        transaction.oncomplete = resolve;
        transaction.onerror = transaction.onabort = () => reject(transaction.error || new Error('截图缓存不可用'));
    });
    return id;
}

export async function readImage(id) {
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id)) return null;
    const db = await database();
    return new Promise((resolve, reject) => {
        const request = db.transaction('images').objectStore('images').get(id);
        request.onsuccess = () => resolve(request.result?.file || null);
        request.onerror = () => reject(request.error);
    });
}

export async function listRecentImages(limit = 6) {
    try {
        const db = await database();
        if (!db.objectStoreNames.contains('meta')) return [];
        return await new Promise((resolve, reject) => {
            const request = db.transaction('meta').objectStore('meta').getAll();
            request.onsuccess = () => {
                const sorted = (request.result || [])
                    .filter(item => item && item.id)
                    .sort((a, b) => b.created - a.created)
                    .slice(0, limit);
                resolve(sorted);
            };
            request.onerror = () => reject(request.error);
        });
    } catch {
        return [];
    }
}
