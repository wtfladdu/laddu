/**
 * Builds laddu.wtf into dist/: runs Astro static build (which copies public/ assets like og.png,
 * robots.txt, favicon.ico, and logo/), then adds the CLI's install.sh so
 * `curl -fsSL https://laddu.wtf/install.sh | sh` works on Vercel. `/i` is the same script under a
 * name short enough to type.
 */
const root = Bun.fileURLToPath(new URL("./", import.meta.url))
const dist = `${root}dist`

await Bun.$`astro build`.cwd(root)
const script = Bun.file(`${root}../cli/install.sh`)
await Bun.write(`${dist}/install.sh`, script)
await Bun.write(`${dist}/i`, script)

console.log(`Built laddu.wtf with Astro + Bun ${Bun.version} in ${dist}`)
