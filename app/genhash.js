// usage: docker exec dashboard bun /app/genhash.js <password>
// prints a {salt, hash} JSON entry to paste into config.json -> users.<username>
import { scryptSync, randomBytes } from "node:crypto";
const password = process.argv[2];
if (!password) { console.error("usage: genhash.js <password>"); process.exit(1); }
const salt = randomBytes(16).toString("hex");
const hash = scryptSync(password, Buffer.from(salt, "hex"), 64).toString("hex");
console.log(JSON.stringify({ salt, hash }));
