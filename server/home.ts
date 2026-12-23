// What a server needs to be reached directly by headsets at home: a name that stays the same,
// a certificate for that name, a key that is kept between starts, and a check on who is near.
import "reflect-metadata"; // the certificate library needs it to be loaded first
import * as x509 from "@peculiar/x509";
import { execFile } from "node:child_process";
import { randomInt, X509Certificate } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { BlockList, isIP } from "node:net";
import { homedir, hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

export const HOME_FOLDER = path.join(homedir(), ".vr-lsd");
const DAY = 86_400_000;
/** Apple devices refuse certificates that last longer than 825 days. */
const LASTS = 820 * DAY;
const RENEW_BEFORE = 14 * DAY;

export async function keep(file: string, text: string | Uint8Array) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.new`, text, { mode: 0o600 });
  await chmod(`${file}.new`, 0o600);
  await rename(`${file}.new`, file);
}
export const kept = (file: string) =>
  readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });

/** The name other devices at home can find this computer by. One that you choose is remembered. */
export async function homeName(folder = HOME_FOLDER): Promise<string> {
  const file = path.join(folder, "address");
  const chosen = process.env.BLENDER_ADDRESS?.trim().toLowerCase();
  if (chosen) await keep(file, chosen);
  const known = chosen || (await kept(file)).trim();
  if (known) return known;
  let name = hostname().split(".")[0]!;
  if (process.platform === "darwin") {
    // The network can lend a Mac another host name, but this one stays.
    name = await promisify(execFile)("/usr/sbin/scutil", ["--get", "LocalHostName"]).then((r) => r.stdout.trim() || name, () => name);
  }
  return `${name.toLowerCase()}.local`;
}

/** Easy to type in a headset: no capitals, and nothing that looks like something else. */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
export async function keptPasscode(folder = HOME_FOLDER): Promise<string> {
  const file = path.join(folder, "key");
  let passcode = (await kept(file)).trim();
  if (!passcode) {
    passcode = Array.from({ length: 14 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
    await keep(file, passcode);
  }
  return passcode;
}

export interface Certificate {
  key: string;
  cert: string;
  /** The file that a headset has to trust, once. A certificate for a public name needs none. */
  file?: string;
  isNew?: boolean;
}

/** The certificate for this name, made on the first start and used again until it runs out. */
export async function keptCertificate(name: string, folder = HOME_FOLDER): Promise<Certificate & { file: string }> {
  const store = path.join(folder, "certificate.json");
  const file = path.join(folder, "trust-this-computer.cer");
  try {
    const { key, cert, root } = JSON.parse(await kept(store)) as Record<string, string>;
    const old = new X509Certificate(cert!);
    const fits = isIP(name) ? old.checkIP(name) : old.checkHost(name);
    if (key && root && fits && old.validToDate.getTime() > Date.now() + RENEW_BEFORE) {
      await keep(file, new X509Certificate(root).raw);
      return { key, cert: cert!, file, isNew: false };
    }
  } catch {
    // There is none yet, or it cannot be read.
  }
  const made = await makeCertificate(name);
  await keep(store, JSON.stringify(made));
  await keep(file, new X509Certificate(made.root).raw);
  return { key: made.key, cert: made.cert, file, isNew: true };
}

/**
 * Makes a root for the headset to trust and one certificate signed by it. The root's private key
 * is never saved or returned, so nobody can use the trusted root to pose as any other site.
 */
async function makeCertificate(name: string) {
  const kind = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
  const make = () => crypto.subtle.generateKey(kind, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
  const [rootKeys, keys] = await Promise.all([make(), make()]);
  const notBefore = new Date(Date.now() - DAY);
  const notAfter = new Date(notBefore.getTime() + LASTS);
  const root = await x509.X509CertificateGenerator.createSelfSigned({
    name: [{ CN: [`Blender on ${name} (${new Date().toISOString().slice(0, 10)})`] }],
    notBefore,
    notAfter,
    signingAlgorithm: kind,
    keys: rootKeys,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign, true),
      await x509.SubjectKeyIdentifierExtension.create(rootKeys.publicKey),
    ],
  });
  const leaf = await x509.X509CertificateGenerator.create({
    subject: [{ CN: [name] }],
    issuer: root.subject,
    notBefore,
    notAfter,
    signingAlgorithm: kind,
    publicKey: keys.publicKey,
    signingKey: rootKeys.privateKey,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([{ type: isIP(name) ? "ip" : "dns", value: name }]),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      await x509.AuthorityKeyIdentifierExtension.create(rootKeys.publicKey),
    ],
  });
  const key = x509.PemConverter.encode(await crypto.subtle.exportKey("pkcs8", keys.privateKey), "PRIVATE KEY");
  return { key, cert: leaf.toString("pem"), root: root.toString("pem") };
}

/** Whether an address is this computer or on a network that it is directly part of. */
export function isNear(address: string | undefined, networks = networkInterfaces()): boolean {
  if (!address) return false;
  const plain = address.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, "");
  const near = new BlockList();
  for (const { cidr, family } of Object.values(networks).flatMap((n) => n ?? [])) {
    if (!cidr) continue;
    const [net, bits] = cidr.split("/") as [string, string];
    near.addSubnet(net.replace(/%.*$/, ""), Number(bits), family === "IPv6" ? "ipv6" : "ipv4");
  }
  return isIP(plain) > 0 && near.check(plain, isIP(plain) === 6 ? "ipv6" : "ipv4");
}
