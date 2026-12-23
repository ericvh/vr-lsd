import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { keptCertificate } from "../server/home.ts";
import { checkName, freeService, homeAddress, isOnTailscale, publicCertificate, publicName, renew, savePublicName, saveToken, secretsFile, tailscaleAddress, tellAddress, withoutSecrets } from "../server/public-name.ts";

async function folder(t: test.TestContext) {
  const at = await mkdtemp(path.join(tmpdir(), "vr-lsd-name-"));
  t.after(() => rm(at, { recursive: true }));
  return at;
}

test("only full public names are taken", () => {
  assert.equal(checkName(" V.FreeMyIP.com "), "v.freemyip.com");
  for (const bad of ["v", "mac.local", "mac.home", "a b.com", "-a.com", "v.com/x", "https://v.com", "192.168.1.2", ""]) assert.throws(() => checkName(bad), /full public name/, bad);
  assert.equal(freeService("v.freemyip.com"), "freemyip");
  assert.equal(freeService("v.duckdns.org"), "duckdns");
  assert.equal(freeService("v.example.com"), undefined);
});

test("the free service hears a new address once, and the token stays private", async (t) => {
  const at = await folder(t);
  await savePublicName({ name: "v.freemyip.com", dns: "freemyip" }, at);
  await saveToken("freemyip", "abc123secret\n", at);
  if (process.platform !== "win32") assert.equal((await stat(secretsFile(at))).mode & 0o077, 0);
  await saveToken("cloudflare", "cf_secret-1", await folder(t));
  await assert.rejects(saveToken("freemyip", "two words", at), /look like a token/);
  const sent: URL[] = [];
  const send = async (url: string) => (sent.push(new URL(url)), "OK\nIP changed");
  assert.equal(await tellAddress(at, send, "192.168.1.5"), "192.168.1.5");
  await tellAddress(at, send, "192.168.1.5");
  await tellAddress(at, send, "192.168.1.6");
  assert.deepEqual(sent.map((u) => u.searchParams.get("myip")), ["192.168.1.5", "192.168.1.6"]);
  assert.deepEqual([sent[0]!.host, sent[0]!.searchParams.get("domain"), sent[0]!.searchParams.get("token")], ["freemyip.com", "v.freemyip.com", "abc123secret"]);
  await savePublicName({ ...(await publicName(at))!, told: Date.now() - 31 * 86_400_000 }, at);
  await tellAddress(at, send, "192.168.1.6");
  assert.equal(sent.length, 3, "the name is lost if it is not used for a year");
  const refused = tellAddress(at, async () => "ERROR for token abc123secret", "192.168.1.7");
  await assert.rejects(refused, (error: Error) => /did not accept/.test(error.message) && !error.message.includes("abc123"));
  assert.equal((await publicName(at))!.ip, "192.168.1.6");
  assert.equal(await withoutSecrets("x?token=abc123secret&y", at), "x?token=[hidden]&y");
});

test("the home address is not that of a VPN or a virtual machine", () => {
  const at = (address: string, bits = 24, family = "IPv4") => [{ address, cidr: `${address}/${bits}`, family, internal: false }] as never;
  const networks = { utun4: at("10.9.0.2"), bridge100: at("192.168.64.1"), en5: at("8.8.4.4"), en0: at("192.168.2.164"), en8: at("192.168.2.132") };
  assert.equal(homeAddress(networks), "192.168.2.164");
  assert.equal(homeAddress(networks, "192.168.2.132"), "192.168.2.132");
  assert.equal(homeAddress(networks, "10.9.0.2"), "192.168.2.164");
  assert.equal(homeAddress({ en0: at("10.0.0.7", 32) }), null);
});

test("Tailscale devices count only when this computer is in a Tailscale network", async (t) => {
  const at = (address: string) => [{ address, cidr: `${address}/32`, family: "IPv4", internal: false }] as never;
  const inside = { utun6: at("100.64.0.3"), en0: at("192.168.2.164") };
  const outside = { utun4: at("10.9.0.2"), en0: at("100.70.1.1") }; // an internet provider's address, and another VPN
  assert.equal(tailscaleAddress(inside), "100.64.0.3");
  assert.equal(tailscaleAddress(outside), null);
  for (const yes of ["100.64.0.9", "::ffff:100.127.1.2", "fd7a:115c:a1e0::9"]) {
    assert.ok(isOnTailscale(yes, inside), yes);
    assert.ok(!isOnTailscale(yes, outside), yes);
  }
  for (const no of ["100.128.0.1", "8.8.8.8", "fd00::1", "", undefined]) assert.ok(!isOnTailscale(no, inside), String(no));
  const folderAt = await folder(t);
  await savePublicName({ name: "v.freemyip.com", dns: "freemyip", tailscale: true }, folderAt);
  await saveToken("freemyip", "abc123secret", folderAt);
  assert.equal(await tellAddress(folderAt, async () => assert.fail("nothing is sent"), "192.168.1.5"), null);
});

test("lego gets what it needs and nothing more, and its complaints hide the token", { skip: process.platform === "win32" }, async (t) => {
  const at = await folder(t);
  await savePublicName({ name: "v.freemyip.com", dns: "freemyip" }, at);
  await saveToken("freemyip", "abc123secret", at);
  const lego = path.join(at, "lego.sh");
  await writeFile(lego, `#!/bin/sh\necho "$@ key=\${ANTHROPIC_API_KEY-none}" > "${at}/called"\n[ -f "${at}/fail" ] && { echo "Get https://x?token=abc123secret failed" >&2; exit 1; }\nexit 0\n`);
  await chmod(lego, 0o755);
  process.env.ANTHROPIC_API_KEY = "sk-private";
  t.after(() => delete process.env.ANTHROPIC_API_KEY);
  await renew(lego, at);
  const called = await readFile(path.join(at, "called"), "utf8");
  assert.match(called, /--dns freemyip --domains v\.freemyip\.com key=none/);
  assert.doesNotMatch(called, /abc123/);
  await writeFile(path.join(at, "fail"), "");
  await assert.rejects(renew(lego, at), (error: Error) => /\[hidden\] failed/.test(error.message) && !error.message.includes("abc123"));
});

test("a certificate counts only for its own name", async (t) => {
  const at = await folder(t);
  assert.equal(await publicCertificate("v.example.com", at), null);
  const made = await keptCertificate("v.example.com", at);
  const store = path.join(at, "lego", "certificates");
  await mkdir(store, { recursive: true });
  for (const name of ["v.example.com", "w.example.com"]) {
    await writeFile(path.join(store, `${name}.crt`), made.cert);
    await writeFile(path.join(store, `${name}.key`), made.key);
  }
  assert.equal((await publicCertificate("v.example.com", at))?.cert, made.cert);
  assert.equal(await publicCertificate("w.example.com", at), null);
});
