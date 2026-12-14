// http.js — response and config plumbing shared by every module.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP } from "./env.js";

export const readConfig = () => JSON.parse(readFileSync(join(APP, "config.json"), "utf8"));

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
