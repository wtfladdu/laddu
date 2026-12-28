/** What a plugin's server.ts can use of laddu. Plugins import this, not the files behind it. */
export {
	escape,
	quote,
	record,
	text,
	type ApiRequest,
	type Target,
} from "../agent/actions"
export { paths } from "../config"
export { readJson, writeJsonPrivate } from "../files"
export { rememberToolSignIn, resumeAfterSignIn } from "../slack/continuations"
export { userEmail } from "../slack/context"
export { sendNotice, systemName, type Where } from "../slack/system"
export type {
	Account,
	ActionRules,
	ApiCall,
	Caller,
	Person,
	PluginServer,
} from "./contract"
export { PluginProblem } from "./manifest"
export { isOn } from "./registry"

/** An answer for a command in the container, which prints the text (or stops with it). */
export const reply = (status: number, text: string) =>
	Response.json({ ok: status < 400, text }, { status })
