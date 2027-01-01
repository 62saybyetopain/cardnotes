// @depends-on ./featureFlags.ts (resolveShowBoardUi)
import { resolveShowBoardUi } from "./featureFlags";

// 已拆開「白板 UI 顯示」與「儲存驅動」：此函式不再覆寫 cardboard:storage-driver，
// 儲存驅動改由 ./storage/index.ts 依主機／URL／localStorage 單獨判定。
export function isStandaloneMode(): boolean {
  return !resolveShowBoardUi();
}

export function initDeviceEnvironment(): boolean {
  return isStandaloneMode();
}