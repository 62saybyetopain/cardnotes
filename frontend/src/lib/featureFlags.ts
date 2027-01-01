// 單一真實來源：網頁版白板顯示切換與附屬功能指令解鎖
// 儲存驅動（isDexie）維持由 ./storage/index.ts 依主機／URL／localStorage 判定，此模組絕不覆寫儲存驅動。

export const BOARD_UI_MODE_KEY = "cardboard:board-ui-mode";
export const LEGACY_APP_MODE_KEY = "cardboard:app-mode";
export const AUX_UNLOCKED_KEY = "cardboard:aux-unlocked";

// 僅存放 SHA-256 小寫 hex 雜湊值，原始碼內不保留明文密語
export const AUX_UNLOCK_SHA256 = "9af15b336e6a9619928537df30b2e6a2376569fcf9d7e773eccede65606529a0";

export type BoardUiMode = "auto" | "show" | "hide";

export type ViewMode =
  | "board"
  | "graph"
  | "cards"
  | "daily"
  | "literature"
  | "mindmap"
  | "sketch"
  | "activity"
  | "anatomy";

export type SearchCommandResult =
  | { kind: "none" }
  | { kind: "unlock" }
  | { kind: "lock" }
  | { kind: "invalid" };

export interface ShowBoardUiEnv {
  search?: string;
  boardUiMode?: BoardUiMode;
  storage?: Pick<Storage, "getItem"> | null;
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  hasTouchStart?: boolean;
  innerWidth?: number;
  matchMedia?: ((query: string) => { matches: boolean }) | null;
}

const HTTP_ONLY_VIEWS: ReadonlySet<ViewMode> = new Set(["graph", "literature", "activity"]);

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(input);
  }
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

// 純 JS FIPS 180-4 SHA-256：不依賴 crypto.subtle，確保區網 HTTP 非安全上下文也能正常驗證
export function sha256Hex(input: string): string {
  const data = utf8Bytes(input);
  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[data.length] = 0x80;

  const view = new DataView(buf.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function safeGetItem(store: Pick<Storage, "getItem"> | null | undefined, key: string): string | null {
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

export function readBoardUiMode(store: Pick<Storage, "getItem"> | null = getDefaultStorage()): BoardUiMode {
  const saved = safeGetItem(store, BOARD_UI_MODE_KEY);
  if (saved === "show" || saved === "hide" || saved === "auto") return saved;
  if (saved === null) {
    // 舊鍵相容讀取：僅在新鍵從未設定時讀一次
    const legacy = safeGetItem(store, LEGACY_APP_MODE_KEY);
    if (legacy === "ipad") return "hide";
    if (legacy === "desktop") return "show";
  }
  return "auto";
}

export function saveBoardUiMode(
  mode: BoardUiMode,
  store: Pick<Storage, "setItem"> | null = getDefaultStorage(),
): void {
  if (!store) return;
  try {
    store.setItem(BOARD_UI_MODE_KEY, mode);
  } catch {
    /* 忽略 localStorage 寫入失敗 */
  }
}

export function resolveShowBoardUi(env: ShowBoardUiEnv = {}): boolean {
  const hasWindow = typeof window !== "undefined";
  const hasNavigator = typeof navigator !== "undefined";

  // 1. URL ?mode= 最高優先
  const search = env.search !== undefined ? env.search : hasWindow && window.location ? window.location.search : "";
  if (search) {
    const mode = new URLSearchParams(search).get("mode");
    if (mode === "ipad" || mode === "standalone") return false;
    if (mode === "desktop") return true;
  }

  // 2. localStorage 手動覆寫（未設定新鍵時相容舊鍵 cardboard:app-mode）
  const boardUiMode =
    env.boardUiMode !== undefined ? env.boardUiMode : readBoardUiMode(env.storage !== undefined ? env.storage : getDefaultStorage());
  if (boardUiMode === "show") return true;
  if (boardUiMode === "hide") return false;

  // 3. 裝置自動偵測（不依網域鎖死 github.io）
  const ua = env.userAgent !== undefined ? env.userAgent : hasNavigator ? navigator.userAgent : "";
  const platform = env.platform !== undefined ? env.platform : hasNavigator ? navigator.platform : "";
  const maxTouchPoints =
    env.maxTouchPoints !== undefined ? env.maxTouchPoints : hasNavigator ? (navigator.maxTouchPoints ?? 0) : 0;
  const hasTouchStart = env.hasTouchStart !== undefined ? env.hasTouchStart : hasWindow && "ontouchstart" in window;
  const innerWidth = env.innerWidth !== undefined ? env.innerWidth : hasWindow ? window.innerWidth : 1280;
  const matchMediaFn =
    env.matchMedia !== undefined ? env.matchMedia : hasWindow && typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : null;

  // 3a. 行動裝置與 iPad（含 iPadOS Safari 偽裝 Mac）
  const isMobileUa = /iPad|iPhone|iPod|Android/i.test(ua);
  const isIpadOsMasquerade = (platform === "MacIntel" || /Macintosh/i.test(ua)) && maxTouchPoints > 1;
  if (isMobileUa || isIpadOsMasquerade) return false;

  // 3b. 具精準指標之桌面環境（含觸控 Windows 筆電）
  if (matchMediaFn) {
    try {
      const fine = matchMediaFn("(pointer: fine)").matches;
      const hover = matchMediaFn("(hover: hover)").matches;
      if (fine && hover) return true;
    } catch {
      /* 忽略 matchMedia 異常 */
    }
  }

  // 3c. 窄螢幕純觸控裝置
  if ((maxTouchPoints > 0 || hasTouchStart) && innerWidth <= 1024) return false;

  // 3d. 其餘預設顯示白板
  return true;
}

export function isAuxFeaturesUnlocked(
  isDexie: boolean,
  store: Pick<Storage, "getItem"> | null = getDefaultStorage(),
): boolean {
  if (!isDexie) return true;
  return safeGetItem(store, AUX_UNLOCKED_KEY) === "1";
}

export function setAuxFeaturesUnlocked(
  unlocked: boolean,
  store: Pick<Storage, "setItem" | "removeItem"> | null = getDefaultStorage(),
): void {
  if (!store) return;
  try {
    if (unlocked) store.setItem(AUX_UNLOCKED_KEY, "1");
    else store.removeItem(AUX_UNLOCKED_KEY);
  } catch {
    /* 忽略 localStorage 寫入失敗 */
  }
}

export function isSearchCommandInput(raw: string): boolean {
  return raw.trimStart().startsWith("/");
}

function constantTimeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function parseSearchCommand(
  raw: string,
  expectedHash: string = AUX_UNLOCK_SHA256,
): SearchCommandResult {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return { kind: "none" };
  if (/^\/lock$/i.test(trimmed)) return { kind: "lock" };
  const openMatch = /^\/open\s+(.+)$/i.exec(trimmed);
  if (openMatch) {
    const candidate = openMatch[1].trim();
    if (!candidate) return { kind: "invalid" };
    return constantTimeHexEqual(sha256Hex(candidate), expectedHash.toLowerCase())
      ? { kind: "unlock" }
      : { kind: "invalid" };
  }
  return { kind: "invalid" };
}

export function resolveSafeViewMode(
  mode: ViewMode,
  opts: { isDexie: boolean; showBoardUi: boolean; auxFeaturesUnlocked: boolean },
): ViewMode {
  const fallback: ViewMode = opts.showBoardUi ? "board" : "cards";
  if (mode === "anatomy" && !opts.auxFeaturesUnlocked) return fallback;
  if (opts.isDexie && HTTP_ONLY_VIEWS.has(mode)) return fallback;
  if (mode === "board" && !opts.showBoardUi) return "cards";
  return mode;
}
