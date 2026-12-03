import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelBackgroundMediaPrefetch, dismissMediaPrefetchStatus, getMediaPrefetchState, startBackgroundMediaPrefetch, subscribeMediaPrefetch, type MediaPrefetchState } from "../mediaSource";
import { downloadMediaFromCloud, getCloudAuthMode, getGoogleAuthState, listDriveBackupFiles, markIpadPackageMerged, saveCloudCredential, setCloudAuthMode, signInGoogleAccount, signOutGoogleAccount } from "../p2p";
import { db } from "../storage/dexieDb";

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const pngRes = () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { "Content-Type": "image/png" } });

function stubGis(accessToken: string): void {
  (window as unknown as { google?: unknown }).google = {
    accounts: {
      oauth2: {
        initTokenClient: (cfg: { callback: (r: { access_token: string; expires_in: number }) => void }) => ({
          requestAccessToken: () => cfg.callback({ access_token: accessToken, expires_in: 3600 }),
        }),
        revoke: vi.fn(),
      },
    },
  };
}

function stubMediaStore(): Map<string, unknown> {
  const mem = new Map<string, unknown>();
  vi.spyOn(db.media, "get").mockImplementation(((id: string) => Promise.resolve(mem.get(id))) as unknown as typeof db.media.get);
  vi.spyOn(db.media, "put").mockImplementation(
    ((item: { id: string }) => {
      mem.set(item.id, item);
      return Promise.resolve(item.id);
    }) as unknown as typeof db.media.put,
  );
  return mem;
}

function resetState(): void {
  cancelBackgroundMediaPrefetch();
  dismissMediaPrefetchStatus();
  signOutGoogleAccount();
}

describe("p2p 雙認證隔離與背景補圖回歸測試", () => {
  beforeEach(() => {
    localStorage.clear();
    resetState();
    setCloudAuthMode("oauth");
  });

  afterEach(() => {
    resetState();
    delete (window as unknown as { google?: unknown }).google;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("OAuth 登入不覆寫本機金鑰，且雙模式嚴格依 activeAuthMode 送出對應 Bearer Token", async () => {
    const savedKey = "cid-1|sec-1|rt-isolate";
    saveCloudCredential(savedKey);
    stubGis("ya29.oauth-only");
    const calls: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      if (url.includes("oauth2.googleapis.com/token")) return jsonRes({ access_token: "ya29.key-exchanged", expires_in: 3600 });
      if (url.includes("alt=media")) return pngRes();
      if (url.includes("upload/drive/v3/files")) return jsonRes({ id: "m1" });
      return jsonRes({ files: [{ id: "f1", size: "4", mimeType: "image/png", parents: [] }] });
    }));

    await signInGoogleAccount("cid-1");
    expect(localStorage.getItem("cardboard_gdrive_credential"), "OAuth 登入不應覆寫 localStorage 三段式金鑰").toBe(savedKey);
    expect(getCloudAuthMode(), "OAuth 登入後模式應為 oauth").toBe("oauth");
    await markIpadPackageMerged(savedKey, "2026-12-01T00:00:00Z");
    const oauthDriveCalls = calls.filter((h) => h.url.includes("googleapis.com/drive") || h.url.includes("upload/drive"));
    expect(oauthDriveCalls.length, "markIpadPackageMerged 應實際發出 Drive 請求").toBeGreaterThan(0);
    expect(oauthDriveCalls.every((h) => h.auth === "Bearer ya29.oauth-only"), "oauth 模式不可誤用金鑰換證").toBe(true);
    setCloudAuthMode("key");
    const blob = await downloadMediaFromCloud("img-1");
    expect(blob?.size, "key 模式應透過換證成功下載圖片").toBe(4);
    expect(calls[calls.length - 1]?.auth, "切回 key 模式後 downloadMediaFromCloud 應使用金鑰換發的 token").toBe("Bearer ya29.key-exchanged");
  });

  it("Drive 回傳 HTTP 401 時作廢記憶體快取 token，且下次呼叫不再重用失效憑證", async () => {
    stubGis("ya29.expired");
    const fetchMock = vi.fn(async () => new Response("Unauthorized", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    await signInGoogleAccount("cid-401");
    await expect(listDriveBackupFiles(), "401 應明確拋出授權失效錯誤").rejects.toThrow(/401/);
    expect(getGoogleAuthState().signedIn, "401 後記憶體內 OAuth 狀態必須作廢").toBe(false);
    await expect(listDriveBackupFiles(), "作廢後再呼叫應直接拒絕，不可重送死 token").rejects.toThrow(/尚未登入|授權已過期/);
    expect(fetchMock, "作廢後不應再發起第二次網路請求").toHaveBeenCalledTimes(1);
  });

  it("listDriveBackupFiles 只回傳 cardboard-*.json 並排除合併標記檔與無關檔案", async () => {
    stubGis("ya29.list");
    vi.stubGlobal("fetch", vi.fn(async () => jsonRes({
      files: [
        { id: "1", name: "cardboard-pc-backup.json", modifiedTime: "2026-12-03T00:00:00Z", size: "1200" },
        { id: "2", name: "cardboard-ipad-sync-merged.json", modifiedTime: "2026-12-03T00:00:00Z", size: "80" },
        { id: "3", name: "cardboard-snapshot-pc-2026.json", modifiedTime: "2026-12-02T00:00:00Z", size: "900" },
        { id: "4", name: "other-app.json", modifiedTime: "2026-12-03T00:00:00Z", size: "500" },
        { id: "5", name: "cardboard-media-abc", modifiedTime: "2026-12-03T00:00:00Z", size: "400" },
      ],
    })));
    await signInGoogleAccount("cid-list");
    const files = await listDriveBackupFiles();
    expect(files.map((f) => f.name), "清單應排除合併標記檔與非 cardboard-*.json 檔案").toEqual([
      "cardboard-pc-backup.json",
      "cardboard-snapshot-pc-2026.json",
    ]);
  });

  it("背景補圖遭 cancelBackgroundMediaPrefetch 中止後，晚回來的回應絕不回寫 db.media", async () => {
    stubGis("ya29.cancel");
    const mem = stubMediaStore();
    let onStarted: (() => void) | null = null;
    let release: (() => void) | null = null;
    const started = new Promise<void>((r) => { onStarted = r; });
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("alt=media")) {
        onStarted?.();
        await gate;
        return pngRes();
      }
      return jsonRes({ files: [{ id: "f-stale", name: "cardboard-media-stale-1", size: "4", mimeType: "image/png", parents: [] }] });
    }));
    await signInGoogleAccount("cid-cancel");
    startBackgroundMediaPrefetch(["stale-1"]);
    await started;
    cancelBackgroundMediaPrefetch();
    release?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(mem.has("stale-1"), "中止後的延遲回應絕不可回寫舊孤兒圖至 db.media").toBe(false);
    expect(getMediaPrefetchState().active, "中止後背景補圖狀態應為非進行中").toBe(false);
  });

  it("背景補圖遇 401 失敗時記錄 failed 與 lastError 並作廢 token，不靜默視為缺檔", async () => {
    stubGis("ya29.bg-401");
    stubMediaStore();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("alt=media")) return new Response("Unauthorized", { status: 401 });
      return jsonRes({ files: [{ id: "f-fail", name: "cardboard-media-fail-1", size: "4", mimeType: "image/png", parents: [] }] });
    }));
    await signInGoogleAccount("cid-bg401");
    const finalState = await new Promise<MediaPrefetchState>((resolve) => {
      const unsub = subscribeMediaPrefetch((s) => {
        if (!s.active && s.total > 0) { unsub(); resolve(s); }
      });
      startBackgroundMediaPrefetch(["fail-1"]);
    });
    expect(finalState.failed, "401 應計入 failed 而非吞錯").toBe(1);
    expect(finalState.missing, "401 不可誤判為雲端缺檔 missing").toBe(0);
    expect(finalState.lastError ?? "", "lastError 應保留 401 原因").toMatch(/401/);
    expect(getGoogleAuthState().signedIn, "背景補圖遇 401 後 OAuth token 應已作廢").toBe(false);
  });
});