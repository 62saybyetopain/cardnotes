// @depends-on ../../api.ts (ApiError)
// @depends-on ../media.ts (extractMediaIds)
// @depends-on ../../types.ts (BoardImage)
// @depends-on backend schemas.py::CROP_EPS, BoardImagePatch, SyncBoardImageItem, SyncPackage._image_pair
import { ApiError } from "../../api";
import type { BoardImage } from "../../types";
import { extractMediaIds } from "../media";

/** 裁切框浮點容差：必須等於後端 db.py::BOARD_IMAGES_DDL 的 1.000001 與 schemas.py::CROP_EPS */
export const CROP_EPS = 1e-6;

export interface BoardImageLinkSyncItem {
  image_id: string;
  card_id: string;
  created_at: string;
}

export interface CropRectFields {
  crop_x: number;
  crop_y: number;
  crop_w: number;
  crop_h: number;
}

export function validateFiniteCoord(x: number, y: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new ApiError("VALIDATION_ERROR", "圖片座標必須為有限數值", 422);
  }
}

export function validatePositiveDimension(w: number, h: number, label = "圖片尺寸"): void {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    throw new ApiError("VALIDATION_ERROR", `${label}必須為大於 0 的有限數值`, 422);
  }
}

export function validateCropRect(crop: CropRectFields): void {
  const { crop_x, crop_y, crop_w, crop_h } = crop;
  if (
    !Number.isFinite(crop_x) ||
    !Number.isFinite(crop_y) ||
    !Number.isFinite(crop_w) ||
    !Number.isFinite(crop_h)
  ) {
    throw new ApiError("VALIDATION_ERROR", "裁切參數必須為有限數值", 422);
  }
  if (crop_x < 0 || crop_x > 1 || crop_y < 0 || crop_y > 1) {
    throw new ApiError("VALIDATION_ERROR", "crop_x／crop_y 必須介於 0 與 1 之間", 422);
  }
  if (crop_w <= 0 || crop_w > 1 || crop_h <= 0 || crop_h > 1) {
    throw new ApiError("VALIDATION_ERROR", "crop_w／crop_h 必須大於 0 且不超過 1", 422);
  }
  if (crop_x + crop_w > 1 + CROP_EPS || crop_y + crop_h > 1 + CROP_EPS) {
    throw new ApiError("VALIDATION_ERROR", "裁切範圍超出圖片", 422);
  }
}

/**
 * 驗證 PATCH 的裁切欄位：四欄必須同時提供或同時省略。
 * 回傳 true 代表四欄皆已提供且通過驗證；false 代表皆省略。
 */
export function validateCropPatch(patch: Partial<CropRectFields>): patch is CropRectFields {
  const values = [patch.crop_x, patch.crop_y, patch.crop_w, patch.crop_h];
  const presentCount = values.filter((v) => v !== undefined).length;
  if (presentCount === 0) return false;
  if (presentCount < 4) {
    throw new ApiError("VALIDATION_ERROR", "crop_x／crop_y／crop_w／crop_h 必須一起提供", 422);
  }
  validateCropRect({
    crop_x: patch.crop_x!,
    crop_y: patch.crop_y!,
    crop_w: patch.crop_w!,
    crop_h: patch.crop_h!,
  });
  return true;
}

export function validateBoardImagesPackagePair(
  boardImages: unknown,
  boardImageLinks: unknown,
): "present" | "absent" {
  const hasImages = boardImages !== undefined;
  const hasLinks = boardImageLinks !== undefined;
  if (hasImages !== hasLinks) {
    throw new ApiError("VALIDATION_ERROR", "board_images 與 board_image_links 必須同時提供或同時省略", 422);
  }
  if (!hasImages) return "absent";
  if (!Array.isArray(boardImages) || !Array.isArray(boardImageLinks)) {
    throw new ApiError("VALIDATION_ERROR", "board_images 與 board_image_links 必須為陣列", 422);
  }
  return "present";
}

export function resolveBoardImagesForOverwrite(opts: {
  mode: "present" | "absent";
  incomingImages?: ReadonlyArray<BoardImage>;
  incomingLinks?: ReadonlyArray<BoardImageLinkSyncItem>;
  keptImages: ReadonlyArray<BoardImage>;
  keptLinks: ReadonlyArray<BoardImageLinkSyncItem>;
  importedBoardIds: ReadonlySet<string>;
  importedBoardCardKeys: ReadonlySet<string>;
  fallbackNow: () => string;
}): {
  images: BoardImage[];
  links: BoardImageLinkSyncItem[];
  imagesPruned: number;
  imageLinksPruned: number;
} {
  if (opts.mode === "present") {
    const images: BoardImage[] = [];
    const imageBoard = new Map<string, string>();
    for (const im of opts.incomingImages ?? []) {
      validateFiniteCoord(im.x, im.y);
      validatePositiveDimension(im.w, im.h);
      const crop_x = im.crop_x ?? 0;
      const crop_y = im.crop_y ?? 0;
      const crop_w = im.crop_w ?? 1;
      const crop_h = im.crop_h ?? 1;
      validateCropRect({ crop_x, crop_y, crop_w, crop_h });
      if (!opts.importedBoardIds.has(im.board_id)) {
        throw new ApiError("VALIDATION_ERROR", "備份中有白板圖片所屬的白板不存在，無法還原", 422, {
          image_id: im.id,
          board_id: im.board_id,
        });
      }
      const normalized: BoardImage = {
        id: im.id,
        board_id: im.board_id,
        media_id: im.media_id,
        x: im.x,
        y: im.y,
        w: im.w,
        h: im.h,
        crop_x,
        crop_y,
        crop_w,
        crop_h,
        created_at: im.created_at || opts.fallbackNow(),
      };
      images.push(normalized);
      imageBoard.set(normalized.id, normalized.board_id);
    }

    const links: BoardImageLinkSyncItem[] = [];
    const seenLinks = new Set<string>();
    for (const l of opts.incomingLinks ?? []) {
      const bid = imageBoard.get(l.image_id);
      if (!bid || !opts.importedBoardCardKeys.has(`${bid}:${l.card_id}`)) {
        throw new ApiError("VALIDATION_ERROR", "備份中有圖片連線的圖片或卡片不在同一塊白板上，無法還原", 422, {
          image_id: l.image_id,
          card_id: l.card_id,
        });
      }
      const key = `${l.image_id}:${l.card_id}`;
      if (seenLinks.has(key)) continue;
      seenLinks.add(key);
      links.push({
        image_id: l.image_id,
        card_id: l.card_id,
        created_at: l.created_at || opts.fallbackNow(),
      });
    }
    return { images, links, imagesPruned: 0, imageLinksPruned: 0 };
  }

  const images = opts.keptImages.filter((im) => opts.importedBoardIds.has(im.board_id));
  const imageBoard = new Map(images.map((im) => [im.id, im.board_id]));
  const links: BoardImageLinkSyncItem[] = [];
  const seenLinks = new Set<string>();
  for (const l of opts.keptLinks) {
    const bid = imageBoard.get(l.image_id);
    if (!bid || !opts.importedBoardCardKeys.has(`${bid}:${l.card_id}`)) continue;
    const key = `${l.image_id}:${l.card_id}`;
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    links.push(l);
  }
  return {
    images,
    links,
    imagesPruned: opts.keptImages.length - images.length,
    imageLinksPruned: opts.keptLinks.length - links.length,
  };
}

/**
 * 整庫覆蓋時計算仍被參照的 media_id（小寫集合）：
 * 涵蓋卡片內文、本次生效的白板圖片（封包或保留的舊本機圖片），以及文獻內文（若封包存在）。
 */
export function collectOverwriteReferencedMediaIds(opts: {
  cards?: ReadonlyArray<{ body?: string | null }>;
  boardImages?: ReadonlyArray<{ media_id: string }>;
  literatureItems?: ReadonlyArray<{ body?: string | null }>;
}): Set<string> {
  const referenced = new Set<string>();
  for (const c of opts.cards ?? []) {
    for (const id of extractMediaIds(c.body ?? "")) {
      referenced.add(id.toLowerCase());
    }
  }
  for (const im of opts.boardImages ?? []) {
    if (im.media_id) referenced.add(im.media_id.toLowerCase());
  }
  for (const lit of opts.literatureItems ?? []) {
    for (const id of extractMediaIds(lit.body ?? "")) {
      referenced.add(id.toLowerCase());
    }
  }
  return referenced;
}

export function sniffImageMimeFromBytes(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function inferMimeFromFilename(name: string): string | null {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "mp4") return "video/mp4";
  if (ext === "webm") return "video/webm";
  return null;
}

export function resolveUploadMimeFromHeader(type: string, name: string, header: Uint8Array): string {
  const trimmed = (type ?? "").trim();
  if (trimmed) return trimmed;
  return sniffImageMimeFromBytes(header) ?? inferMimeFromFilename(name ?? "") ?? "image/png";
}

export async function resolveUploadMime(file: Pick<File, "type" | "name" | "slice">): Promise<string> {
  const trimmed = (file.type ?? "").trim();
  if (trimmed) return trimmed;
  let header = new Uint8Array(0);
  try {
    const buf = await file.slice(0, 16).arrayBuffer();
    header = new Uint8Array(buf);
  } catch {
    header = new Uint8Array(0);
  }
  return resolveUploadMimeFromHeader(trimmed, file.name ?? "", header);
}
