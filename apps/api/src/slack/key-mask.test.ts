import { expect, test } from "bun:test"
import type { Step } from "../agent/steps"
import { maskOf, maskReply } from "./key-mask"
import type { Reply } from "./reply"

test("hides whole values wherever they appear, and leaves short ones alone", () => {
	const mask = maskOf([
		{ name: "SHORT", value: "test" },
		{ name: "KEY", value: "sk-live-12345678\n" },
		{ name: "LONGER", value: "sk-live-12345678-extended" },
	])
	expect(mask("a test: sk-live-12345678, sk-live-12345678-extended")).toBe(
		"a test: [KEY hidden], [LONGER hidden]",
	)
	// "$&" in a name or value isn't a pattern.
	expect(maskOf([{ name: "A", value: "$&$&$&$&" }])("x$&$&$&$&y")).toBe(
		"x[A hidden]y",
	)
})

test("nothing is shown before the keys are known, and order is kept", async () => {
	const shown: string[] = []
	const reply = {
		step: (step: Step) => void shown.push(step.title),
		finish: async (text: string) => void shown.push(text),
	} as unknown as Reply
	const { promise, resolve } =
		Promise.withResolvers<(text: string) => string>()
	const masked = maskReply(reply, promise)
	const step = (title: string) =>
		masked.step({ id: title, title, status: "complete" } as Step)
	step("echo secret-value")
	const done = masked.finish("It is secret-value")
	expect(shown).toEqual([])
	resolve(maskOf([{ name: "KEY", value: "secret-value" }]))
	await done
	expect(shown).toEqual(["echo [KEY hidden]", "It is [KEY hidden]"])
})

test("the container's own command gives the bot every key's value", async () => {
	const home = (await Bun.$`mktemp -d`.text()).trim()
	try {
		await Bun.write(`${home}/.laddu/keys/ONE`, "first-value\n")
		await Bun.write(`${home}/.laddu/keys/TWO`, "second-value")
		const command = Bun.fileURLToPath(
			new URL("../../runtime/connections", import.meta.url),
		)
		const values = await Bun.$`python3 ${command} key values`
			.env({ ...Bun.env, HOME: home })
			.json()
		expect(maskOf(values)("first-value, second-value")).toBe(
			"[ONE hidden], [TWO hidden]",
		)
	} finally {
		await Bun.$`rm -rf ${home}`.quiet()
	}
})

test("streaming text masks secrets split across chunks with zero lag on normal text", async () => {
	const chunks: string[] = []
	const reply = {
		step: () => {},
		text: (delta: string) => void chunks.push(delta),
		finish: async () => {},
	} as unknown as Reply
	const masked = maskReply(
		reply,
		Promise.resolve(maskOf([{ name: "KEY", value: "secret-value" }])),
	)
	await Bun.sleep(0)
	masked.text?.("Hello world! ")
	expect(chunks).toEqual(["Hello world! "])
	masked.text?.("Here is sec")
	// "sec" is a prefix of "secret-value", so it is held back while "Here is " streams immediately.
	expect(chunks).toEqual(["Hello world! ", "Here is "])
	masked.text?.("ret-value.")
	expect(chunks).toEqual(["Hello world! ", "Here is ", "[KEY hidden]."])
})
