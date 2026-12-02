import type { AssetFile } from "./engine";

export type AssetKind = "robot" | "scene" | "environment" | "bundle";

export type AssetStats = {
  nbody: number;
  njnt: number;
  nq: number;
  ngeom: number;
  nmesh: number;
  nu: number;
};

export type StoredAsset = {
  id: string;
  name: string;
  entry: string;
  files: AssetFile[];
  createdAt: number;
  stats: AssetStats;
  kind?: AssetKind;
  thumb?: string;
};

const DB_NAME = "telehub-sim";
const STORE = "assets";
let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function listStoredAssets(): Promise<StoredAsset[]> {
  const rows = await run<StoredAsset[]>("readonly", (s) => s.getAll() as IDBRequest<StoredAsset[]>);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function getStoredAsset(id: string): Promise<StoredAsset | undefined> {
  return run<StoredAsset | undefined>(
    "readonly",
    (s) => s.get(id) as IDBRequest<StoredAsset | undefined>,
  );
}

export async function saveStoredAsset(asset: StoredAsset): Promise<void> {
  await run("readwrite", (s) => s.put(asset));
}

export async function deleteStoredAsset(id: string): Promise<void> {
  await run("readwrite", (s) => s.delete(id));
}

export async function updateStoredAssetThumb(id: string, thumb: string): Promise<void> {
  const row = await getStoredAsset(id);
  if (!row) return;
  await saveStoredAsset({ ...row, thumb });
}
