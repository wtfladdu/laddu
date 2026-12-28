import { expect, test } from "bun:test"
import { bundle } from "./bundle"

test("web bundle compiles custom utilities used by pages", async () => {
	const built = await bundle()
	const cssFile = built.files.find(file => file.type.startsWith("text/css"))
	expect(cssFile).toBeDefined()
	const css = new TextDecoder().decode(
		Bun.gunzipSync(Uint8Array.fromBase64(cssFile!.gzip)),
	)
	expect(css).toContain(".masked{")
	expect(css).toContain(".no-scrollbar{scrollbar-width:none}")
	expect(css).toContain(".no-scrollbar::-webkit-scrollbar{display:none}")
})
