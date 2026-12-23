// Sets up a public name for the Blender server: npm run blender:name -- my-blender.freemyip.com
import { lookup, Resolver } from "node:dns/promises";
import { createInterface } from "node:readline/promises";
import { keep, kept, HOME_FOLDER } from "./home.ts";
import { checkName, findLego, freeService, publicCertificate, publicName, renew, savePublicName, saveToken, secretsFile, tailscaleAddress, takesToken, tellAddress } from "./public-name.ts";
import path from "node:path";

const args = process.argv.slice(2);
const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const stop = (message: string): never => {
  console.error(message);
  process.exit(1);
};

/** Reads a line without showing it. From a file or a pipe it reads all there is. */
async function secret(question: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    let text = "";
    for await (const chunk of stdin.setEncoding("utf8")) text += chunk;
    return text;
  }
  stdout.write(question);
  stdin.setRawMode(true).setEncoding("utf8").resume();
  return new Promise((done) => {
    let text = "";
    stdin.on("data", (typed: string) => {
      for (const c of typed) {
        if (c === "\u0003") stop("\nStopped.");
        else if (c === "\r" || c === "\n") {
          stdin.setRawMode(false).pause();
          stdout.write("\n");
          return done(text);
        } else if (c === "\u007f" || c === "\b") text = text.slice(0, -1);
        else if (c >= " ") text += c;
      }
    });
  });
}

try {
  const given = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--dns");
  if (!given) stop("Add the name: npm run blender:name -- my-blender.freemyip.com");
  const name = checkName(given!);
  const free = freeService(name);
  const dns = free ?? option("--dns") ?? stop("Add the service that runs its DNS, by its code from https://go-acme.github.io/lego/dns/ : --dns cloudflare");
  /** Other devices find the name through Tailscale or Headscale, so public DNS never learns the address. */
  const tailscale = args.includes("--tailscale");
  const inside = tailscale ? (tailscaleAddress() ?? stop("This computer is not connected to Tailscale just now.")) : null;
  const lego = (await findLego()) ?? stop("This needs lego 5 or later. On a Mac: brew install lego. Elsewhere: https://github.com/go-acme/lego/releases");

  const before = await publicName();
  if (takesToken(dns)) {
    if (before?.name !== name || before.dns !== dns || !(await kept(secretsFile())) || args.includes("--new-token")) await saveToken(dns, await secret(`${free ? "Token" : "Cloudflare API token"} for ${name} (it stays hidden): `));
  } else if (!(await kept(secretsFile()))) {
    stop(`Put what https://go-acme.github.io/lego/dns/${dns} asks for in ${secretsFile()}, as NAME=value lines, and make the file private (chmod 600).`);
  }
  if (!args.includes("--accept-terms")) {
    if (!process.stdin.isTTY) stop("Read the terms at https://letsencrypt.org/repository/ and add --accept-terms if you agree.");
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await ask.question("Do you agree to the Let's Encrypt terms, at https://letsencrypt.org/repository/ ? (y/n) ");
    ask.close();
    if (!/^y/i.test(answer)) stop("Nothing was requested.");
  }
  await savePublicName({ ...(before?.name === name ? before : {}), name, dns, tailscale });

  if (free && !tailscale) {
    // Always told again here, because someone may have pointed the name elsewhere.
    await savePublicName({ name, dns });
    const ip = (await tellAddress()) ?? stop("This computer has no address on a home network just now.");
    console.log(`${name} should point to ${ip}. Checking…`);
    const outside = new Resolver({ timeout: 5000, tries: 2 });
    outside.setServers(["1.1.1.1"]);
    let seen: string[] = [];
    for (let i = 0; i < 24 && !seen.includes(ip!); i++) {
      if (i) await new Promise((ok) => setTimeout(ok, 5000));
      seen = await outside.resolve4(name).catch(() => []);
    }
    if (!seen.includes(ip!)) stop(`${name} points to ${seen.join(", ") || "nothing"} and not to ${ip}. The service may not allow home addresses.`);
    const here = await lookup(name, { family: 4 }).then((r) => r.address, () => "nothing");
    if (here !== ip) console.log(`Careful: on this network the name leads to ${here}. The router may hide names that point to home addresses, or remember an old answer.`);
  }

  console.log("Asking Let's Encrypt for the certificate. This can take a few minutes…");
  await renew(lego!);
  if (!(await publicCertificate(name))) stop("There is still no certificate for this name.");
  await keep(path.join(HOME_FOLDER, "address"), name);
  if (inside) {
    const seen = await lookup(name, { family: 4 }).then((r) => r.address, () => "nothing");
    if (seen !== inside) console.log(`The name still needs a DNS record: ${name}, type A, ${inside}. For a free name, add it to your Tailscale or Headscale network. Just now the name leads to ${seen} here.`);
  }
  console.log(`Done. No device has to install anything for ${name}.\nNow start the server again: npm run blender, or npm run blender -- --at-login on a Mac.`);
  process.exit(0);
} catch (error) {
  stop(error instanceof Error ? error.message : String(error));
}
