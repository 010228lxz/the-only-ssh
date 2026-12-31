// CI and local builds check version consistency. Tagged installers must also
// carry a usable updater public key. No private signing material is needed.
import assert from "node:assert/strict";
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const cargo = read("src-tauri/Cargo.toml").split(/^\[(?!package\])/m)[0];
const entry = read("src-tauri/Cargo.lock").split("[[package]]").find(section =>
  section.includes('name = "' + pkg.name + '"'));
for (const [file, version] of Object.entries({
  "package-lock.json": lock.version,
  "package-lock.json root": lock.packages[""].version,
  "tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  "Cargo.toml": cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1],
  "Cargo.lock": entry?.match(/^version = "([^"]+)"/m)?.[1],
})) assert.equal(version, pkg.version, file + " must match package.json");

const tag = process.env.GITHUB_REF_TYPE === "tag" ? process.env.GITHUB_REF_NAME : undefined;
const key = process.env.THE_ONLY_SSH_UPDATE_PUBLIC_KEY?.trim();
if (tag) {
  assert.equal(tag, "v" + pkg.version, "Release tag must match the build");
  assert.ok(key, "Set THE_ONLY_SSH_UPDATE_PUBLIC_KEY before building tagged installers");
}
if (key) {
  const der = Buffer.from(key, "base64");
  const publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
  assert.equal(publicKey.asymmetricKeyType, "ed25519", "Expected an Ed25519 updater public key");
  assert.equal(publicKey.export({ type: "spki", format: "der" }).toString("base64"), key,
    "Expected canonical base64 SPKI for the updater key");
}
console.log("The Only SSH v" + pkg.version + (key ? " · updater key validated" : " · local build without updater key"));
