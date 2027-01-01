import { describe, expect, it } from "vitest";
import {
  AUX_UNLOCKED_KEY,
  BOARD_UI_MODE_KEY,
  LEGACY_APP_MODE_KEY,
  isAuxFeaturesUnlocked,
  isSearchCommandInput,
  parseSearchCommand,
  readBoardUiMode,
  resolveSafeViewMode,
  resolveShowBoardUi,
  saveBoardUiMode,
  setAuxFeaturesUnlocked,
  sha256Hex,
  type ShowBoardUiEnv,
} from "./featureFlags";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeMatchMedia(fine: boolean, hover: boolean) {
  return (query: string) => {
    if (query === "(pointer: fine)") return { matches: fine };
    if (query === "(hover: hover)") return { matches: hover };
    return { matches: false };
  };
}

const DESKTOP_ENV: ShowBoardUiEnv = {
  search: "",
  boardUiMode: "auto",
  userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
  platform: "Win32",
  maxTouchPoints: 0,
  hasTouchStart: false,
  innerWidth: 1440,
  matchMedia: makeMatchMedia(true, true),
};

describe("sha256Hex（純 JS，不依賴 crypto.subtle）", () => {
  it("符合標準 FIPS 180-4 測試向量與 UTF-8 多位元組字串", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("The quick brown fox jumps over the lazy dog")).toBe(
      "d7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592",
    );
    expect(sha256Hex("白板筆記")).toBe("b069904e899228fc04f911541c1e234eb76804366245967860e3f939f18d9b88");
  });

  it("在沒有 crypto.subtle 的非安全上下文（如區網 HTTP）仍能正常雜湊", () => {
    const origCrypto = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
    });
    try {
      expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
      expect(sha256Hex("白板筆記")).toBe("b069904e899228fc04f911541c1e234eb76804366245967860e3f939f18d9b88");
    } finally {
      if (origCrypto) Object.defineProperty(globalThis, "crypto", origCrypto);
    }
  });
});

describe("resolveShowBoardUi", () => {
  it("桌機在 github.io 環境不鎖白板，回傳 true", () => {
    expect(resolveShowBoardUi(DESKTOP_ENV)).toBe(true);
  });

  it("觸控 Windows 筆電（fine pointer + hover + maxTouchPoints > 0）回傳 true，即使寬度 <= 1024", () => {
    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        maxTouchPoints: 10,
        hasTouchStart: true,
        innerWidth: 960,
        matchMedia: makeMatchMedia(true, true),
      }),
    ).toBe(true);
  });

  it("iPadOS Safari 偽裝 Mac（MacIntel + maxTouchPoints > 1）回傳 false", () => {
    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 5,
        hasTouchStart: true,
        innerWidth: 1180,
      }),
    ).toBe(false);
  });

  it("一般 macOS 桌機（MacIntel + maxTouchPoints === 0）回傳 true", () => {
    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
        platform: "MacIntel",
        maxTouchPoints: 0,
      }),
    ).toBe(true);
  });

  it("手機與窄螢幕純觸控裝置回傳 false", () => {
    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        platform: "iPhone",
        maxTouchPoints: 5,
        matchMedia: makeMatchMedia(false, false),
      }),
    ).toBe(false);

    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
        platform: "Linux x86_64",
        maxTouchPoints: 5,
        hasTouchStart: true,
        innerWidth: 900,
        matchMedia: makeMatchMedia(false, false),
      }),
    ).toBe(false);
  });

  it("URL ?mode= 覆寫優先於 localStorage 與裝置偵測", () => {
    const store = createMemoryStorage({ [BOARD_UI_MODE_KEY]: "show" });
    expect(resolveShowBoardUi({ ...DESKTOP_ENV, boardUiMode: undefined, storage: store, search: "?mode=ipad" })).toBe(
      false,
    );
    expect(
      resolveShowBoardUi({ ...DESKTOP_ENV, boardUiMode: undefined, storage: store, search: "?mode=standalone" }),
    ).toBe(false);

    const hideStore = createMemoryStorage({ [BOARD_UI_MODE_KEY]: "hide" });
    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        boardUiMode: undefined,
        storage: hideStore,
        search: "?mode=desktop",
        userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
      }),
    ).toBe(true);
  });

  it("localStorage 三段手動設定與舊鍵相容讀取", () => {
    const store = createMemoryStorage();
    saveBoardUiMode("hide", store);
    expect(readBoardUiMode(store)).toBe("hide");
    expect(resolveShowBoardUi({ ...DESKTOP_ENV, boardUiMode: undefined, storage: store })).toBe(false);

    saveBoardUiMode("show", store);
    expect(readBoardUiMode(store)).toBe("show");
    expect(
      resolveShowBoardUi({
        ...DESKTOP_ENV,
        boardUiMode: undefined,
        storage: store,
        userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
      }),
    ).toBe(true);

    // 新鍵明確設為 auto 時不回退讀取舊鍵
    const autoWithLegacy = createMemoryStorage({
      [BOARD_UI_MODE_KEY]: "auto",
      [LEGACY_APP_MODE_KEY]: "ipad",
    });
    expect(readBoardUiMode(autoWithLegacy)).toBe("auto");
    expect(resolveShowBoardUi({ ...DESKTOP_ENV, boardUiMode: undefined, storage: autoWithLegacy })).toBe(true);

    // 新鍵未設定時相容舊鍵
    const legacyIpad = createMemoryStorage({ [LEGACY_APP_MODE_KEY]: "ipad" });
    expect(readBoardUiMode(legacyIpad)).toBe("hide");
    const legacyDesktop = createMemoryStorage({ [LEGACY_APP_MODE_KEY]: "desktop" });
    expect(readBoardUiMode(legacyDesktop)).toBe("show");
  });
});

describe("isAuxFeaturesUnlocked / setAuxFeaturesUnlocked", () => {
  it("本機後端預設永遠為 true；Dexie 預設 false，解鎖後 true、上鎖後 false", () => {
    const store = createMemoryStorage();
    expect(isAuxFeaturesUnlocked(false, store)).toBe(true);
    expect(isAuxFeaturesUnlocked(true, store)).toBe(false);

    setAuxFeaturesUnlocked(true, store);
    expect(store.getItem(AUX_UNLOCKED_KEY)).toBe("1");
    expect(isAuxFeaturesUnlocked(true, store)).toBe(true);

    setAuxFeaturesUnlocked(false, store);
    expect(store.getItem(AUX_UNLOCKED_KEY)).toBeNull();
    expect(isAuxFeaturesUnlocked(true, store)).toBe(false);
    expect(isAuxFeaturesUnlocked(false, store)).toBe(true);
  });
});

describe("parseSearchCommand", () => {
  const testHash = sha256Hex("TestSecret-123");

  it("一般關鍵字放行，不攔截", () => {
    expect(isSearchCommandInput("肩膀評估")).toBe(false);
    expect(parseSearchCommand("肩膀評估", testHash)).toEqual({ kind: "none" });
    expect(parseSearchCommand("   ", testHash)).toEqual({ kind: "none" });
  });

  it("正確解析 /open 密語（支援指令動詞大小寫與前後空白，密語區分大小寫）", () => {
    expect(isSearchCommandInput("  /open x")).toBe(true);
    expect(parseSearchCommand("/open TestSecret-123", testHash)).toEqual({ kind: "unlock" });
    expect(parseSearchCommand("  /OPEN   TestSecret-123  ", testHash)).toEqual({ kind: "unlock" });
    expect(parseSearchCommand("/open testsecret-123", testHash)).toEqual({ kind: "invalid" });
    expect(parseSearchCommand("/open wrong", testHash)).toEqual({ kind: "invalid" });
    expect(parseSearchCommand("/open   ", testHash)).toEqual({ kind: "invalid" });
  });

  it("正確解析 /lock 與未知 / 指令", () => {
    expect(parseSearchCommand("/lock", testHash)).toEqual({ kind: "lock" });
    expect(parseSearchCommand("  /LOCK ", testHash)).toEqual({ kind: "lock" });
    expect(parseSearchCommand("/lock extra", testHash)).toEqual({ kind: "invalid" });
    expect(parseSearchCommand("/anatomy", testHash)).toEqual({ kind: "invalid" });
  });
});

describe("resolveSafeViewMode", () => {
  it("未解鎖或關閉白板／Dexie 時導回安全視圖", () => {
    expect(resolveSafeViewMode("anatomy", { isDexie: true, showBoardUi: true, auxFeaturesUnlocked: false })).toBe(
      "board",
    );
    expect(resolveSafeViewMode("anatomy", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: false })).toBe(
      "cards",
    );
    expect(resolveSafeViewMode("anatomy", { isDexie: true, showBoardUi: true, auxFeaturesUnlocked: true })).toBe(
      "anatomy",
    );
    expect(resolveSafeViewMode("anatomy", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: true })).toBe(
      "anatomy",
    );

    expect(resolveSafeViewMode("graph", { isDexie: true, showBoardUi: true, auxFeaturesUnlocked: true })).toBe("board");
    expect(resolveSafeViewMode("literature", { isDexie: true, showBoardUi: true, auxFeaturesUnlocked: false })).toBe(
      "literature",
    );
    expect(resolveSafeViewMode("literature", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: true })).toBe(
      "literature",
    );
    expect(resolveSafeViewMode("activity", { isDexie: true, showBoardUi: true, auxFeaturesUnlocked: true })).toBe(
      "board",
    );
    expect(resolveSafeViewMode("board", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: false })).toBe(
      "cards",
    );
    expect(resolveSafeViewMode("sketch", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: false })).toBe(
      "sketch",
    );
    expect(resolveSafeViewMode("mindmap", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: false })).toBe(
      "mindmap",
    );
    expect(resolveSafeViewMode("daily", { isDexie: true, showBoardUi: false, auxFeaturesUnlocked: false })).toBe(
      "daily",
    );
  });
});
