const open = () =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open("unifra_prefs", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("kv");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const run = async (mode, work) => {
  const conn = await open();
  return new Promise((resolve, reject) => {
    const tx = conn.transaction("kv", mode);
    const request = work(tx.objectStore("kv"));
    tx.oncomplete = () => {
      conn.close();
      resolve(request.result);
    };
    tx.onerror = () => reject(tx.error);
  });
};

export const prefs = {
  get: (key) => run("readonly", (store) => store.get(key)),
  set: (key, value) => run("readwrite", (store) => store.put(value, key)),
  del: (key) => run("readwrite", (store) => store.delete(key)),
};
