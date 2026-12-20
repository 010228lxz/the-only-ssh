// Smoke-test a locally built installer on a disposable runner. A test key is
// created just for the loopback release and is never embedded in the app.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const [, , artifact, destination] = process.argv;
if (!artifact || (process.platform === "win32" && !destination)) {
  throw new Error("Provide the installer and, on Windows, a fresh install directory");
}
const root = mkdtempSync(join(tmpdir(), "the-only-ssh-smoke-"));
const pkg = join(root, basename(artifact).replaceAll(" ", ""));
copyFileSync(artifact, pkg);
const pem = join(root, "test-key.pem");
const { privateKey } = generateKeyPairSync("ed25519");
writeFileSync(pem, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
let pub;
try {
  const signer = ["scripts/sign-update.mjs", pem];
  pub = execFileSync(process.execPath, signer, { encoding: "utf8" }).trim();
  execFileSync(process.execPath, [...signer, "v999.0.0", pkg], {
    env: { ...process.env, THE_ONLY_SSH_UPDATE_PUBLIC_KEY: pub },
  });
} finally {
  unlinkSync(pem);
}
execFileSync("cargo", [
  "test", "--locked", "updater::tests::native_installer_smoke", "--", "--ignored", "--exact", "--nocapture",
], {
  cwd: "src-tauri", stdio: "inherit",
  env: {
    ...process.env, THE_ONLY_SSH_SMOKE_PACKAGE: pkg, THE_ONLY_SSH_SMOKE_PUBLIC: pub,
    THE_ONLY_SSH_SMOKE_DESTINATION: destination ?? "",
  },
});
console.log("Test output in " + root);
