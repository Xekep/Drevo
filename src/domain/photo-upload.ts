import { MAX_PHOTO_BYTES, MAX_PHOTO_MIB } from "../shared/upload-limits.ts";

export function photoFileError(file: { type: string; size: number }): string {
  return /^image\/(jpeg|png|webp|gif)$/.test(file.type) &&
    file.size > 0 &&
    file.size <= MAX_PHOTO_BYTES
    ? ""
    : `Выберите JPG, PNG, WebP или GIF размером до ${MAX_PHOTO_MIB} МБ.`;
}
