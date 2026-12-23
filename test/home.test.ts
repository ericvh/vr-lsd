import test from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { get } from "node:https";
import type { AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../server/app.ts";
import { homeName, isNear, keptCertificate, keptPasscode } from "../server/home.ts";

async function folder(t: test.TestContext) {
  const at = path.join(await mkdtemp(path.join(tmpdir(), "vr-lsd-home-")), "kept");
  t.after(() => rm(path.dirname(at), { recursive: true }));
  return at;
}

test("the key and certificate stay the same between starts, in private files", async (t) => {
  const at = await folder(t);
  const key = await keptPasscode(at);
  assert.match(key, /^[a-z2-9]{14}$/);
  assert.equal(await keptPasscode(at), key);
  const first = await keptCertificate("mac.local", at);
  const second = await keptCertificate("mac.local", at);
  assert.deepEqual([first.isNew, second.isNew, second.cert], [true, false, first.cert]);
  if (process.platform !== "win32") {
    for (const file of await readdir(at)) assert.equal((await stat(path.join(at, file))).mode & 0o077, 0, file);
  }
  const renamed = await keptCertificate("other.local", at);
  assert.ok(renamed.isNew);
  assert.notEqual(renamed.cert, first.cert);
});

test("a chosen name is remembered, so an update does not change the address", async (t) => {
  const at = await folder(t);
  assert.match(await homeName(at), /\.local$/);
  process.env.BLENDER_ADDRESS = "Mac.home";
  t.after(() => delete process.env.BLENDER_ADDRESS);
  assert.equal(await homeName(at), "mac.home");
  delete process.env.BLENDER_ADDRESS;
  assert.equal(await homeName(at), "mac.home");
});

test("the certificate meets Apple's rules, and the root's own key is not kept", async (t) => {
  const at = await folder(t);
  const { cert, key, file } = await keptCertificate("mac.local", at);
  const leaf = new X509Certificate(cert);
  const root = new X509Certificate(await readFile(file));
  assert.equal(leaf.subjectAltName, "DNS:mac.local");
  assert.deepEqual(leaf.keyUsage, ["1.3.6.1.5.5.7.3.1"]); // for servers
  assert.ok(leaf.validToDate.getTime() - leaf.validFromDate.getTime() <= 825 * 86_400_000);
  assert.ok(root.ca && !leaf.ca && leaf.checkIssued(root) && leaf.verify(root.publicKey));

  const stored = await readFile(path.join(at, "certificate.json"), "utf8");
  assert.equal(stored.match(/BEGIN PRIVATE KEY/g)?.length, 1);
  assert.ok(leaf.checkPrivateKey(createPrivateKey(key)));
});

test("a device that trusts the root connects over https, and one from elsewhere is cut off", async (t) => {
  const secure = await keptCertificate("127.0.0.1", await folder(t));
  const ca = new X509Certificate(await readFile(secure.file)).toString();
  let near = true;
  const app = createApp(null, "secret", { make: async () => Buffer.from("") }, { secure, admit: () => near });
  await new Promise<void>((ok) => app.listen(0, "127.0.0.1", ok));
  t.after(() => app.close());
  const ask = (trusted: boolean) =>
    new Promise<number | undefined>((ok, no) => {
      const { port } = app.address() as AddressInfo;
      get({ host: "127.0.0.1", port, path: "/api/model", headers: { "x-passcode": "secret" }, agent: false, ...(trusted && { ca }) }, (res) => ok(res.resume().statusCode)).on("error", no);
    });
  assert.equal(await ask(true), 200);
  await assert.rejects(ask(false), /certificate/);
  near = false;
  await assert.rejects(ask(true), /disconnected|ECONNRESET|hang up/);
});

test("only devices on the same network are near", () => {
  const at = (address: string, cidr: string, family: "IPv4" | "IPv6") => ({ address, cidr, family, netmask: "", mac: "", internal: false, scopeid: 0 }) as never;
  const home = {
    lo: [at("127.0.0.1", "127.0.0.1/8", "IPv4"), at("::1", "::1/128", "IPv6")],
    en0: [at("192.168.1.5", "192.168.1.5/24", "IPv4"), at("fe80::1", "fe80::1/64", "IPv6"), at("2001:db8:1::5", "2001:db8:1::5/64", "IPv6")],
  };
  for (const yes of ["127.0.0.1", "::1", "192.168.1.77", "::ffff:192.168.1.77", "fe80::abcd%en0", "2001:db8:1::99"]) assert.ok(isNear(yes, home), yes);
  for (const no of ["192.168.2.77", "8.8.8.8", "::ffff:8.8.8.8", "2001:db8:2::99", "", undefined]) assert.ok(!isNear(no, home), String(no));
  assert.ok(networkInterfaces() && isNear("127.0.0.1"));
});
