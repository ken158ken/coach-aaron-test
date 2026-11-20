/**
 * W6 對照案例共用的小圖(PNG,sharp 產生;每張內容不同 → 新檔依內容配對時不會混淆)與檔案樹種子路徑。
 * 種子檔在 dev/fixtures/media/,參考資料在 dev/fixtures/36-w6-storage.sql。
 */
export const PNG_A = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWOIVF8JQQxYWACZ7QpybHnIYwAAAABJRU5ErkJggg==";
export const PNG_B = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWOoa7oHRww4OQCwohZpAPtC3QAAAABJRU5ErkJggg==";
export const PNG_C = "iVBORw0KGgoAAAANSUhEUgAAAAUAAAADCAIAAADUVFKvAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWNYfFcYGTEQ4AMAP3YXnjryuFsAAAAASUVORK5CYII=";
export const PNG_D = "iVBORw0KGgoAAAANSUhEUgAAAAYAAAADCAIAAAA/Y+msAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWM4YeGBhhiIEgIAmp8XEQcm7icAAAAASUVORK5CYII=";

export const png = (field: string, b64: string, filename = "a.png") => ({ field, filename, contentType: "image/png", data: { base64: b64 } });
export const dataUrl = (b64: string) => `data:image/png;base64,${b64}`;

/** 種子裡的 temp 檔(檔名的時間戳 1700000000000 不是「這次執行」→ 不會被正規化) */
export const SEED = {
  courseTempCover: "course-images/temp/cover_1700000000000_crs001.webp",
  courseTempContent: "course-images/temp/content_1700000000000_crs002.webp",
  articleTempCover: "article-images/temp/cover_1700000000000_art001.webp",
  articleTempContent: "article-images/temp/content_1700000000000_art002.webp",
  lessonTemp: "lesson-thumbnails/temp/thumb_1700000000000_lsn001.webp",
  contentTemp: "content-images/temp/photo_1700000000000_cnt001.webp",
  videoTemp1: "thumbnails/temp_1700000000001_vid001.webp",
  videoTemp2: "thumbnails/temp_1700000000002_vid002.webp",
} as const;
