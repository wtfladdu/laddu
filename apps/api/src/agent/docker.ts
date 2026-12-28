/**
 * Quick questions to the Docker engine over its own socket: under a millisecond, where starting the
 * `docker` command takes 10 to 20. Only ever a shortcut: null means "couldn't say" (another engine,
 * a remote one, no access), and the caller then asks the command, which knows the person's setup.
 * Programs that stay open in a container (exec.ts) are started over it too.
 */
export const engineSocket = () => {
	const host = Bun.env.DOCKER_HOST?.trim()
	if (!host) return "/var/run/docker.sock"
	return host.startsWith("unix://") ? host.slice("unix://".length) : null
}

export async function ask(
	path: string,
	{
		method = "GET",
		body,
		wait = 2000,
	}: { method?: string; body?: object; wait?: number } = {},
): Promise<Response | null> {
	const unix = engineSocket()
	if (!unix) return null
	return fetch(`http://docker${path}`, {
		method,
		unix,
		...(body
			? {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}
			: {}),
		signal: AbortSignal.timeout(wait),
	}).catch(() => null)
}

/** The environment for `docker` commands that stay open: this process's, minus its Slack secrets. */
export const dockerEnv = () =>
	Object.fromEntries(
		Object.entries(Bun.env).filter(([name]) => !name.startsWith("SLACK_")),
	)

export type ContainerState = { id: string; name: string; startedAt: string }

/** The container with this ID while it's running, or null. */
export async function runningContainer(
	id: string,
): Promise<ContainerState | null> {
	const answer = await ask(`/containers/${encodeURIComponent(id)}/json`)
	if (!answer?.ok) return null
	const found = (await answer.json().catch(() => null)) as {
		Id?: string
		Name?: string
		State?: { Running?: boolean; Paused?: boolean; StartedAt?: string }
	} | null
	if (
		!found?.Id ||
		!found.Name ||
		!found.State?.Running ||
		found.State.Paused ||
		!found.State.StartedAt
	)
		return null
	return {
		id: found.Id,
		name: found.Name.replace(/^\//, ""),
		startedAt: found.State.StartedAt,
	}
}

/** Whether this path is there in a container; false too when the engine can't say. */
export async function inContainer(id: string, path: string): Promise<boolean> {
	const answer = await ask(
		`/containers/${encodeURIComponent(id)}/archive?path=${encodeURIComponent(path)}`,
		{ method: "HEAD" },
	)
	return !!answer?.ok
}
