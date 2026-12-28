import { expect, test } from "bun:test"
import { paths } from "./config"
import { addJob, cronProblem, nextRun, zonedToUtc } from "./scheduler"

test.each([
	["* * * * *", "2026-10-19T09:01:00.000Z"],
	["*/5 * * * *", "2026-10-19T09:05:00.000Z"],
	["1,3 * * * *", "2026-10-19T09:01:00.000Z"],
	["2-4 * * * *", "2026-10-19T09:02:00.000Z"],
	["0 * * * *", "2026-10-19T10:00:00.000Z"],
])(
	"recurring schedule %s is accepted and finds its next run",
	(cron, expected) => {
		expect(cronProblem(cron)).toBeNull()
		expect(
			nextRun(
				{ cron, timezone: "UTC" },
				new Date("2026-10-19T09:00:30Z"),
			)?.toISOString(),
		).toBe(expected)
	},
)

test("second-based schedules are rejected with the one-minute minimum", () => {
	expect(cronProblem("*/1 * * * * *")).toContain(
		"minimum interval is one minute",
	)
	expect(cronProblem("*/30 * * * * *")).toContain(
		"minimum interval is one minute",
	)
})

test("cron fields out of range are refused, in ranges, lists and steps too", () => {
	for (const cron of [
		"60 * * * *",
		"* 24 * * *",
		"* * 0 * *",
		"* * 32 * *",
		"* * * 0 *",
		"* * * 13 *",
		"* * * * 8",
		"0-60 * * * *",
		"* 1,25 * * *",
		"5-1 * * * *",
		"* * 1-32/2 * *",
	])
		expect(cronProblem(cron)).toContain("range")
	expect(cronProblem("*/0 * * * *")).toContain("step")
	for (const cron of [
		"59 23 31 12 7",
		"0-59/15 0,12 1-31 1-12 0-7",
		"0 9 * * 1-5",
	])
		expect(cronProblem(cron)).toBeNull()
})

test("calendar dates that don't exist are refused instead of rolling over", () => {
	expect(zonedToUtc("2027-02-31 09:00", "UTC")).toBeNull()
	expect(zonedToUtc("2027-04-31 09:00", "Asia/Kolkata")).toBeNull()
	expect(zonedToUtc("2027-13-01 09:00", "UTC")).toBeNull()
	expect(zonedToUtc("2027-01-01 24:00", "UTC")).toBeNull()
	expect(zonedToUtc("2027-01-01 09:60", "UTC")).toBeNull()
	expect(zonedToUtc("2028-02-29 09:00", "UTC")?.toISOString()).toBe(
		"2028-02-29T09:00:00.000Z",
	)
	expect(zonedToUtc("2027-02-28 09:00", "Asia/Kolkata")?.toISOString()).toBe(
		"2027-02-28T03:30:00.000Z",
	)
})

/** The next run by trying every minute, as cron itself would. */
function everyMinute(cron: string, timezone: string, from: Date) {
	const format = new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		hourCycle: "h23",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
		weekday: "short",
	})
	const allows = (field: string, value: number, min: number, max: number) =>
		field.split(",").some(part => {
			const [range, step = "1"] = part.split("/") as [string, string?]
			const [low, high = low] =
				range === "*" ? [min, max] : range.split("-").map(Number)
			return (
				value >= low! &&
				value <= high! &&
				(value - low!) % Number(step) === 0
			)
		})
	const [minute, hour, day, month, weekday] = cron.split(" ") as [
		string,
		string,
		string,
		string,
		string,
	]
	const start = Math.ceil(from.getTime() / 60_000) * 60_000
	for (let t = start; t < start + 35 * 86_400_000; t += 60_000) {
		const now = Object.fromEntries(
			format.formatToParts(t).map(part => [part.type, part.value]),
		)
		const days = [
			allows(day, Number(now.day), 1, 31),
			allows(
				weekday,
				["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
					now.weekday!,
				),
				0,
				6,
			),
		]
		if (
			allows(minute, Number(now.minute), 0, 59) &&
			allows(hour, Number(now.hour), 0, 23) &&
			allows(month, Number(now.month), 1, 12) &&
			(day !== "*" && weekday !== "*"
				? days.includes(true)
				: !days.includes(false))
		)
			return new Date(t)
	}
	return null
}

// Each starts shortly before its zone's clocks change (Lord Howe's by half an hour), or in none.
test.each([
	["America/New_York", "2027-03-13T12:00:00Z"],
	["America/New_York", "2026-10-31T12:00:00Z"],
	["Europe/London", "2027-03-27T12:00:00Z"],
	["Australia/Lord_Howe", "2027-04-02T12:00:00Z"],
	["Australia/Lord_Howe", "2026-10-02T12:00:00Z"],
	["America/Santiago", "2026-09-05T12:00:00Z"],
	["Asia/Kolkata", "2026-12-24T23:59:30Z"],
])(
	"finds the same next run as trying every minute, in %s from %s",
	(timezone, from) => {
		for (const cron of [
			"*/7 * * * *",
			"30 2 * * *",
			"15 0 * * *",
			"45 1 * * 0",
			"59 23 * * 1-5",
			"0 9 1 * *",
			"0 9 3 * 1",
			"5,50 */6 * * 2,4",
		])
			expect([
				cron,
				nextRun({ cron, timezone }, new Date(from))?.toISOString(),
			]).toEqual([
				cron,
				everyMinute(cron, timezone, new Date(from))?.toISOString(),
			])
	},
)

test("a task with no run in the next five weeks says so", () => {
	expect(
		nextRun(
			{ cron: "0 9 30 2 *", timezone: "Asia/Kolkata" },
			new Date("2026-12-22T00:00:00Z"),
		),
	).toBeNull()
})

test("tasks added at the same moment are all kept", async () => {
	const teamId = `T_${crypto.randomUUID()}`
	await Promise.all(
		Array.from({ length: 10 }, (_, i) =>
			addJob({
				teamId,
				userId: "U1",
				name: `Task ${i}`,
				task: "Do it.",
				cron: "0 9 * * *",
				timezone: "UTC",
				post: "dm",
				channel: "C1",
				threadTs: "1.1",
			}),
		),
	)
	const saved = (await Bun.file(
		`${paths.dataDir}/schedules.json`,
	).json()) as { teamId: string }[]
	expect(saved.filter(job => job.teamId === teamId)).toHaveLength(10)
})
