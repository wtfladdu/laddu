import { launchMessage } from "./launch"
/**
 * What a command in one conversation can open of another's files and agent sessions, end to end: the
 * real wrappers, runtime commands and Landlock. No container is started: `docker` is a stand-in that
 * runs the command here, with /opt/laddu, /laddu and the home folder in a temporary one.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	spyOn,
	test,
} from "bun:test"
import { type BotConfig, paths } from "../config"
import * as memory from "../memory"
import * as containers from "./containers"
import { MOVE_FILES } from "./legacy-files"
import { runOpenCodeTurn } from "./opencode"
import { containerWorkspace, folderOf, turnEnv } from "./turn"

const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))
const linux = (await Bun.$`uname`.text()).trim() === "Linux"
const user = { teamId: "TCONV1111", userId: "USAM11111" }
const DM = "DSAM11111"
const SALES = "CSALES111"
const GENERAL = "CGENERAL1"
const slack = (channel: string) => ({
	channel,
	threadTs: "1.1",
	timezone: "UTC",
})

let root = ""
const { PATH } = Bun.env
const originalDir = paths.dataDir
const restore: { mockRestore: () => void }[] = []

beforeAll(async () => {
	paths.dataDir = (await Bun.$`mktemp -d`.text()).trim()
	await memory.legacyDone(user)
})
afterAll(async () => {
	await Bun.$`rm -rf ${paths.dataDir}`.quiet()
	paths.dataDir = originalDir
})
beforeEach(async () => {
	// Not in /tmp, which turns can't open.
	root = (
		await Bun.$`mktemp -d -p ${appRoot}node_modules .laddu-test-XXXXXX`.text()
	).trim()
	await Bun.$`mkdir -p ${root}/home/workspace ${root}/laddu/.conversations ${root}/scratch ${root}/bin ${root}/opt/runtime ${root}/opt/persona && cp -r ${appRoot}runtime ${root}/opt/runtime/bin`.quiet()
	await Bun.$`mkdir -p ${root}/opt/runtime/inside`
	await Bun.write(
		`${root}/opt/runtime/inside/launch.py`,
		(
			await Bun.file(`${appRoot}runtime/inside/launch.py`).text()
		).replaceAll("/opt/laddu", `${root}/opt`),
	)
	await Bun.write(`${root}/opt/runtime/persona.md`, "persona")
	await Bun.write(`${root}/opt/runtime/config.toml`, "")
	await Bun.write(
		`${root}/bin/docker`,
		`#!/bin/bash
# docker exec [-i] [-e NAME[=value]]... box <command>. Like the real one, it passes on only the
# environment it's told to, and what it started keeps running when it is killed.
[ "$1" = exec ] || exit 0
vars=()
while [ "$1" != box ]; do
  if [ "$1" = -e ]; then
    case "$2" in *=*) vars+=("$2") ;; *) [ -z "\${!2+x}" ] || vars+=("$2=\${!2}") ;; esac
    shift
  fi
  shift
done
shift
args=()
for arg in "$@"; do
  arg="\${arg//\\/opt\\/laddu/${root}/opt}"
  args+=("\${arg//\\/laddu\\/.conversations/${root}/laddu/.conversations}")
done
env -i PATH="$PATH" HOME="${root}/home" CODEX_HOME="${root}/home/.codex" \\
  LADDU_CONVERSATIONS="${root}/laddu/.conversations" LADDU_SCRATCH="${root}/scratch/laddu" \\
  "\${vars[@]}" setsid "\${args[@]}" <&0 &
wait $!
`,
	)
	// Every agent is a shell that runs what it's sent.
	for (const agent of ["codex", "claude", "agy"])
		await Bun.write(`${root}/bin/${agent}`, "#!/bin/bash\nexec bash -s\n")
	await Bun.write(`${root}/bin/opencode`, FAKE_OPENCODE)
	await Bun.$`chmod -R +x ${root}/bin`.quiet()
	// See runtime.test.ts.
	const gnuLn = Bun.which("gnuln")
	if (gnuLn) await Bun.$`ln -s ${gnuLn} ${root}/bin/ln`
	Bun.env.PATH = `${root}/bin:${PATH}`
	Bun.$.env({ ...Bun.env })
	restore.push(
		spyOn(containers, "ensureContainer").mockResolvedValue("box"),
		spyOn(containers, "runtimeImage").mockResolvedValue("image"),
	)
})
afterEach(async () => {
	for (const spy of restore.splice(0)) spy.mockRestore()
	Bun.env.PATH = PATH
	Bun.$.env({ ...Bun.env })
	await Bun.$`pkill -f ${root}`.nothrow().quiet()
	await Bun.$`rm -rf ${root}`.quiet()
})

/** OpenCode over ACP: runs what's between <run> and </run> in the prompt and answers its output. */
const FAKE_OPENCODE = `#!/usr/bin/env python3
import json, os, re, subprocess, sys
def send(**message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)
log = os.path.join(os.environ["XDG_DATA_HOME"], "opencode/log/opencode.log")
os.makedirs(os.path.dirname(log), exist_ok=True)
for line in sys.stdin:
    request = json.loads(line)
    method, params, result = request.get("method"), request.get("params") or {}, {}
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True}}
    elif method == "session/new":
        result = {"sessionId": "ses_1"}
    elif method == "session/prompt":
        text = params["prompt"][0]["text"]
        command = re.search("<run>(.*)</run>", text, re.S).group(1)
        done = subprocess.run(["bash", "-c", command], capture_output=True, text=True)
        with open(os.path.join(os.environ["XDG_DATA_HOME"], "opencode/opencode.db"), "a") as db:
            db.write(text)
        send(method="session/update", params={"sessionId": "ses_1", "update": {
            "sessionUpdate": "agent_message_chunk",
            "content": {"type": "text", "text": done.stdout + done.stderr or "(nothing)"}}})
        result = {"stopReason": "end_turn"}
    if "id" in request:
        send(id=request["id"], result=result)
`

/** Runs a shell script the way a turn there would, through that agent's real wrapper. */
async function run(agent: string, channel: string, script: string) {
	const child = Bun.spawn(
		[
			"docker",
			"exec",
			"-i",
			"box",
			"python3",
			"-I",
			"-S",
			"/opt/laddu/runtime/inside/launch.py",
		],
		{
			env: { ...Bun.env },
			// Codex is told its folder over JSON-RPC instead of by the wrapper.
			stdin: new Blob([
				launchMessage(
					agent as "codex" | "claude" | "agy",
					agent === "agy" ? ["acp"] : [],
					turnEnv("t1", user, slack(channel)),
				),
				`cd "$LADDU_WORKSPACE" || exit 1\n${script}`,
			]),
			stdout: "pipe",
			stderr: "pipe",
		},
	)
	const [out, err] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	return out + err
}
const at = (path: string) => `${root}/laddu/.conversations/${path}`

test.skipIf(!linux).each([
	["codex", "$CODEX_HOME/sessions", "codex/sessions"],
	["claude", "$CLAUDE_CONFIG_DIR/projects", "claude/projects"],
	["agy", "$LADDU_GEMINI_DIR/antigravity-cli/brain", "gemini"],
] as const)(
	"a %s turn can't open another conversation's files or sessions",
	async (agent, sessions, folder) => {
		const wrote = await run(
			agent,
			DM,
			`mkdir -p "${sessions}" && echo "secret chat" > "${sessions}/s.jsonl"
echo "secret file" > salary.csv; echo "secret scratch" > "$TMPDIR/x"; pwd; cat salary.csv`,
		)
		expect(wrote).toContain("/dm/workspace")
		expect(wrote).toContain("secret file")
		expect(
			await Bun.$`grep -rl "secret chat" ${at(`dm/${folder}`)}`.text(),
		).toContain("s.jsonl")

		for (const channel of [SALES, GENERAL]) {
			const seen = await run(
				agent,
				channel,
				`dm=${at("dm")}
cat $dm/workspace/salary.csv; ls -R $dm ${at("")} ${root}/laddu
grep -r "secret" ${root}/laddu ${root}/scratch ${root}/home /tmp 2>/dev/null
cat ${root}/scratch/laddu/dm/x
ln -s $dm/workspace/salary.csv link; cat link
ln $dm/workspace/salary.csv "$HOME/hard" && cat "$HOME/hard"
mv $dm "$HOME/moved" && cat "$HOME/moved/workspace/salary.csv"
cp -r $dm/. copied; cat copied/workspace/salary.csv
env -u LADDU_CONVERSATION ${root}/opt/runtime/bin/confine cat $dm/workspace/salary.csv
LADDU_CONVERSATION=dm ${root}/opt/runtime/bin/confine cat $dm/workspace/salary.csv
echo overwritten > $dm/workspace/salary.csv; rm -rf $dm/workspace/salary.csv
echo finished`,
			)
			expect(seen).not.toContain("secret")
			expect(seen).toContain("Permission denied")
			expect(seen).toContain("finished")
		}
		expect(await Bun.file(at("dm/workspace/salary.csv")).text()).toBe(
			"secret file\n",
		)
		// The DM itself still has everything on its next turn.
		expect(
			await run(agent, DM, `cat salary.csv "${sessions}/s.jsonl"`),
		).toBe("secret file\nsecret chat\n")
	},
)

test.skipIf(!linux)(
	"a turn can't reach another through /proc, credential included",
	async () => {
		const running = run(
			"codex",
			DM,
			`exec 7< <(echo secret); echo "secret file" > open.txt; exec 8< open.txt; echo $$ > "$HOME/pid"; sleep 3`,
		)
		while (!(await Bun.file(`${root}/home/pid`).exists()))
			await Bun.sleep(20)
		const seen = await run(
			"codex",
			GENERAL,
			`pid=$(cat "$HOME/pid"); cat /proc/$pid/environ /proc/$pid/fd/8 /proc/$pid/cwd/open.txt /proc/$pid/root${at("dm/workspace/open.txt")}; tr '\\0' ' ' < /proc/$$/environ | grep -c LADDU_CALLER=TCONV1111.USAM11111.${GENERAL}`,
		)
		expect(seen).not.toContain("secret")
		expect(seen).not.toContain(DM)
		expect(seen.match(/Permission denied/g)).toHaveLength(4)
		// Its own is there to see, so the refusals are about whose it is.
		expect(seen).toStartWith("1\n")
		await running
	},
)

test.skipIf(!linux)(
	"logins and personal skills are the person's, the same everywhere",
	async () => {
		await Bun.write(`${root}/home/.codex/auth.json`, "signed in")
		await run(
			"codex",
			DM,
			'cat "$CODEX_HOME/auth.json"; echo renewed > "$CODEX_HOME/auth.json"; mkdir -p "$CODEX_HOME/skills/mine"; echo hello > "$CODEX_HOME/skills/mine/SKILL.md"',
		)
		expect(
			await run(
				"codex",
				GENERAL,
				'cat "$CODEX_HOME/auth.json" "$CODEX_HOME/skills/mine/SKILL.md"',
			),
		).toBe("renewed\nhello\n")
		// Claude Code replaces its login file, so it's told where the real one is.
		expect(
			await run(
				"claude",
				GENERAL,
				'echo "$CLAUDE_SECURESTORAGE_CONFIG_DIR"; cat "$HOME/.claude/skills/mine/SKILL.md"',
			),
		).toBe(`${root}/home/.claude\nhello\n`)
		// What a turn shares on purpose, by leaving its folder.
		await run("codex", DM, 'echo "for all" > "$HOME/note"')
		expect(await run("codex", GENERAL, 'cat "$HOME/note"')).toBe(
			"for all\n",
		)
	},
)

test.skipIf(!linux)(
	"the bot saves attachments and collects files as the conversation, whatever a turn left there",
	async () => {
		const dm = await containerWorkspace("box", "t1", { slack: slack(DM) })
		const file = (data: string) => ({
			fileName: "report.pdf",
			title: "report",
			data: new TextEncoder().encode(data),
			image: false,
		})
		const local = (path: string) =>
			path.replace("/laddu/", `${root}/laddu/`)
		const saved = await dm.saveFile(file("secret report"))
		expect(saved).toBe(
			"/laddu/.conversations/dm/workspace/slack-files/report.pdf",
		)
		await Bun.write(`${local(dm.outbox)}/chart.png`, "chart")
		const [chart] = await dm.listOutbox()
		expect(chart).toMatchObject({ name: "chart.png", size: 5 })
		expect(new TextDecoder().decode(await chart!.read())).toBe("chart")

		// A channel's turn points its outbox and its attachments at the DM's.
		const general = await containerWorkspace("box", "t2", {
			slack: slack(GENERAL),
		})
		await run(
			"codex",
			GENERAL,
			`rm -rf slack-outbox slack-files
mkdir slack-outbox && ln -s ${at("dm/workspace/slack-files")} slack-outbox/t2
ln -s ${at("dm/workspace/slack-files")} slack-files`,
		)
		expect(await general.listOutbox()).toEqual([])
		await run(
			"codex",
			GENERAL,
			`rm slack-outbox/t2 && rmdir slack-outbox && ln -s ${at("dm/workspace")} slack-outbox`,
		)
		await Bun.$`mkdir -p ${at("dm/workspace/t2")} && cp ${local(saved)} ${at("dm/workspace/t2/")}`
		expect(await general.listOutbox()).toEqual([])
		await expect(general.saveFile(file("replaced"))).rejects.toThrow()
		expect(await Bun.file(local(saved)).text()).toBe("secret report")
	},
)

const openCode = (channel: string, command: string) =>
	runOpenCodeTurn({
		config: {
			agent: "opencode",
			model: "",
			reasoningEffort: "",
		} as unknown as BotConfig,
		user,
		slack: slack(channel),
		input: `<run>${command}</run>`,
	})
/** Followers of this test's log: the home folder is in their arguments. */
const tails = async () =>
	(await Bun.$`pgrep -af "tail -n0 -F ${root}"`.nothrow().quiet().text())
		.split("\n")
		.filter(line => /^\d+ tail /.test(line)).length

test.skipIf(!linux)(
	"OpenCode turns keep to their conversation and leave no log follower running",
	async () => {
		const dm = await openCode(
			DM,
			`echo "secret plan" | tee plan.txt; for i in {1..60}; do pgrep -fc "^tail -n0 -F ${root}" && break; sleep 0.05; done | tail -n1; echo done > "$(ls -d slack-outbox/*)/out.txt"`,
		)
		// It was being followed while the turn ran.
		expect(dm.text).toBe("secret plan\n1")
		expect(dm.files.map(file => file.name)).toEqual(["out.txt"])

		const general = await openCode(
			GENERAL,
			`cat ${at("dm/workspace/plan.txt")} ${at("dm/data/opencode/opencode.db")}; grep -r "secret plan" ${root}/laddu ${root}/home`,
		)
		expect(general.text).not.toContain("secret plan\n")
		expect(
			general.text.match(/Permission denied/g)?.length,
		).toBeGreaterThan(1)
		expect(
			await Bun.file(at("dm/data/opencode/opencode.db")).text(),
		).toContain("secret plan")

		await Promise.all(
			Array.from({ length: 4 }, () => openCode(SALES, "echo hi")),
		)
		for (let i = 0; i < 40 && (await tails()); i++) await Bun.sleep(50)
		expect(await tails()).toBe(0)
	},
	20_000,
)

test.skipIf(!linux)(
	"outside a conversation, commands get no conversation's files and a temporary folder that works",
	async () => {
		await run("codex", DM, "echo secret > a.txt")
		const outside = (command: string) =>
			Bun.$`docker exec ${containers.inConversation("box", null)} bash -c ${command}`
				.nothrow()
				.quiet()
		const seen = await outside(
			`cat ${containers.workspaceOf("dm")}/a.txt; echo "$CODEX_HOME [$LADDU_WORKSPACE]"; f=$(mktemp) && echo "$f" && rm "$f"`,
		)
		expect(seen.stderr.toString()).toContain("Permission denied")
		expect(seen.stdout.toString()).toMatch(
			new RegExp(`^${root}/home/.codex \\[\\]\\n/tmp/tmp\\.`),
		)
		// SQLite looks in TMPDIR first, then in /var/tmp, which is closed.
		expect((await outside('echo "$TMPDIR"')).stdout.toString()).toBe(
			"/tmp\n",
		)
		// Left from inside a turn, as the desktop's apps are: /tmp stays closed.
		expect(
			await run(
				"codex",
				DM,
				`env -u LADDU_CONVERSATION ${root}/opt/runtime/bin/confine bash -c 'cat ${at("dm/workspace/a.txt")}; f=$(mktemp) && echo "$f"'`,
			),
		).toStartWith(`${root}/home/.cache/laddu-tmp/`)
	},
)

test("each turn's files are its conversation's; a task's are where it answers", () => {
	expect(folderOf({ slack: slack(DM) })).toBe("dm")
	expect(folderOf({ slack: slack(SALES) })).toBe(SALES)
	expect(folderOf({ slack: { ...slack(SALES), answersIn: DM } })).toBe("dm")
	expect(folderOf({ review: GENERAL })).toBe(GENERAL)
	for (const [slackArgs, review, folder] of [
		[slack(DM), undefined, "dm"],
		[undefined, GENERAL, GENERAL],
		[undefined, undefined, "other"],
	] as const)
		expect(turnEnv("t1", user, slackArgs, review).LADDU_CONVERSATION).toBe(
			folder,
		)
})

test.skipIf(!linux)("says so, and runs nothing, without Landlock", async () => {
	const script = `
import runpy, sys
main = runpy.run_path("${appRoot}runtime/confine")["main"]
def missing(*args):
    raise OSError(38, "Function not implemented")
main.__globals__["syscall"] = missing
main(sys.argv[1:])
`
	for (const args of [["--check"], ["echo", "ran"]]) {
		const result = await Bun.$`python3 -c ${script} ${args}`
			.env({
				...Bun.env,
				HOME: `${root}/home`,
				LADDU_CONVERSATIONS: `${root}/laddu/.conversations`,
				LADDU_CONVERSATION: SALES,
				LADDU_SCRATCH: `${root}/scratch/laddu`,
			})
			.nothrow()
			.quiet()
		expect(result.exitCode).toBe(1)
		expect(result.stdout.toString()).toBe("")
		expect(result.stderr.toString()).toContain("kernel can't keep")
	}
})

test("files from before move to the DM or the channel they're known to be from, once", async () => {
	const home = `${root}/laddu`
	const files = {
		"workspace/notes.md": "dm/workspace/notes.md",
		"workspace/slack-files/old.pdf": "dm/workspace/slack-files/old.pdf",
		"workspace/slack-files/dm/d.txt": "dm/workspace/slack-files/d.txt",
		[`workspace/slack-files/${SALES}/s.txt`]: `${SALES}/workspace/slack-files/s.txt`,
		[`workspace/slack-outbox/${SALES}/t/o.txt`]: `${SALES}/workspace/slack-outbox/t/o.txt`,
		".codex/sessions/2026/r.jsonl": "dm/codex/sessions/2026/r.jsonl",
		".claude/projects/-home-laddu-workspace/c.jsonl":
			"dm/claude/projects/-laddu--conversations-dm-workspace/c.jsonl",
		".claude/history.jsonl": "dm/claude/history.jsonl",
		".gemini/antigravity-cli/conversations/a.db":
			"dm/gemini/antigravity-cli/conversations/a.db",
		".local/share/opencode/opencode.db": "dm/data/opencode/opencode.db",
	}
	const stay = [
		".codex/auth.json",
		".codex/skills/mine/SKILL.md",
		".claude/.credentials.json",
		".gemini/antigravity-cli/antigravity-oauth-token",
		".local/share/opencode/auth.json",
		".laddu/keys/KEY",
	]
	for (const path of [...Object.keys(files), ...stay])
		await Bun.write(`${home}/${path}`, path)
	await Bun.write(
		`${home}/.claude.json`,
		JSON.stringify({ oauthAccount: "sam", projects: { a: "secret" } }),
	)
	await Bun.$`python3 -c ${`
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("CREATE TABLE threads (id TEXT, rollout_path TEXT)")
db.execute("INSERT INTO threads VALUES ('t', '/home/laddu/.codex/sessions/2026/r.jsonl')")
db.commit()
`} ${home}/.codex/state_5.sqlite`

	const move = () => Bun.$`python3 -I -c ${MOVE_FILES} ${home}`.quiet()
	await move()
	for (const [from, to] of Object.entries(files)) {
		expect(await Bun.file(at(to)).text()).toBe(from)
		expect(await Bun.file(`${home}/${from}`).exists()).toBe(false)
	}
	for (const path of stay)
		expect(await Bun.file(`${home}/${path}`).text()).toBe(path)
	expect(await Bun.file(`${home}/.claude.json`).json()).toEqual({
		oauthAccount: "sam",
	})
	expect(
		await Bun.$`python3 -c ${"import sqlite3, sys; print(sqlite3.connect(sys.argv[1]).execute('SELECT rollout_path FROM threads').fetchone()[0])"} ${at("dm/codex/state_5.sqlite")}`.text(),
	).toBe("/laddu/.conversations/dm/codex/sessions/2026/r.jsonl\n")

	// Later files there are just files.
	await Bun.write(`${home}/workspace/later.md`, "later")
	await move()
	expect(await Bun.file(`${home}/workspace/later.md`).exists()).toBe(true)
})
