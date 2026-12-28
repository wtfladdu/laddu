import { describe, expect, test } from "bun:test"
import type { BotConfig } from "../config"
import { containerOptions } from "./containers"

const baseConfig = (overrides: Partial<BotConfig> = {}): BotConfig =>
	({
		isolateNetwork: true,
		isolateConversations: true,
		desktop: true,
		workdir: "/tmp/persona",
		localDir: "/tmp/persona",
		unlimitedContainerUsers: new Set<string>(),
		...overrides,
	}) as BotConfig

describe("containerOptions", () => {
	test("raises default nofile limit while keeping standard resource caps for regular users", () => {
		const opts = containerOptions({
			config: baseConfig({
				unlimitedContainerUsers: new Set(["U_OWNER"]),
			}),
			teamId: "T1",
			userId: "U_OTHER",
			image: "laddu-runtime:test",
		})

		expect(opts).toContain("--ulimit")
		expect(opts[opts.indexOf("--ulimit") + 1]).toBe("nofile=65536:524288")
		expect(opts[opts.indexOf("--memory") + 1]).toBe("3g")
		expect(opts[opts.indexOf("--cpus") + 1]).toBe("2")
		expect(opts[opts.indexOf("--pids-limit") + 1]).toBe("4096")
		expect(opts[opts.indexOf("--shm-size") + 1]).toBe("1g")
	})

	test("a small server can give each container less memory", () => {
		const opts = containerOptions({
			config: baseConfig({ desktop: false, containerMemory: "1200m" }),
			teamId: "T1",
			userId: "U1",
			image: "laddu-runtime:test",
		})
		expect(opts[opts.indexOf("--memory") + 1]).toBe("1200m")
	})

	test("omits memory, CPU and PID caps and raises nofile for unlimited users", () => {
		for (const unlimitedContainerUsers of [
			new Set(["U_OWNER"]),
			"*" as const,
		]) {
			const opts = containerOptions({
				config: baseConfig({ unlimitedContainerUsers }),
				teamId: "T1",
				userId: "U_OWNER",
				image: "laddu-runtime:test",
			})

			expect(opts).not.toContain("--memory")
			expect(opts).not.toContain("--cpus")
			expect(opts).not.toContain("--pids-limit")
			expect(opts[opts.indexOf("--ulimit") + 1]).toBe(
				"nofile=524288:524288",
			)
			// Security isolation and desktop shm stay intact.
			expect(opts[opts.indexOf("--cap-drop") + 1]).toBe("ALL")
			expect(opts[opts.indexOf("--security-opt") + 1]).toBe(
				"no-new-privileges",
			)
			expect(opts[opts.indexOf("--shm-size") + 1]).toBe("1g")
		}
	})
})

test("conversations are hidden in the home folder, where every turn could open them", () => {
	const options = (isolateConversations: boolean) =>
		containerOptions({
			config: baseConfig({ isolateConversations }),
			teamId: "T1",
			userId: "U2",
			image: "laddu-runtime:test",
		})
	const opts = options(true)
	const volumes = opts.filter((_, i) => opts[i - 1] === "--volume")
	const [home, again] = volumes.map(volume => volume.split(":"))
	expect(home).toEqual(["laddu-home-t1-u2", "/home/laddu"])
	expect(again).toEqual(["laddu-home-t1-u2", "/laddu"])
	expect(opts[opts.indexOf("--tmpfs") + 1]).toStartWith(
		"/home/laddu/.conversations:",
	)
	expect(opts).not.toContain("--env")
	// Turned off, they keep their own folders, and the container is recreated to say so.
	expect(options(false)).toContain("LADDU_CONVERSATIONS_OPEN=1")
})

test("mounts what others shared with them read-only", () => {
	const opts = containerOptions({
		config: baseConfig(),
		teamId: "T1",
		userId: "U2",
		image: "laddu-runtime:test",
	})
	expect(opts).toContainEqual(
		expect.stringMatching(
			/\/shares\/people\/t1-u2:\/opt\/laddu\/shared:ro$/,
		),
	)
})

test("mounts host provider and specialist tool caches read-only", () => {
	const opts = containerOptions({
		config: baseConfig({ cacheDir: "/var/lib/laddu/cache" }),
		teamId: "T1",
		userId: "U2",
		image: "laddu-runtime:test",
	})
	expect(opts).toContain(
		"/var/lib/laddu/cache/providers:/opt/laddu/providers:ro",
	)
	expect(opts).toContain("/var/lib/laddu/cache/tools:/opt/laddu/tools:ro")
})

test("only the local instructions and skills are mounted from an instance directory", async () => {
	const dir = (await Bun.$`mktemp -d`.text()).trim()
	try {
		await Bun.$`mkdir ${dir}/skills.local ${dir}/.data`
		await Bun.write(`${dir}/AGENTS.local.md`, "Example")
		const options = containerOptions({
			config: baseConfig({ localDir: dir }),
			teamId: "T1",
			userId: "U1",
			image: "example",
		})
		expect(options.filter(option => option.includes(dir))).toEqual(
			["AGENTS.local.md", "skills.local"].map(
				name =>
					`type=bind,src=${dir}/${name},dst=/opt/laddu/persona-local/${name},readonly`,
			),
		)
	} finally {
		await Bun.$`rm -rf ${dir}`
	}
})
