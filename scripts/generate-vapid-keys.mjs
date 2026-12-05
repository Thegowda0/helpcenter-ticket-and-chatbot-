import { createECDH } from "node:crypto";
const ecdh=createECDH("prime256v1");
ecdh.generateKeys();
const b64=value=>value.toString("base64url");
process.stdout.write("WEB_PUSH_VAPID_PUBLIC_KEY="+b64(ecdh.getPublicKey())+"\n");
process.stdout.write("WEB_PUSH_VAPID_PRIVATE_KEY="+b64(ecdh.getPrivateKey())+"\n");
