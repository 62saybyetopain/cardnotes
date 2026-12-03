// @depends-on ./p2p.ts (downloadMediaFromCloud, listDriveMediaIndex, runWithConcurrency)
// @depends-on ./storage/dexieDb.ts (db.media)
// @depends-on ../types.ts (MediaInfo)
// @depends-on schema.sql::media（同一個 id 的內容不可變；本機快取直接沿用以此為前提）
import type { MediaInfo } from "../types";
import { downloadMediaFromCloud, listDriveMediaIndex, runWithConcurrency } from "./p2p";
import { db } from "./storage/dexieDb";

export interface OpenedMedia {
  info: MediaInfo;
  src: string;
  revoke(): void;
}

// 同一張圖可能同時出現在畫面多處：合併成一次下載
const inflight = new Map<string, Promise<Blob | null>>();

async function fetchAndCache(id: string): Promise<Blob | null> {
  const blob = await downloadMediaFromCloud(id);
  if (!blob) return null;
  try {
    await db.media.put({
      id,
      kind: blob.type.startsWith("video/") ? "video" : "image",
      mime: blob.type,
      byte_size: blob.size,
      data_blob: blob,
      created_at: new Date().toISOString(),
    });
  } catch (e) {
    // 寫不進快取（例如空間不足）不影響這次顯示，但要留下紀錄，下次會重新下載
    console.error(`圖片 ${id} 寫入本機快取失敗`, e);
  }
  return blob;
}

/**
 * iPad／網頁版：先讀本機 db.media，沒有才從 Drive 下載並快取。
 * 回傳 null＝雲端也確定沒有（真的遺失）；下載失敗（沒金鑰、離線、HTTP 錯誤）一律丟錯，
 * 呼叫端要顯示成「尚未下載」而不是「遺失」。
 */
export async function openLocalMedia(rawId: string): Promise<OpenedMedia | null> {
  const id = rawId.toLowerCase(); // 上傳端的雲端檔名與本機主鍵都是小寫
  let blob: Blob | null = (await db.media.get(id))?.data_blob ?? null;
  if (!blob) {
    let p = inflight.get(id);
    if (!p) {
      p = fetchAndCache(id).finally(() => inflight.delete(id));
      inflight.set(id, p);
    }
    blob = await p;
    if (!blob) return null;
  }
  const url = URL.createObjectURL(blob);
  return {
    info: {
      id,
      kind: blob.type.startsWith("video/") ? "video" : "image",
      mime: blob.type,
      byte_size: blob.size,
      width: null,
      height: null,
    },
    src: url,
    revoke: () => URL.revokeObjectURL(url),
  };
}

export interface MediaPrefetchState {
  active: boolean;
  total: number;
  done: number;
  missing: number;
  failed: number;
  lastError: string | null;
}

const INITIAL_PREFETCH_STATE: MediaPrefetchState = {
  active: false,
  total: 0,
  done: 0,
  missing: 0,
  failed: 0,
  lastError: null,
};

let prefetchState: MediaPrefetchState = { ...INITIAL_PREFETCH_STATE };
let prefetchEpoch = 0;
let prefetchAbort: AbortController | null = null;
const prefetchListeners = new Set<(state: MediaPrefetchState) => void>();

function emitPrefetchState(next: MediaPrefetchState): void {
  prefetchState = next;
  for (const listener of prefetchListeners) listener(prefetchState);
}

export function getMediaPrefetchState(): MediaPrefetchState {
  return prefetchState;
}

export function subscribeMediaPrefetch(listener: (state: MediaPrefetchState) => void): () => void {
  prefetchListeners.add(listener);
  return () => {
    prefetchListeners.delete(listener);
  };
}

export function cancelBackgroundMediaPrefetch(): void {
  prefetchEpoch += 1;
  if (prefetchAbort) {
    prefetchAbort.abort();
    prefetchAbort = null;
  }
  if (prefetchState.active) {
    emitPrefetchState({ ...prefetchState, active: false });
  }
}

export function dismissMediaPrefetchStatus(): void {
  if (prefetchState.active) return;
  emitPrefetchState({ ...INITIAL_PREFETCH_STATE });
}

export function startBackgroundMediaPrefetch(rawIds: string[]): void {
  cancelBackgroundMediaPrefetch();
  const uniqueIds = Array.from(new Set(rawIds.map((id) => id.toLowerCase()).filter(Boolean)));
  if (uniqueIds.length === 0) {
    emitPrefetchState({ ...INITIAL_PREFETCH_STATE });
    return;
  }
  const epoch = prefetchEpoch;
  const controller = new AbortController();
  prefetchAbort = controller;

  void (async () => {
    const needed: string[] = [];
    for (const id of uniqueIds) {
      if (epoch !== prefetchEpoch || controller.signal.aborted) return;
      const cached = await db.media.get(id);
      if (!cached) needed.push(id);
    }
    if (epoch !== prefetchEpoch || controller.signal.aborted) return;
    if (needed.length === 0) {
      emitPrefetchState({ ...INITIAL_PREFETCH_STATE });
      return;
    }

    let done = 0;
    let missing = 0;
    let failed = 0;
    let lastError: string | null = null;
    emitPrefetchState({ active: true, total: needed.length, done: 0, missing: 0, failed: 0, lastError: null });

    let mediaMap: Awaited<ReturnType<typeof listDriveMediaIndex>>;
    try {
      mediaMap = await listDriveMediaIndex(undefined, controller.signal);
    } catch (err) {
      if (epoch !== prefetchEpoch || controller.signal.aborted) return;
      emitPrefetchState({
        active: false,
        total: needed.length,
        done: 0,
        missing: 0,
        failed: needed.length,
        lastError: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    if (epoch !== prefetchEpoch || controller.signal.aborted) return;

    await runWithConcurrency(needed, 4, async (id) => {
      if (epoch !== prefetchEpoch || controller.signal.aborted) return;
      if (await db.media.get(id)) {
        done += 1;
        emitPrefetchState({ active: true, total: needed.length, done, missing, failed, lastError });
        return;
      }
      const existingInflight = inflight.get(id);
      if (existingInflight) {
        try {
          const blob = await existingInflight;
          if (!blob) missing += 1;
        } catch (err) {
          failed += 1;
          lastError = err instanceof Error ? err.message : String(err);
        }
        if (epoch !== prefetchEpoch || controller.signal.aborted) return;
        done += 1;
        emitPrefetchState({ active: true, total: needed.length, done, missing, failed, lastError });
        return;
      }
      const file = mediaMap.get(id) ?? null;
      if (!file || file.size <= 0) {
        missing += 1;
        done += 1;
        emitPrefetchState({ active: true, total: needed.length, done, missing, failed, lastError });
        return;
      }
      try {
        const blob = await downloadMediaFromCloud(id, file, controller.signal);
        if (epoch !== prefetchEpoch || controller.signal.aborted) return;
        if (!blob) {
          missing += 1;
        } else {
          // CONTRACT: db.media 以小寫 mediaId 為主鍵且 put 為冪等覆寫，與 openLocalMedia 併發寫入不會拋 ConstraintError。來源: dexieDb.ts::CardboardDatabase；守護: mediaSource.ts::openLocalMedia
          await db.media.put({
            id,
            kind: blob.type.startsWith("video/") ? "video" : "image",
            mime: blob.type,
            byte_size: blob.size,
            data_blob: blob,
            created_at: new Date().toISOString(),
          });
        }
      } catch (err) {
        if (epoch !== prefetchEpoch || controller.signal.aborted) return;
        failed += 1;
        lastError = err instanceof Error ? err.message : String(err);
        if (lastError.includes("401") || lastError.includes("尚未登入") || lastError.includes("授權已過期")) {
          controller.abort();
          return;
        }
      }
      if (epoch !== prefetchEpoch || controller.signal.aborted) return;
      done += 1;
      emitPrefetchState({ active: true, total: needed.length, done, missing, failed, lastError });
    });

    if (epoch === prefetchEpoch) {
      prefetchAbort = null;
      emitPrefetchState({ active: false, total: needed.length, done, missing, failed, lastError });
    }
  })();
}