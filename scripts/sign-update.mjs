// Run offline with an Ed25519 private key kept outside the checkout.
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { createReadStream, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const [, , keyPath, tag, ...files] = process.argv;
if (!keyPath || (tag && (!/^v\d+\.\d+\.\d+$/.test(tag) || !files.length))) {
  throw new Error("Usage: node scripts/sign-update.mjs PRIVATE_KEY.pem [vX.Y.Z INSTALLER ...]");
}
const key = createPrivateKey({
  key: readFileSync(keyPath),
  passphrase: process.env.THE_ONLY_SSH_KEY_PASSPHRASE,
});
if (key.asymmetricKeyType !== "ed25519") throw new Error("An Ed25519 key is required");
const publicKey = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
if (!tag) {
  console.log(publicKey);
} else {
  if (publicKey !== process.env.THE_ONLY_SSH_UPDATE_PUBLIC_KEY) {
    throw new Error("The key does not match THE_ONLY_SSH_UPDATE_PUBLIC_KEY");
  }
  for (const path of files) {
    const name = basename(path);
    if (!/^[\w.+-]+(?:-setup\.exe|\.dmg)$/i.test(name)) throw new Error("Expected an NSIS installer or DMG");
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    const message = `The Only SSH update v1\n${tag}\n${name}\n${hash.digest("hex")}\n`;
    const signature = sign(null, Buffer.from(message), key);
    writeFileSync(path + ".sig", signature.toString("base64") + "\n");
    console.log(`Signed ${name} for ${tag}`);
  }
}
