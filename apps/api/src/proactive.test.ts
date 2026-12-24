import { expect, test } from "bun:test"
import {
	controls,
	countRun,
	everyAsCron,
	isQuiet,
	quietOf,
	readCheck,
	record,
	runsToday,
	watchBounds,
} from "./proactive"
import { cronProblem, nextRun } from "./scheduler"

const now = new Date("2026-12-25T10:07:20Z")
const someone = () => ({
	teamId: "T_PRO",
	userId: `U_${crypto.randomUUID().slice(0, 8)}`,
})

test.each([
	[5, "2026-12-25T10:12:00.000Z"],
	[15, "2026-12-25T10:22:00.000Z"],
	[30, "2026-12-25T10:37:00.000Z"],
	[60, "2026-12-25T11:07:00.000Z"],
	[180, "2026-12-25T13:07:00.000Z"],
	[24 * 60, "2026-12-26T10:07:00.000Z"],
])(
	"every %i minutes counts from when it was set up, in any time zone",
	(minutes, expected) => {
		for (const timezone of ["UTC", "Asia/Kolkata", "America/New_York"]) {
			const cron = everyAsCron(minutes, timezone, now)!
			expect(cronProblem(cron)).toBeNull()
			expect(
				nextRun(
					{ cron, timezone },
					new Date(+now + 60_000),
				)!.toISOString(),
			).toBe(expected)
		}
	},
)

test("a watch always has an end, and refuses bounds that make no sense", () => {
	const bounds = (input: Parameters<typeof watchBounds>[0]) =>
		watchBounds(input, "UTC", now)
	expect(bounds({})).toMatchObject({
		watch: {
			kind: "watch",
			until: "2026-12-26T10:07:20.000Z",
			maxChecks: 96,
			checks: 0,
		},
	})
	// Fourteen days of five-minute checks still stops at the cap.
	expect(bounds({ every: "5m", for: "14d" })).toMatchObject({
		watch: { maxChecks: 100 },
	})
	for (const refused of [
		{ every: "1m" },
		{ every: "7m" },
		{ every: "soon" },
		{ every: "2h", for: "30m" },
		{ for: "15d" },
		{ for: "forever" },
		{ checks: 0 },
		{ checks: 201 },
		{ checks: 1.5 },
	])
		expect(typeof bounds(refused)).toBe("string")
})

test("a check's answer says whether it's over, what to post, and what to remember", () => {
	expect(readCheck("[SILENT]")).toEqual({ done: false, text: "" })
	expect(readCheck("[SILENT]\n[NOTE] build 41 running")).toEqual({
		done: false,
		text: "",
		note: "build 41 running",
	})
	expect(readCheck("[DONE] Deployed.\nAll green.\n[NOTE] v2")).toEqual({
		done: true,
		text: "Deployed.\nAll green.",
		note: "v2",
	})
	expect(readCheck("Still going: 3 of 5 done.")).toEqual({
		done: false,
		text: "Still going: 3 of 5 done.",
	})
	// Only as the last line: a message that talks about notes keeps its words.
	expect(readCheck("See [NOTE] below\nfor more").text).toBe(
		"See [NOTE] below\nfor more",
	)
})

test("quiet hours can run past midnight, in the person's time zone", () => {
	const night = quietOf("22:00-08:00")!
	const at = (time: string) => new Date(`2026-12-25T${time}:00Z`)
	expect(isQuiet(night, "UTC", at("23:30"))).toBe(true)
	expect(isQuiet(night, "UTC", at("07:59"))).toBe(true)
	expect(isQuiet(night, "UTC", at("08:00"))).toBe(false)
	// 17:00 UTC is 22:30 in Kolkata.
	expect(isQuiet(night, "Asia/Kolkata", at("17:00"))).toBe(true)
	expect(isQuiet(quietOf("12:00-13:00")!, "UTC", at("12:30"))).toBe(true)
	expect(isQuiet(undefined, "UTC", at("23:30"))).toBe(false)
	for (const bad of ["22-8", "25:00-08:00", "08:00-08:00", "off", ""])
		expect(quietOf(bad)).toBeNull()
})

test("a day's checks are capped, reported once, and start over the next day", async () => {
	const person = someone()
	const count = (when = now) => countRun(person, "UTC", 2, when)
	expect(await count()).toBe("ok")
	expect(await count()).toBe("ok")
	expect(await count()).toBe("just-full")
	expect(await count()).toBe("full")
	expect(runsToday(await controls(person), "UTC", 2, now)).toBe(2)
	const tomorrow = new Date(+now + 86_400_000)
	expect(runsToday(await controls(person), "UTC", 2, tomorrow)).toBe(0)
	expect(await count(tomorrow)).toBe("ok")
})

test("the activity log keeps the latest 50 lines", async () => {
	const person = someone()
	await Promise.all(
		Array.from({ length: 55 }, (_, index) =>
			record(person, "Deploy", `line ${index}`),
		),
	)
	const { log } = await controls(person)
	expect(log).toHaveLength(50)
	expect(log![0]!.what).toBe("line 5")
	expect(log![49]!.what).toBe("line 54")
})
