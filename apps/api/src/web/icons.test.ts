import { expect, test } from "bun:test"
import { iconIn, logosIn, isPublic, serviceNames, siteHost } from "./icons"

test("a key's name gives its service, the most exact name first", () => {
	expect(serviceNames("CLAY_API_KEY")).toEqual(["clay"])
	expect(serviceNames("GITHUB_WORK_TOKEN")).toEqual(["githubwork", "github"])
	expect(serviceNames("API_KEY")).toEqual([])
})

test("sites are public domains, however they're typed", () => {
	expect(siteHost("https://Clay.com/pricing?x=1")).toBe("clay.com")
	expect(siteHost("app.linear.app")).toBe("app.linear.app")
	for (const bad of ["localhost", "127.0.0.1", "[::1]", "x", "http://", ""])
		expect(siteHost(bad)).toBeNull()
})

test("icons are only ever read from the open internet", () => {
	for (const inside of [
		"127.0.0.1",
		"10.1.2.3",
		"172.17.0.1",
		"192.168.1.5",
		"169.254.169.254",
		"100.66.1.1",
		"0.0.0.0",
		"::1",
		"::ffff:127.0.0.1",
		"fd7a:115c:a1e0::1",
		"fe80::1",
		"64:ff9b::7f00:1",
		"2002:7f00:1::",
	])
		expect(isPublic(inside)).toBe(false)
	for (const outside of ["1.1.1.1", "172.67.1.1", "2606:4700::1111"])
		expect(isPublic(outside)).toBe(true)
})

test("the biggest icon a site offers is used", () => {
	const at = "https://example.com/home"
	expect(
		iconIn(
			`<link rel="icon" sizes="32x32" href="/a.png"><link rel="apple-touch-icon" href="b.png"><link rel="mask-icon" href="/m.svg">`,
			at,
		),
	).toBe("https://example.com/b.png")
	expect(iconIn(`<link href=/x.svg rel=icon>`, at)).toBe(
		"https://example.com/x.svg",
	)
	expect(iconIn("", at)).toBe("https://example.com/favicon.ico")
})

test("a website finds its official logo, but a page on a site or a shared one doesn't", () => {
	const logos = logosIn([
		{
			title: "GitHub",
			route: { dark: "dark.svg" },
			url: "https://www.github.com/",
		},
		{ title: "Chrome", route: "c.svg", url: "https://google.com/chrome" },
		{ title: "One", route: "1.svg", url: "https://both.com" },
		{ title: "Two", route: "2.svg", url: "https://both.com" },
	])
	expect(logos.get("github.com")).toBe("dark.svg")
	expect(logos.get("github")).toBe("dark.svg")
	expect(logos.has("google.com")).toBe(false)
	expect(logos.has("both.com")).toBe(false)
})
