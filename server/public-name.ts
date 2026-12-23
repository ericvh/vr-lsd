// A public name for a Blender server at home, with a certificate that every device already trusts.
// The name points to the computer's address on the home network, so nothing is open to the internet.
// lego (https://go-acme.github.io/lego/) gets the certificate from Let's Encrypt, which only looks at a DNS record.
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { X509Certificate } from "node:crypto";
import { access, constants } from "node:fs/promises";
import { BlockList, isIP, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { HOME_FOLDER, keep, kept, type Certificate } from "./home.ts";

const DAY = 86_400_000;
const LEGO_LIMIT = 20 * 60_000; // it waits for the DNS record, and at a random moment when it renews

/** Free names that take their address from a request. For any other DNS service, you set the address yourself. */
const FREE: Record<string, { ending: string; token: string; url: (name: string, token: string, ip: string) => string }> = {
  freemyip: {
    ending: ".freemyip.com",
    token: "FREEMYIP_TOKEN",
    url: (name, token, ip) => `https://freemyip.com/update?${new URLSearchParams({ token, domain: name, myip: ip, verbose: "yes" })}`,
  },
  duckdns: {
    ending: ".duckdns.org",
    token: "DUCKDNS_TOKEN",
    url: (name, token, ip) => `https://www.duckdns.org/update?${new URLSearchParams({ domains: name.replace(/\.duckdns\.org$/, ""), token, ip })}`,
  },
};

/** The services that need only one token, by what lego calls it. */
const TOKENS: Record<string, string> = { ...Object.fromEntries(Object.entries(FREE).map(([dns, { token }]) => [dns, token])), cloudflare: "CF_DNS_API_TOKEN" };
export const takesToken = (dns: string) => dns in TOKENS;

export interface PublicName {
  name: string;
  /** The DNS service, by the code that lego gives it. */
  dns: string;
  /** The address that the free service was last told, and when. */
  ip?: string;
  told?: number;
  /** The name leads to this computer only inside a Tailscale or Headscale network, which has its own DNS record for it. */
  tailscale?: boolean;
}

const settingsFile = (folder: string) => path.join(folder, "public-name.json");
/** What lego needs to change the DNS record, as NAME=value lines. */
export const secretsFile = (folder = HOME_FOLDER) => path.join(folder, "dns.env");
const legoFolder = (folder: string) => path.join(folder, "lego");

export async function publicName(folder = HOME_FOLDER): Promise<PublicName | null> {
  const text = await kept(settingsFile(folder));
  return text ? (JSON.parse(text) as PublicName) : null;
}
export const savePublicName = (value: PublicName, folder = HOME_FOLDER) => keep(settingsFile(folder), JSON.stringify(value));

export const freeService = (name: string) => Object.keys(FREE).find((dns) => name.endsWith(FREE[dns]!.ending));

export function checkName(name: string): string {
  const clean = name.trim().toLowerCase();
  if (clean.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(clean) || /\.(local|home|lan|internal|localhost)$/.test(clean)) {
    throw new Error("That has to be a full public name, such as my-blender.freemyip.com.");
  }
  return clean;
}

export async function saveToken(dns: string, token: string, folder = HOME_FOLDER) {
  const clean = token.trim();
  if (!/^[\w.-]{6,200}$/.test(clean)) throw new Error("That does not look like a token.");
  await keep(secretsFile(folder), `${TOKENS[dns]!}=${clean}\n`);
}
async function token(dns: string, folder: string): Promise<string> {
  const line = (await kept(secretsFile(folder))).split("\n").find((l) => l.startsWith(`${TOKENS[dns]!}=`));
  if (!line) throw new Error(`There is no token in ${secretsFile(folder)}.`);
  return line.slice(line.indexOf("=") + 1).trim();
}
/** Takes every secret out of a text before it is shown or logged. */
export async function withoutSecrets(text: string, folder = HOME_FOLDER): Promise<string> {
  const secrets = (await kept(secretsFile(folder))).split("\n").map((l) => l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, ""));
  return secrets.filter((s) => s.length > 5).reduce((t, s) => t.replaceAll(s, "[hidden]").replaceAll(encodeURIComponent(s), "[hidden]"), text);
}

const HOME_NETWORKS = new BlockList();
HOME_NETWORKS.addSubnet("10.0.0.0", 8);
HOME_NETWORKS.addSubnet("172.16.0.0", 12);
HOME_NETWORKS.addSubnet("192.168.0.0", 16);

/** This computer's address on the home network, leaving out VPNs and virtual machines. */
export function homeAddress(networks = networkInterfaces(), preferred = ""): string | null {
  const found = Object.entries(networks)
    .filter(([name]) => !/^(utun|tun|tap|wg|tailscale|ppp|bridge|br-|virbr|vmnet|vEthernet|docker|veth|awdl|llw)/i.test(name))
    .flatMap(([, all]) => all ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal && !a.cidr?.endsWith("/32") && HOME_NETWORKS.check(a.address))
    .map((a) => a.address);
  return found.includes(preferred) ? preferred : (found[0] ?? null);
}
const TAILSCALE = new BlockList();
TAILSCALE.addSubnet("100.64.0.0", 10);
TAILSCALE.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

/** This computer's own address in its Tailscale network. Some internet providers use the same range, so only a VPN counts. */
export function tailscaleAddress(networks = networkInterfaces()): string | null {
  const own = Object.entries(networks)
    .filter(([name]) => /^(utun|tun|tailscale)/i.test(name))
    .flatMap(([, all]) => all ?? [])
    .find((a) => a.family === "IPv4" && TAILSCALE.check(a.address));
  return own?.address ?? null;
}
/** Whether an address is a device in the Tailscale network that this computer is part of. */
export function isOnTailscale(address: string | undefined, networks = networkInterfaces()): boolean {
  const plain = address?.replace(/^::ffff:(?=\d+\.)/i, "") ?? "";
  return isIP(plain) > 0 && TAILSCALE.check(plain, isIP(plain) === 6 ? "ipv6" : "ipv4") && tailscaleAddress(networks) !== null;
}
/** The address that outgoing connections use. Nothing is sent. */
const outgoing = () =>
  new Promise<string>((done) => {
    const socket = createSocket("udp4");
    const end = (address: string) => (socket.close(), done(address));
    socket.on("error", () => end(""));
    socket.connect(53, "1.1.1.1", () => end(socket.address().address));
  });

/** Tells a free service this computer's address, when it changed or was last told a month ago. */
export async function tellAddress(folder = HOME_FOLDER, send: (url: string) => Promise<string> = fetchText, address?: string): Promise<string | null> {
  const known = await publicName(folder);
  if (!known || !FREE[known.dns] || known.tailscale) return null;
  const ip = address ?? homeAddress(networkInterfaces(), await outgoing());
  if (!ip || !isIPv4(ip)) return null; // no network just now
  if (known.ip === ip && Date.now() - (known.told ?? 0) < 30 * DAY) return ip;
  const answer = (await send(FREE[known.dns]!.url(known.name, await token(known.dns, folder), ip))).trim();
  if (!answer.startsWith("OK")) throw new Error(await withoutSecrets(`${known.dns} did not accept the address ${ip}: ${answer.slice(0, 200)}`, folder));
  await savePublicName({ ...known, ip, told: Date.now() }, folder);
  return ip;
}
const fetchText = (url: string) =>
  fetch(url, { signal: AbortSignal.timeout(30_000) }).then(
    (r) => r.text(),
    () => {
      throw new Error("The DNS service cannot be reached."); // the original could hold the token
    },
  );

export async function findLego(): Promise<string | null> {
  const onPath = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, process.platform === "win32" ? "lego.exe" : "lego"));
  for (const place of process.env.LEGO ? [process.env.LEGO] : [...onPath, "/opt/homebrew/bin/lego", "/usr/local/bin/lego"]) {
    if (await access(place, constants.X_OK).then(() => true, () => false)) return place;
  }
  return null;
}

/** Gets the certificate, or renews it when it is due. lego decides when that is. */
export async function renew(lego: string, folder = HOME_FOLDER): Promise<void> {
  const known = await publicName(folder);
  if (!known) return;
  const { PATH, HOME, SystemRoot, USERPROFILE, TMPDIR, TEMP } = process.env;
  const settings = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith("LEGO_")));
  await new Promise<void>((ok, no) => {
    execFile(
      lego,
      ["run", "--accept-tos", "--path", legoFolder(folder), "--env-file", secretsFile(folder), "--dns", known.dns, "--domains", known.name],
      {
        // A home router may hide the record or remember an old answer, so a public server is asked.
        env: { PATH, HOME, SystemRoot, USERPROFILE, TMPDIR, TEMP, FREEMYIP_PROPAGATION_TIMEOUT: "300", DUCKDNS_PROPAGATION_TIMEOUT: "300", LEGO_DNS_RESOLVERS: "1.1.1.1:53", LEGO_LOG_FORMAT: "text", ...settings },
        timeout: LEGO_LIMIT,
        maxBuffer: 10_000_000,
      },
      (error, out, complaints) => {
        if (!error) return ok();
        withoutSecrets(`${out}\n${complaints}`.trim().split("\n").slice(-6).join("\n"), folder).then((said) => no(new Error(`lego could not get the certificate:\n${said}`)), no);
      },
    );
  });
}

/** The certificate as it is now, or null if there is none that still works for this name. */
export async function publicCertificate(name: string, folder = HOME_FOLDER): Promise<Certificate | null> {
  const at = (ending: string) => kept(path.join(legoFolder(folder), "certificates", `${name}.${ending}`));
  const [key, cert] = await Promise.all([at("key"), at("crt")]);
  if (!key || !cert) return null;
  const first = new X509Certificate(cert);
  return first.checkHost(name) && first.validToDate.getTime() > Date.now() ? { key, cert } : null;
}

const minutes = (n: number) => n * 60_000;
/** Keeps the address and the certificate up to date for as long as the server runs. */
export function keepUpToDate(name: string, current: Certificate, use: (certificate: Certificate) => void, log: (line: string) => void) {
  let cert = current.cert;
  let said = "";
  const quietly = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      const line = error instanceof Error ? error.message : String(error);
      if (line !== said) log((said = line)); // the same trouble is reported once
    }
  };
  const address = () => quietly(() => tellAddress());
  const certificate = () =>
    quietly(async () => {
      const lego = await findLego();
      if (!lego) throw new Error("lego is gone, so the certificate cannot be renewed. On a Mac: brew install lego");
      await renew(lego);
      const next = await publicCertificate(name);
      if (!next || next.cert === cert) return;
      cert = next.cert;
      use(next);
      log(`The certificate for ${name} is renewed.`);
    });
  void address();
  setInterval(address, minutes(5)).unref();
  // Not right away, so that a server that keeps restarting does not keep asking.
  setTimeout(certificate, minutes(10)).unref();
  setInterval(certificate, minutes(12 * 60)).unref();
}
