// @depends-on ../types.ts (SyncPackage)
// @depends-on ./media.ts (extractMediaIds)
import type { SyncPackage } from "../types";
import { extractMediaIds } from "./media";

export interface SyncMediaEntry {
  id: string;
  kind: "image" | "video";
  mime: string;
  byte_size: number;
}

export type SyncPackageWithMedia = SyncPackage & {
  media?: SyncMediaEntry[];
};

export type CloudAuthMode = "key" | "oauth";

export interface GoogleAuthState {
  signedIn: boolean;
  expiresAt: number;
}

export interface DriveBackupFile {
  id: string;
  name: string;
  modifiedTime: string;
  size: number;
}

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
}

interface GisOAuth2Client {
  requestAccessToken(overrideConfig?: { prompt?: string }): void;
}

interface GisOAuth2Api {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    prompt?: string;
    callback: (res: GisTokenResponse) => void;
    error_callback?: (err: { type?: string }) => void;
  }): GisOAuth2Client;
  revoke?(token: string, done?: () => void): void;
}

const STORAGE_KEY = "cardboard_gdrive_credential";
const OAUTH_CLIENT_ID_STORAGE_KEY = "cardboard_gdrive_oauth_client_id";
const GOOGLE_DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const BACKUP_FILE_PREFIX = "cardboard-";
export const PC_BACKUP_FILENAME = "cardboard-pc-backup.json";

export const IPAD_SYNC_FILENAME = "cardboard-ipad-sync.json";
// 原因：連續上傳的覆蓋警告原本無法分辨「雲端舊檔已被電腦端合併」與「尚未合併」，合併後每一輪都誤報，使用者會習慣性按確定而讓保護失效。
// 做法：電腦端合併成功後另寫此標記檔，記下被合併那一包的 exported_at；不改寫 iPad 同步檔本身，避免回寫時蓋掉 iPad 剛上傳的新包。
// @depends-on SyncModal.tsx::applyChanges（PC 全部勾選合併成功後呼叫 markIpadPackageMerged）/ sendP2PPackage（以 exported_at 字串相等判斷，不比大小：iPad 時鐘被調回去時比大小會把新包誤判為已合併）
const IPAD_MERGED_MARKER_FILENAME = "cardboard-ipad-sync-merged.json";

interface IpadMergedMarker {
  kind: "ipad-sync-merged";
  merged_exported_at: string;
  merged_at: string;
}
const MEDIA_FILE_PREFIX = "cardboard-media-";

let cachedAccessToken: string | null = null;
let cachedTokenExpiry = 0;
let cachedCredentialRaw = "";
let oauthAccessToken: string | null = null;
let oauthTokenExpiry = 0;
let activeAuthMode: CloudAuthMode | null = null;

function getEnvRecord(): Record<string, string | undefined> {
  return (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {};
}

function getGisOAuth2(): GisOAuth2Api | null {
  if (typeof window === "undefined") return null;
  const g = (window as unknown as { google?: { accounts?: { oauth2?: GisOAuth2Api } } }).google;
  return g?.accounts?.oauth2 ?? null;
}

function invalidateAccessToken(token: string): void {
  if (oauthAccessToken === token) {
    oauthAccessToken = null;
    oauthTokenExpiry = 0;
  }
  if (cachedAccessToken === token) {
    cachedAccessToken = null;
    cachedTokenExpiry = 0;
  }
}

async function driveFetch(accessToken: string, url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    invalidateAccessToken(accessToken);
    throw new Error("Google Drive 授權已過期或無效 (401)，請重新登入帳號或檢查金鑰後再試");
  }
  return res;
}

export function getCloudAuthMode(): CloudAuthMode {
  if (activeAuthMode !== null) return activeAuthMode;
  activeAuthMode = getSavedCloudCredential() ? "key" : "oauth";
  return activeAuthMode;
}

export function setCloudAuthMode(mode: CloudAuthMode): void {
  activeAuthMode = mode;
}

export function getGoogleAuthState(): GoogleAuthState {
  if (oauthAccessToken && Date.now() < oauthTokenExpiry) {
    return { signedIn: true, expiresAt: oauthTokenExpiry };
  }
  oauthAccessToken = null;
  oauthTokenExpiry = 0;
  return { signedIn: false, expiresAt: 0 };
}

export function getSavedOAuthClientId(): string {
  try {
    const saved = localStorage.getItem(OAUTH_CLIENT_ID_STORAGE_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // 忽略無痕模式或 localStorage 存取限制
  }

  const env = getEnvRecord();
  const fromEnv = env.VITE_GDRIVE_OAUTH_CLIENT_ID?.trim() || env.VITE_GDRIVE_CLIENT_ID?.trim();
  if (fromEnv) return fromEnv;

  const parts = getSavedCloudCredential()
    .split("|")
    .map((s) => s.trim());
  if (parts.length === 3 && parts[0]) return parts[0];
  return "";
}

export function saveOAuthClientId(clientId: string): void {
  const trimmed = clientId.trim();
  try {
    if (!trimmed) {
      localStorage.removeItem(OAUTH_CLIENT_ID_STORAGE_KEY);
    } else {
      localStorage.setItem(OAUTH_CLIENT_ID_STORAGE_KEY, trimmed);
    }
  } catch {
    // 忽略 localStorage 寫入限制
  }
}

export function signInGoogleAccount(clientIdInput?: string): Promise<GoogleAuthState> {
  return new Promise((resolve, reject) => {
    const clientId = (clientIdInput?.trim() || getSavedOAuthClientId()).trim();
    if (!clientId) {
      reject(new Error("尚未設定 Google OAuth Client ID，請先在設定欄填入或於 .env 設定 VITE_GDRIVE_OAUTH_CLIENT_ID"));
      return;
    }
    const oauth2 = getGisOAuth2();
    if (!oauth2) {
      reject(new Error("Google 登入服務尚未載入完成，請確認網路連線後重試"));
      return;
    }
    if (clientIdInput?.trim()) saveOAuthClientId(clientIdInput);
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_FILE_SCOPE,
      prompt: "select_account",
      error_callback: (err) => {
        reject(new Error(err.type === "popup_closed" ? "已取消 Google 帳號授權" : `Google 授權錯誤：${err.type ?? "unknown"}`));
      },
      callback: (res) => {
        if (res.error || !res.access_token) {
          reject(new Error(`Google 授權失敗：${res.error ?? "未回傳 access_token"}`));
          return;
        }
        oauthAccessToken = res.access_token;
        oauthTokenExpiry = Date.now() + Math.max((res.expires_in ?? 3600) - 300, 60) * 1000;
        activeAuthMode = "oauth";
        resolve(getGoogleAuthState());
      },
    });
    client.requestAccessToken();
  });
}

export function signOutGoogleAccount(): void {
  const token = oauthAccessToken;
  oauthAccessToken = null;
  oauthTokenExpiry = 0;
  if (token) {
    try {
      getGisOAuth2()?.revoke?.(token);
    } catch {
      // 忽略撤銷失敗
    }
  }
  if (getSavedCloudCredential()) {
    activeAuthMode = "key";
  }
}

/**
 * 取得目前已儲存的 Google Drive 金鑰（優先順序：localStorage > .env 組合變數 > .env 單一變數）
 */
export function getSavedCloudCredential(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)?.trim();
    if (saved) return saved;
  } catch {
    // 忽略無痕模式或 localStorage 存取限制
  }

  const env = getEnvRecord();
  const single = env.VITE_GDRIVE_CREDENTIAL?.trim() || env.VITE_P2P_SECRET?.trim();
  if (single) return single;

  const clientId = env.VITE_GDRIVE_CLIENT_ID?.trim();
  const clientSecret = env.VITE_GDRIVE_CLIENT_SECRET?.trim();
  const refreshToken = env.VITE_GDRIVE_REFRESH_TOKEN?.trim();
  if (clientId && clientSecret && refreshToken) {
    return `${clientId}|${clientSecret}|${refreshToken}`;
  }
  return "";
}

/**
 * 將使用者輸入的 Google Drive 金鑰持久化至 localStorage
 */
export function saveCloudCredential(credential: string): void {
  const trimmed = credential.trim();
  if (!trimmed) return;
  try {
    localStorage.setItem(STORAGE_KEY, trimmed);
  } catch {
    // 忽略 localStorage 寫入限制
  }
}

/**
 * 解析金鑰並取得有效的 Google Drive OAuth2 Access Token
 * 支援格式：
 * 1. "CLIENT_ID|CLIENT_SECRET|REFRESH_TOKEN"（永久有效，自動換取 Access Token）
 * 2. 直接傳入 OAuth2 Access Token（例如 "ya29.a0..."）
 */
async function resolveAccessToken(credentialInput?: string): Promise<string> {
  if (getCloudAuthMode() === "oauth") {
    if (oauthAccessToken && Date.now() < oauthTokenExpiry) {
      return oauthAccessToken;
    }
    oauthAccessToken = null;
    oauthTokenExpiry = 0;
    throw new Error("Google 帳號尚未登入或授權已過期，請先點擊「使用 Google 帳號登入」");
  }

  const raw = (credentialInput?.trim() || getSavedCloudCredential()).trim();
  if (!raw) {
    throw new Error(
      "尚未設定 Google Drive 雲端金鑰。請在輸入框貼上金鑰（格式：CLIENT_ID|CLIENT_SECRET|REFRESH_TOKEN），或切換為 Google 帳號登入",
    );
  }

  if (cachedAccessToken && cachedCredentialRaw === raw && Date.now() < cachedTokenExpiry) {
    return cachedAccessToken;
  }

  const parts = raw.split("|").map((s) => s.trim());
  if (parts.length === 3 && parts[0] && parts[1] && parts[2]) {
    saveCloudCredential(raw);
    const [clientId, clientSecret, refreshToken] = parts;
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Google OAuth 自動換證失敗 (${res.status})：請檢查 CLIENT_ID、SECRET 與 REFRESH_TOKEN 是否正確。${errText}`);
    }

    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new Error("Google OAuth 回傳缺少 access_token");
    }

    cachedAccessToken = data.access_token;
    cachedCredentialRaw = raw;
    cachedTokenExpiry = Date.now() + Math.max((data.expires_in ?? 3600) - 60, 60) * 1000;
    return cachedAccessToken;
  }

  // 若非三段式格式，視為直接傳入的 Access Token
  return raw;
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  let firstError: unknown = null;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (firstError === null) {
        const idx = nextIdx++;
        if (idx >= items.length) return;
        try {
          await worker(items[idx], idx);
        } catch (err) {
          if (firstError === null) firstError = err;
          return;
        }
      }
    }),
  );
  if (firstError !== null) throw firstError;
}

async function findDriveFileId(accessToken: string, fileName: string): Promise<string | null> {
  const q = encodeURIComponent(`name = '${fileName}' and trashed = false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&fields=files(id,name,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=1`;

  const res = await driveFetch(accessToken, url, { method: "GET" });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`查詢 Google Drive 檔案失敗 (${res.status})：${errText}`);
  }

  const data = (await res.json()) as { files?: Array<{ id: string }> };
  return data.files?.[0]?.id ?? null;
}

async function uploadJsonToDrive(
  accessToken: string,
  fileName: string,
  pkg: SyncPackage | SyncPackageWithMedia | IpadMergedMarker,
): Promise<void> {
  let fileId = await findDriveFileId(accessToken, fileName);

  if (!fileId) {
    const createRes = await driveFetch(accessToken, "https://www.googleapis.com/drive/v3/files", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({
        name: fileName,
        mimeType: "application/json",
      }),
    });

    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => "");
      throw new Error(`在 Google Drive 建立檔案失敗 (${createRes.status})：${errText}`);
    }

    const created = (await createRes.json()) as { id?: string };
    if (!created.id) {
      throw new Error("Google Drive 建立檔案後未回傳檔案 ID");
    }
    fileId = created.id;
  }

  const updateRes = await driveFetch(
    accessToken,
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify(pkg),
    },
  );

  if (!updateRes.ok) {
    const errText = await updateRes.text().catch(() => "");
    throw new Error(`上傳資料至 Google Drive 失敗 (${updateRes.status})：${errText}`);
  }
}

async function downloadJsonById(
  accessToken: string,
  fileId: string,
  displayName: string,
): Promise<SyncPackageWithMedia> {
  const res = await driveFetch(
    accessToken,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { method: "GET" },
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`從 Google Drive 下載「${displayName}」失敗 (${res.status})：${errText}`);
  }

  const pkg = (await res.json()) as SyncPackageWithMedia;
  if (!pkg || !Array.isArray(pkg.cards)) {
    throw new Error(`雲端檔案「${displayName}」格式無效或內容尚未完整上傳，請重新上傳後再試`);
  }
  return pkg;
}

async function downloadJsonFromDrive(accessToken: string, fileName: string): Promise<SyncPackageWithMedia> {
  const fileId = await findDriveFileId(accessToken, fileName);
  if (!fileId) {
    throw new Error(`Google Drive 上找不到「${fileName}」，請先在來源裝置點擊上傳備份`);
  }
  return downloadJsonById(accessToken, fileId, fileName);
}

export async function listDriveBackupFiles(credentialInput?: string): Promise<DriveBackupFile[]> {
  const token = await resolveAccessToken(credentialInput);
  const q = encodeURIComponent(`name contains '${BACKUP_FILE_PREFIX}' and mimeType = 'application/json' and trashed = false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&fields=files(id,name,modifiedTime,size)&orderBy=modifiedTime%20desc&pageSize=100`;
  const res = await driveFetch(token, url, { method: "GET" });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`查詢 Google Drive 備份清單失敗 (${res.status})：${errText}`);
  }
  const data = (await res.json()) as {
    files?: Array<{ id: string; name: string; modifiedTime?: string; size?: string }>;
  };
  return (data.files ?? [])
    .filter(
      (f) =>
        f.name.startsWith(BACKUP_FILE_PREFIX) &&
        f.name.endsWith(".json") &&
        f.name !== IPAD_MERGED_MARKER_FILENAME,
    )
    .map((f) => ({
      id: f.id,
      name: f.name,
      modifiedTime: f.modifiedTime ?? "",
      size: Number(f.size ?? 0),
    }));
}

export async function downloadDriveBackupById(
  fileId: string,
  fileName: string,
  credentialInput?: string,
): Promise<SyncPackageWithMedia> {
  const token = await resolveAccessToken(credentialInput);
  return downloadJsonById(token, fileId, fileName);
}

export interface DriveMediaFile {
  fileId: string;
  size: number;
  mime: string;
  parents: string[];
}

// 以圖片編號精確查詢雲端圖片檔（檔名 = 前綴 + 編號）
async function findDriveMedia(accessToken: string, id: string): Promise<DriveMediaFile | null> {
  const q = encodeURIComponent(`name = '${MEDIA_FILE_PREFIX}${id}' and trashed = false`);
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&fields=files(id,size,mimeType,parents)&orderBy=modifiedTime%20desc&pageSize=1`;
  const res = await driveFetch(accessToken, url, { method: "GET" });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`查詢 Google Drive 圖片失敗 (${res.status})：${errText}`);
  }
  const data = (await res.json()) as {
    files?: Array<{ id: string; size?: string; mimeType?: string; parents?: string[] }>;
  };
  const f = data.files?.[0];
  return f ? { fileId: f.id, size: Number(f.size ?? 0), mime: f.mimeType ?? "", parents: f.parents ?? [] } : null;
}

async function listDriveMediaMap(accessToken: string, signal?: AbortSignal): Promise<Map<string, DriveMediaFile>> {
  const map = new Map<string, DriveMediaFile>();
  const q = encodeURIComponent(`name contains '${MEDIA_FILE_PREFIX}' and trashed = false`);
  let pageToken = "";
  do {
    const pagePart = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "";
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&fields=nextPageToken,files(id,name,size,mimeType,parents)&orderBy=modifiedTime%20desc&pageSize=1000${pagePart}`;
    const res = await driveFetch(accessToken, url, { method: "GET", signal });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`批次查詢 Google Drive 圖片清單失敗 (${res.status})：${errText}`);
    }
    const data = (await res.json()) as {
      nextPageToken?: string;
      files?: Array<{ id: string; name?: string; size?: string; mimeType?: string; parents?: string[] }>;
    };
    for (const f of data.files ?? []) {
      if (!f.name || !f.name.startsWith(MEDIA_FILE_PREFIX)) continue;
      const mediaId = f.name.slice(MEDIA_FILE_PREFIX.length).toLowerCase();
      if (!mediaId || map.has(mediaId)) continue;
      map.set(mediaId, {
        fileId: f.id,
        size: Number(f.size ?? 0),
        mime: f.mimeType ?? "",
        parents: f.parents ?? [],
      });
    }
    pageToken = data.nextPageToken ?? "";
  } while (pageToken);
  return map;
}

export async function listDriveMediaIndex(
  credentialInput?: string,
  signal?: AbortSignal,
): Promise<Map<string, DriveMediaFile>> {
  const token = await resolveAccessToken(credentialInput);
  return listDriveMediaMap(token, signal);
}

const MEDIA_FOLDER_NAME = "cardboard-media";
const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

// 圖片集中放在這個資料夾；找不到就建立。同名資料夾有多個時固定取最早建立的，避免每次落到不同資料夾
async function ensureMediaFolder(accessToken: string): Promise<string> {
  const q = encodeURIComponent(`name = '${MEDIA_FOLDER_NAME}' and mimeType = '${DRIVE_FOLDER_MIME}' and trashed = false`);
  const res = await driveFetch(
    accessToken,
    `https://www.googleapis.com/drive/v3/files?q=${q}&spaces=drive&fields=files(id)&orderBy=createdTime&pageSize=1`,
    { method: "GET" },
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`查詢 Google Drive 圖片資料夾失敗 (${res.status})：${errText}`);
  }
  const data = (await res.json()) as { files?: Array<{ id: string }> };
  if (data.files?.[0]) return data.files[0].id;

  const createRes = await driveFetch(accessToken, "https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify({ name: MEDIA_FOLDER_NAME, mimeType: DRIVE_FOLDER_MIME }),
  });
  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => "");
    throw new Error(`在 Google Drive 建立圖片資料夾失敗 (${createRes.status})：${errText}`);
  }
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) throw new Error("Google Drive 建立圖片資料夾後未回傳 ID");
  return created.id;
}

// 舊版上傳的圖片散在根目錄：搬進圖片資料夾。已在資料夾內就不動作，重跑安全
async function moveIntoFolder(accessToken: string, file: DriveMediaFile, folderId: string): Promise<void> {
  if (file.parents.includes(folderId)) return;
  const remove = file.parents.length > 0 ? `&removeParents=${encodeURIComponent(file.parents.join(","))}` : "";
  const res = await driveFetch(
    accessToken,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.fileId)}?addParents=${encodeURIComponent(folderId)}${remove}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: "{}",
    },
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`搬移 Google Drive 圖片檔失敗 (${res.status})：${errText}`);
  }
}

async function putDriveMedia(
  accessToken: string,
  id: string,
  blob: Blob,
  existingFileId: string | null,
  folderId: string,
): Promise<void> {
  let fileId = existingFileId;
  if (!fileId) {
    const createRes = await driveFetch(accessToken, "https://www.googleapis.com/drive/v3/files", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ name: MEDIA_FILE_PREFIX + id, mimeType: blob.type, parents: [folderId] }),
    });
    if (!createRes.ok) {
      const errText = await createRes.text().catch(() => "");
      throw new Error(`在 Google Drive 建立圖片檔失敗 (${createRes.status})：${errText}`);
    }
    const created = (await createRes.json()) as { id?: string };
    if (!created.id) throw new Error("Google Drive 建立圖片檔後未回傳檔案 ID");
    fileId = created.id;
  }
  const res = await driveFetch(
    accessToken,
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`,
    {
      method: "PATCH",
      headers: { "Content-Type": blob.type },
      body: blob,
    },
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`上傳圖片至 Google Drive 失敗 (${res.status})：${errText}`);
  }
}

// @depends-on types.ts::SyncPackage.literature.items[].body / SyncModal.tsx::restoreMissingMedia（還原時以此函式決定要補哪些圖）
export function collectMediaIds(pkg: SyncPackage): string[] {
  const ids = new Set<string>();
  for (const c of pkg.cards) {
    for (const id of extractMediaIds(c.body)) ids.add(id);
  }
  // 原因：文獻內文也引用圖片（media.py::cleanup_media 已把它算作被引用），漏掃會讓文獻圖片不上雲、備份無法還原；改為匯出並納入文獻後，上傳與還原共用同一份 id 清單。
  for (const lit of pkg.literature?.items ?? []) {
    for (const id of extractMediaIds(lit.body)) ids.add(id);
  }
  // 白板圖片的圖檔不在任何內文裡，只被 board_images 引用；不加進來就不會上傳雲端，且沒有任何提示
  // @depends-on types.ts::SyncPackage.board_images / backend cards.py::sync_export（沒有此欄＝iPad 封包或舊備份，視為沒有）
  for (const im of pkg.board_images ?? []) ids.add(im.media_id);
  return Array.from(ids);
}

const kindOfMime = (mime: string): "image" | "video" => (mime.startsWith("video/") ? "video" : "image");

export interface MediaBackupReport {
  total: number;
  uploaded: number;
  missing: string[];
}

async function syncMediaBatchToDrive(
  token: string,
  ids: string[],
  loadBlob: (id: string) => Promise<Blob | null>,
  sourceLabel: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ media: SyncMediaEntry[]; missing: string[]; uploaded: number }> {
  const media: SyncMediaEntry[] = [];
  const missing: string[] = [];
  let uploaded = 0;
  let done = 0;
  if (ids.length === 0) return { media, missing, uploaded };

  const [folderId, mediaMap] = await Promise.all([ensureMediaFolder(token), listDriveMediaMap(token)]);
  onProgress?.(0, ids.length);

  await runWithConcurrency(ids, 4, async (id) => {
    const found = mediaMap.get(id.toLowerCase()) ?? null;
    if (found) await moveIntoFolder(token, found, folderId);
    if (found && found.size > 0) {
      media.push({ id, kind: kindOfMime(found.mime), mime: found.mime, byte_size: found.size });
      done += 1;
      onProgress?.(done, ids.length);
      return;
    }
    const blob = await loadBlob(id);
    if (!blob) {
      missing.push(id);
      done += 1;
      onProgress?.(done, ids.length);
      return;
    }
    if (!/^(image|video)\//.test(blob.type)) {
      throw new Error(`${sourceLabel}圖片 ${id} 沒有有效的媒體類型（${blob.type || "空白"}），未上傳`);
    }
    await putDriveMedia(token, id, blob, found ? found.fileId : null, folderId);
    media.push({ id, kind: kindOfMime(blob.type), mime: blob.type, byte_size: blob.size });
    uploaded += 1;
    done += 1;
    onProgress?.(done, ids.length);
  });

  return { media, missing, uploaded };
}

/**
 * 電腦端：一鍵將電腦完整資料庫備份上傳至 Google Drive (cardboard-pc-backup.json)。
 * 卡片內文與白板圖片引用的圖檔各存成一個雲端檔，已存在且有內容的不重傳；
 * 封包 JSON 最後才上傳，任何一步失敗時雲端仍是上一版完整備份。
 */
export async function uploadPcBackupToCloud(
  pkg: SyncPackage,
  credentialInput: string | undefined,
  loadBlob: (id: string) => Promise<Blob | null>,
  onProgress?: (done: number, total: number) => void,
): Promise<MediaBackupReport> {
  const token = await resolveAccessToken(credentialInput);
  const existingPcFileId = await findDriveFileId(token, PC_BACKUP_FILENAME);
  if (existingPcFileId) {
    let existingPkg: SyncPackage | null = null;
    try {
      existingPkg = await downloadJsonFromDrive(token, PC_BACKUP_FILENAME);
    } catch (readErr) {
      if (
        !window.confirm(
          `⚠️ 無法讀取雲端既有的電腦完整備份（${readErr instanceof Error ? readErr.message : String(readErr)}），無法確認是否會覆蓋較完整的資料。\n仍要繼續上傳並覆蓋雲端備份嗎？`,
        )
      ) {
        throw new Error("已取消上傳：無法確認雲端既有備份內容");
      }
    }
    if (existingPkg) {
      const cloudCards = existingPkg.cards?.length ?? 0;
      const localCards = pkg.cards?.length ?? 0;
      const cloudStreams = existingPkg.daily_streams?.length ?? 0;
      const localStreams = pkg.daily_streams?.length ?? 0;
      const cloudMindNodes = existingPkg.mind_nodes?.length ?? 0;
      const localMindNodes = pkg.mind_nodes?.length ?? 0;
      const cloudBoardImages = existingPkg.board_images?.length ?? 0;
      const localBoardImages = pkg.board_images?.length ?? 0;
      const cloudLit = existingPkg.literature?.items?.length ?? 0;
      const localLit = pkg.literature?.items?.length ?? 0;
      const cloudQuestions = existingPkg.board_questions?.length ?? 0;
      const localQuestions = pkg.board_questions?.length ?? 0;
      const cloudQuestionRels = existingPkg.question_relations?.length ?? 0;
      const localQuestionRels = pkg.question_relations?.length ?? 0;
      const isShrinking =
        (localCards === 0 && cloudCards > 0) ||
        localCards < cloudCards ||
        localStreams < cloudStreams ||
        localMindNodes < cloudMindNodes ||
        localBoardImages < cloudBoardImages ||
        localLit < cloudLit ||
        localQuestions < cloudQuestions ||
        localQuestionRels < cloudQuestionRels;
      if (isShrinking) {
        const emptyWarn = localCards === 0 && cloudCards > 0 ? "【高風險：目前本機卡片數為 0！】\n" : "";
        const ok = window.confirm(
          `⚠️ ${emptyWarn}雲端既有的電腦備份（${new Date(existingPkg.exported_at).toLocaleString()}）資料量多於目前本機：\n` +
            `・卡片：雲端 ${cloudCards} 張 → 本機 ${localCards} 張\n` +
            `・日誌：雲端 ${cloudStreams} 則 → 本機 ${localStreams} 則\n` +
            `・心智圖節點：雲端 ${cloudMindNodes} 個 → 本機 ${localMindNodes} 個\n` +
            `・白板圖片：雲端 ${cloudBoardImages} 張 → 本機 ${localBoardImages} 張\n` +
            `・文獻：雲端 ${cloudLit} 份 → 本機 ${localLit} 份\n` +
            `・問題白板：雲端 ${cloudQuestions} 個 → 本機 ${localQuestions} 個\n` +
            `・問題關聯：雲端 ${cloudQuestionRels} 條 → 本機 ${localQuestionRels} 條\n\n` +
            "若你是剛換電腦或剛重灌，請改從雲端還原備份，而非上傳。\n確定要用目前本機資料覆蓋雲端備份嗎？",
        );
        if (!ok) {
          throw new Error("已取消上傳，雲端既有完整備份已保留");
        }
      }
    }
  }
  const ids = collectMediaIds(pkg);
  const { media, missing, uploaded } = await syncMediaBatchToDrive(token, ids, loadBlob, "電腦端", onProgress);
  // 封包最後才上傳：任何一步失敗時，雲端仍是上一版完整備份
  await uploadJsonToDrive(token, PC_BACKUP_FILENAME, { ...pkg, media });
  return { total: ids.length, uploaded, missing };
}

export async function uploadBackupSnapshotToCloud(
  pkg: SyncPackage,
  fileName: string,
  credentialInput: string | undefined,
  loadBlob: (id: string) => Promise<Blob | null>,
  onProgress?: (done: number, total: number) => void,
): Promise<MediaBackupReport> {
  if (!fileName.startsWith(BACKUP_FILE_PREFIX) || !fileName.endsWith(".json") || fileName === IPAD_MERGED_MARKER_FILENAME) {
    throw new Error(`快照檔名格式不合法：${fileName}`);
  }
  const token = await resolveAccessToken(credentialInput);
  const ids = collectMediaIds(pkg);
  const { media, missing, uploaded } = await syncMediaBatchToDrive(token, ids, loadBlob, "本機", onProgress);
  await uploadJsonToDrive(token, fileName, media.length > 0 ? { ...pkg, media } : pkg);
  return { total: ids.length, uploaded, missing };
}

/**
 * iPad 端：依圖片編號從 Google Drive 下載圖片（渲染到才下載，快取由呼叫端負責）。
 * 回傳 null＝雲端確實沒有這個檔案（含上傳到一半的 0 byte 檔）；
 * 其他失敗（沒金鑰、離線、HTTP 錯誤、內容被截斷）一律丟錯，呼叫端不可把它當成「圖片遺失」。
 * @depends-on schema.sql::media（同一個 id 的檔案內容不可變；呼叫端的快取與孤兒清理都以此為前提）
 */
export async function downloadMediaFromCloud(
  id: string,
  prefetchedFile?: DriveMediaFile | null,
  signal?: AbortSignal,
): Promise<Blob | null> {
  const token = await resolveAccessToken();
  const found = prefetchedFile !== undefined ? prefetchedFile : await findDriveMedia(token, id);
  if (!found || found.size <= 0) return null;
  const res = await driveFetch(
    token,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(found.fileId)}?alt=media`,
    { method: "GET", signal },
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`從 Google Drive 下載圖片失敗 (${res.status})：${errText}`);
  }
  const raw = await res.blob();
  if (raw.size !== found.size) {
    throw new Error(`圖片 ${id} 下載不完整（預期 ${found.size} bytes，實得 ${raw.size}）`);
  }
  const blob = raw.type ? raw : new Blob([raw], { type: found.mime });
  if (!/^(image|video)\//.test(blob.type)) {
    throw new Error(`雲端圖片 ${id} 沒有有效的媒體類型（${blob.type || "空白"}）`);
  }
  return blob;
}

/**
 * 電腦端：從 Google Drive 拉取電腦端完整備份 (cardboard-pc-backup.json) 供本機完整覆蓋還原
 */
export async function pullPcBackupFromCloud(credentialInput?: string): Promise<SyncPackageWithMedia> {
  const token = await resolveAccessToken(credentialInput);
  return await downloadJsonFromDrive(token, PC_BACKUP_FILENAME);
}

/**
 * 電腦端：從 Google Drive 拉取 iPad 上傳的變更封包 (cardboard-ipad-sync.json)
 */
export async function pullIpadPackageFromCloud(credentialInput?: string): Promise<SyncPackageWithMedia> {
  const token = await resolveAccessToken(credentialInput);
  return await downloadJsonFromDrive(token, IPAD_SYNC_FILENAME);
}

// 讀取「已合併」標記；雲端沒有標記檔回 null，標記檔內容損毀或讀取失敗一律丟錯（呼叫端把它當成「無法確認」，不當成「沒有標記」）
async function readIpadMergedMarker(accessToken: string): Promise<IpadMergedMarker | null> {
  const fileId = await findDriveFileId(accessToken, IPAD_MERGED_MARKER_FILENAME);
  if (!fileId) return null;
  const res = await driveFetch(
    accessToken,
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { method: "GET" },
  );
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`讀取雲端合併標記失敗 (${res.status})：${errText}`);
  }
  const marker = (await res.json()) as Partial<IpadMergedMarker> | null;
  if (!marker || marker.kind !== "ipad-sync-merged" || typeof marker.merged_exported_at !== "string") {
    throw new Error("雲端合併標記檔格式無效");
  }
  return marker as IpadMergedMarker;
}

/**
 * 電腦端：把「已合併」標記寫到 Google Drive，記下被合併的 iPad 封包的 exported_at。
 * 同一包重複標記內容相同，重試安全；失敗時丟錯，由呼叫端明確回報。
 */
export async function markIpadPackageMerged(credentialInput: string | undefined, mergedExportedAt: string): Promise<void> {
  const token = await resolveAccessToken(credentialInput);
  await uploadJsonToDrive(token, IPAD_MERGED_MARKER_FILENAME, {
    kind: "ipad-sync-merged",
    merged_exported_at: mergedExportedAt,
    merged_at: new Date().toISOString(),
  });
}

/**
 * iPad 端：將 iPad 變更封包上傳至 Google Drive (cardboard-ipad-sync.json) 供電腦端拉取合併
 */
export function sendP2PPackage(
  credentialInput: string | undefined,
  pkg: SyncPackage,
  onSuccess: (mediaReport?: { uploaded: number; missing: string[] }) => void,
  onError: (err: unknown) => void,
  // 修正 TypeScript 聯集型別語法為 Blob | null
  loadLocalBlob?: (id: string) => Promise<Blob | null>,
): void {
  void (async () => {
    try {
      const token = await resolveAccessToken(credentialInput);
      // 檢查雲端是否已有未合併的 iPad 封包：若既有封包包含本次未涵蓋的卡片，強制要求使用者確認才覆寫，避免連續上傳蓋掉前次未同步變更。
      const existingId = await findDriveFileId(token, IPAD_SYNC_FILENAME);
      if (existingId) {
        // 原因：下載失敗不等於「雲端沒有舊檔」，吞掉錯誤會讓防覆蓋檢查被靜默略過，所以讀不到就讓使用者明確決定。
        // 另外電腦端已合併的那一包（標記的 exported_at 與舊檔字串相同）不再跳警告，只有未合併的才攔，避免每輪誤報讓使用者習慣性按確定。
        let prevPkg: SyncPackage | null = null;
        let alreadyMerged = false;
        try {
          prevPkg = await downloadJsonFromDrive(token, IPAD_SYNC_FILENAME);
          const marker = await readIpadMergedMarker(token);
          alreadyMerged = marker !== null && marker.merged_exported_at === prevPkg.exported_at;
        } catch (readErr) {
          if (
            !window.confirm(
              `⚠️ 無法讀取雲端既有的 iPad 同步檔或其合併標記（${readErr instanceof Error ? readErr.message : String(readErr)}），無法確認是否有未合併變更。\n仍要覆蓋嗎？`,
            )
          ) {
            onError(new Error("已取消上傳：無法確認雲端既有同步檔是否已合併"));
            return;
          }
          prevPkg = null; // 使用者已明確同意覆蓋，不再重複詢問（舊檔已讀到但標記讀失敗時也一併放棄比對）
        }
        if (!alreadyMerged && prevPkg) {
          const nextIds = new Set((pkg.cards ?? []).map((c) => c.id));
          const dropped = (prevPkg.cards ?? []).filter((c) => !nextIds.has(c.id));
          const nextStreamIds = new Set((pkg.daily_streams ?? []).map((s) => s.id));
          const droppedStreams = (prevPkg.daily_streams ?? []).filter((s) => !nextStreamIds.has(s.id));
          const nextMmBoards = new Set(
            pkg.mindmap_board_ids ?? Array.from(new Set((pkg.mind_nodes ?? []).map((n) => n.board_id))),
          );
          const prevMmBoards =
            prevPkg.mindmap_board_ids ?? Array.from(new Set((prevPkg.mind_nodes ?? []).map((n) => n.board_id)));
          const droppedMindmaps = prevMmBoards.filter((bid) => !nextMmBoards.has(bid));
          const nextTbKeys = new Set((pkg.tombstones ?? []).map((t) => `${t.entity_type}::${t.entity_key}`));
          const droppedTombstones = (prevPkg.tombstones ?? []).filter(
            (t) => !nextTbKeys.has(`${t.entity_type}::${t.entity_key}`),
          );
          const nextBoardImgIds = new Set((pkg.board_images ?? []).map((im) => im.id));
          const droppedBoardImages = (prevPkg.board_images ?? []).filter((im) => !nextBoardImgIds.has(im.id));
          const nextLitIds = new Set((pkg.literature?.items ?? []).map((it) => it.id));
          const droppedLit = (prevPkg.literature?.items ?? []).filter((it) => !nextLitIds.has(it.id));
          const nextQuestionIds = new Set((pkg.board_questions ?? []).map((q) => q.board_id));
          const droppedQuestions = (prevPkg.board_questions ?? []).filter((q) => !nextQuestionIds.has(q.board_id));
          const nextQRelKeys = new Set(
            (pkg.question_relations ?? []).map((r) => `${r.board_a}:${r.board_b}:${r.relation_type}`),
          );
          const droppedQRels = (prevPkg.question_relations ?? []).filter(
            (r) => !nextQRelKeys.has(`${r.board_a}:${r.board_b}:${r.relation_type}`),
          );
          if (
            dropped.length > 0 ||
            droppedStreams.length > 0 ||
            droppedMindmaps.length > 0 ||
            droppedTombstones.length > 0 ||
            droppedBoardImages.length > 0 ||
            droppedLit.length > 0 ||
            droppedQuestions.length > 0 ||
            droppedQRels.length > 0
          ) {
            const parts: string[] = [];
            if (dropped.length > 0) parts.push(`${dropped.length} 張卡片`);
            if (droppedStreams.length > 0) parts.push(`${droppedStreams.length} 則日誌`);
            if (droppedMindmaps.length > 0) parts.push(`${droppedMindmaps.length} 張心智圖`);
            if (droppedTombstones.length > 0) parts.push(`${droppedTombstones.length} 筆刪除紀錄`);
            if (droppedBoardImages.length > 0) parts.push(`${droppedBoardImages.length} 張白板圖片`);
            if (droppedLit.length > 0) parts.push(`${droppedLit.length} 份文獻`);
            if (droppedQuestions.length > 0) parts.push(`${droppedQuestions.length} 個問題白板`);
            if (droppedQRels.length > 0) parts.push(`${droppedQRels.length} 條問題關聯`);
            const ok = window.confirm(
              `⚠️ 雲端上已有一份 iPad 同步檔（匯出時間：${new Date(prevPkg.exported_at).toLocaleString()}），其中包含 ${parts.join("與")}（本次未包含）。\n` +
                "若電腦端尚未拉取該份資料，直接上傳將會覆蓋它並導致這些變更遺失。\n\n確定要覆蓋雲端檔案嗎？",
            );
            if (!ok) {
              onError(new Error("已取消上傳，雲端既有同步封包已保留"));
              return;
            }
          }
        }
      }

      // 若提供本機媒體讀取器，掃描待同步卡片引用的媒體並上傳至 Drive cardboard-media 資料夾
      let media: SyncMediaEntry[] = [];
      let missing: string[] = [];
      let uploaded = 0;
      if (loadLocalBlob) {
        const ids = collectMediaIds(pkg);
        if (ids.length > 0) {
          const batch = await syncMediaBatchToDrive(token, ids, loadLocalBlob, "iPad");
          media = batch.media;
          missing = batch.missing;
          uploaded = batch.uploaded;
        }
      }

      await uploadJsonToDrive(token, IPAD_SYNC_FILENAME, media.length > 0 ? { ...pkg, media } : pkg);
      onSuccess({ uploaded, missing });
    } catch (err) {
      onError(err);
    }
  })();
}

/**
 * iPad 端：從 Google Drive 下載電腦端最新完整資料庫 (cardboard-pc-backup.json) 覆蓋 iPad
 */
export function pullP2PPackageFromPc(
  credentialInput: string | undefined,
  onSuccess: (pcPkg: SyncPackage) => void,
  onError: (err: unknown) => void,
): void {
  void (async () => {
    try {
      const token = await resolveAccessToken(credentialInput);
      const pcPkg = await downloadJsonFromDrive(token, PC_BACKUP_FILENAME);
      onSuccess(pcPkg);
    } catch (err) {
      onError(err);
    }
  })();
}