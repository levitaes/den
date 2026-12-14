// env.js — paths and ports; every knob is env-overridable so the server runs
// anywhere (container, laptop for tests) without touching the code.
import { join } from "node:path";
import { mkdirSync } from "node:fs";

export const APP = process.env.APP_DIR || "/app";
export const PUBLIC = join(APP, "public");
export const DB_PATH = process.env.DB_PATH || "/data/dashboard.db";
export const PORT = +(process.env.PORT || 3000);
export const UPLOADS = process.env.UPLOADS_DIR || "/data/uploads";
export const READING_TTL_MS = 30 * 86400000;   // reading list: archive after 30 days
export const IMG_MIMES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
export const IMG_MAX = 5 * 1024 * 1024;

mkdirSync(UPLOADS, { recursive: true });
