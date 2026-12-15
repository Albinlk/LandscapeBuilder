// Text kept between visits: finished map downloads and processed timetables. The Cache API exists
// only on https and localhost, so on a plain-http local network address (tablets reaching a laptop
// in a workshop) IndexedDB stands in.

function openDB() {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open('realterra', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('osm');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export async function cacheGet(key) {
  if ('caches' in window) {
    const hit = await (await caches.open('realterra-osm')).match(key);
    return hit ? hit.text() : null;
  }
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve) => {
    const req = db.transaction('osm').objectStore('osm').get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => resolve(null);
  });
}

export async function cachePut(key, text) {
  if ('caches' in window) {
    await (await caches.open('realterra-osm')).put(key, new Response(text, { headers: { 'Content-Type': 'application/json' } }));
    return;
  }
  const db = await openDB();
  db?.transaction('osm', 'readwrite').objectStore('osm').put(text, key);
}
