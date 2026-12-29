/**
 * laddu's computer, from the bot's side. The desktop itself (display, XFCE, the tools Codex drives it
 * with) is runtime/desktop, in each person's container. This file:
 *
 * - runs the gateway, laddu's web address: people sign in there (web/) and get the web app
 *   (apps/api/web), whose Computer page frames KasmVNC's web viewer from their own container,
 *   logged in on this side (the login never reaches the browser). The viewer is view-only until
 *   the person takes control with the page's button, and laddu's actions wait until they return it
 *   (VIEWER_CONTROL, runtime/desktop `control`). Nothing in a container is published.
 * - stops desktops nobody has used or watched for a while (files and browser logins stay).
 */
import { EMAIL_PATH } from "../email/intake"
import type { App } from "@slack/bolt"
import { pictureFile } from "../appearance"
import type { BotConfig } from "../config"
import { paths } from "../config"
import { readJson, writeJsonPrivate } from "../files"
import { refreshHome } from "../slack/home"
import { noticeMessage, systemName } from "../slack/system"
import { appFile, appPage } from "../web/app"
import { artifactPage } from "../web/artifact-pages"
import { favicon, faviconLinks } from "../web/favicon"
import { botPicture } from "../web/bot-picture"
import {
	createLink,
	createSession,
	endSession,
	endSessions,
	LINK_MINUTES,
	linkWorks,
	readSession,
	renewSession,
	SESSION_DAYS,
	useLink,
} from "../web/sessions"
import {
	canSignIn,
	finishSignIn,
	isSignIn,
	safeNext,
	startSignIn,
} from "../web/sign-in"
import {
	CONTAINER_HOME,
	CONTAINER_TOOLS_DIR,
	DESKTOP_VIEWER_PORT,
	ensureContainer,
	inConversation,
	ownContainers,
} from "./containers"

type WebClient = App["client"]
/** The VNC server's two logins (runtime/desktop): look only, or also mouse and keyboard. */
type DesktopMode = "watch" | "drive"
type Owner = { teamId: string; userId: string }

const COOKIE = "laddu_session"
/** The web app's pages (apps/api/web/app.tsx). */
const APP_PAGES = new Set(
	["computer", "skills", "automations", "keys", "memory", "groups"]
		.concat("plugins", "settings", "artifacts")
		.map(page => `/${page}`),
)
/** Where the Computer page frames the viewer; its own files and socket are relative to this. */
const SCREEN = "/screen"

/**
 * Changes to KasmVNC's viewer page (GPL/MPL; its files are left as they are, the page is restyled
 * as it's served):
 * - Size. The desktop fills the window, at the window's own size: the viewer asks the desktop to
 *   match it (VIEWER_CONTROL), and runtime/desktop keeps laddu's coordinates right. Nothing else is
 *   drawn on it.
 * - Branding. Its title, tab icon, loading screen, splash image, side toolbar, banners and toasts
 *   are replaced or hidden: people are looking at laddu's computer, not at a VNC product. When the
 *   connection ends, the page says so and offers to reconnect (VIEWER_CONTROL).
 * - Settings (VIEWER_SETTINGS) and taking control (VIEWER_CONTROL).
 */
/**
 * The page shown instead of the desktop when it can't be (these pages, and the viewer's own when
 * the connection ends): laddu, then what happened and what to do, in the web app's colours
 * (web/app.css).
 */
const NOTE_STYLE = [
	".laddu_screen{position:fixed;inset:0;display:grid;place-items:center;padding:24px;background:#0a0a0a;color:#a1a1a1;font:14px/20px Geist,system-ui,sans-serif;letter-spacing:normal;-webkit-font-smoothing:antialiased}",
	".laddu_note{display:grid;justify-items:center;max-width:380px;text-align:center}",
	".laddu_note img{width:64px;height:64px;object-fit:contain;border-radius:16px;margin-bottom:20px}",
	".laddu_note h1{margin:0 0 6px;color:#fafafa;font-size:18px;font-weight:600;line-height:24px;text-wrap:balance}",
	".laddu_note p{margin:0;text-wrap:pretty}",
	".laddu_button{display:inline-block;margin-top:20px;padding:8px 14px;border:0;border-radius:10px;background:#e5e5e5;color:#171717;font:500 14px/20px Geist,system-ui,sans-serif;text-decoration:none;cursor:pointer;transition:background-color .15s ease}",
	".laddu_button:hover{background:#cfcfcf}",
	".laddu_button:focus-visible{outline:none;box-shadow:0 0 0 3px rgb(115 115 115/50%)}",
	".laddu_note details{margin-top:20px;font-size:13px}",
	".laddu_note summary{width:max-content;margin-inline:auto;cursor:pointer}",
	".laddu_note summary:hover{color:#fafafa}",
	".laddu_note details p{margin-top:6px;overflow-wrap:anywhere;white-space:pre-line}",
].join("")
const VIEWER_STYLE = [
	NOTE_STYLE,
	// The desktop: the whole window, on the page's black where its shape doesn't fill it.
	"html,body{background:#0a0a0a!important;font-family:Geist,system-ui,sans-serif}",
	"#noVNC_container{position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;background:#0a0a0a!important;overflow:hidden!important}",
	"#noVNC_container>div:not([id^=laddu_]){background:transparent!important}",
	// The person's own cursor, always: the desktop has none of its own (runtime/desktop), and the
	// viewer would otherwise hide theirs over the screen or draw a stand-in that follows it. laddu's
	// is drawn where laddu's pointer really is (#laddu_cursor). Nothing they do reaches the desktop
	// until they take control.
	"#noVNC_container canvas{cursor:default!important}",
	"canvas[style*='65535']{display:none!important}",
	// laddu's cursor: a black arrow with a white edge and a blue glow, as in Control My Mac, moved by VIEWER_CONTROL (springs, not transitions), with a ripple
	// on each click. Hidden while the person has control, and whenever there's no desktop to draw it on.
	"#laddu_cursor{position:absolute;left:0;top:0;z-index:3;pointer-events:none;opacity:0;transition:opacity .25s ease;will-change:transform}",
	// Turned and squashed about the tip, which is #laddu_cursor's corner: the tip stays on laddu's point.
	".laddu_body{transform-origin:0 0;will-change:transform}",
	"#laddu_cursor.appear .laddu_body{animation:laddu_appear .35s cubic-bezier(.2,.8,.3,1)}",
	"@keyframes laddu_appear{from{scale:.4;filter:blur(5px)}}",
	"#laddu_cursor.seen{opacity:1}",
	":root.laddu_in_control #laddu_cursor,:root:not(.noVNC_connected) #laddu_cursor{opacity:0!important}",
	"#laddu_cursor svg{display:block;overflow:visible;margin:-3.23px 0 0 -3.83px;filter:drop-shadow(0 0 5px rgb(51 156 255/.9)) drop-shadow(0 0 12px rgb(51 156 255/.5));transition:transform .12s ease}",
	"#laddu_cursor.press svg{transform:scale(.8)}",
	// When it first shows, a wiggle about its middle (VIEWER_CONTROL), so it's easy to find.
	"#laddu_cursor svg{transform-origin:50% 50%}",
	"#laddu_cursor.wiggle svg{animation:laddu_wiggle .6s ease-in-out}",
	"@keyframes laddu_wiggle{0%,100%{rotate:0deg}30%{rotate:-14deg}70%{rotate:14deg}}",
	"#laddu_cursor i{position:absolute;left:-15px;top:-15px;width:30px;height:30px;border-radius:50%;border:2px solid rgba(255,255,255,.9);animation:laddu_ripple .6s ease-out forwards}",
	"@keyframes laddu_ripple{from{transform:scale(.25);opacity:1}to{transform:scale(1.5);opacity:0}}",
	"@media (prefers-reduced-motion:reduce){#laddu_cursor i,#laddu_cursor.wiggle svg,#laddu_cursor.appear .laddu_body{animation:none}}",
	// Disconnected: what happened, over everything.
	"#laddu_lost{display:none;z-index:20}",
	":root.noVNC_disconnected #laddu_lost,:root.laddu_failed #laddu_lost{display:grid}",
	// The loading screen (KasmVNC's logo on white): laddu instead, and our words. The Computer page
	// covers it with its own until there's a picture (web/computer.tsx); this is for /screen/ by itself.
	"#noVNC_transition{z-index:10;background:#0a0a0a!important;color:#a1a1a1!important;flex-direction:column;align-items:center;justify-content:center;gap:16px;font-family:Geist,system-ui,sans-serif}",
	"#noVNC_transition::before{content:'';width:64px;height:64px;border-radius:16px;background:url(/_laddu/bot-mascot) center/contain no-repeat}",
	"#noVNC_transition .noVNC_spinner{display:none}",
	"#noVNC_transition_text{margin:0!important;font-size:14px!important;letter-spacing:normal!important}",
	".noVNC_loading #noVNC_transition_text,:root.noVNC_connecting #noVNC_transition_text{font-size:0!important;display:block!important;text-align:center}",
	".noVNC_loading #noVNC_transition_text::after,:root.noVNC_connecting #noVNC_transition_text::after{content:'Opening laddu’s computer…';font-size:14px}",
	// The side toolbar (keys, clipboard, settings, disconnect…) and its logo, the connect dialog,
	// the toast naming the stream mode on connect ("JPEG/WEBP (Images)") and the status banner
	// ("Connected (encrypted) to x11", errors): nobody needs them here. Errors go on the card.
	"#noVNC_control_bar_anchor,#noVNC_control_bar_hint,.noVNC_logo,#noVNC_notification_overlay,#noVNC_connect_dlg,#noVNC_status{display:none!important}",
].join("")
const VIEWER_FONT =
	'<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400..700&display=swap">'

/** Pictures served to anyone: nothing private. The bot's own is `/_laddu/bot-picture` (web/bot-picture.ts). */
const ASSETS = Bun.fileURLToPath(new URL("../../assets/", import.meta.url))
const ASSET_NAMES = new Set(["home-banner.png", "mascot.svg"])

/** The viewer retitles the tab once connected ("x11 - KasmVNC"); this puts it back. */
const VIEWER_TITLE = `<script>new MutationObserver(() => { if (document.title !== "laddu's computer") document.title = "laddu's computer" }).observe(document.querySelector("title"), { childList: true, characterData: true, subtree: true })</script>`

/**
 * The viewer's settings, which it reads from the address (?view_only=…) or else from its saved
 * settings: saved here on every load, before it starts, so the address stays bare.
 * - enable_threading=false: threaded decoding uses the browser's ImageDecoder, which fails on some
 *   frames ("Failed to decode frame at index 0"); the plain image path doesn't.
 * - view_only=true: until the person takes control (VIEWER_CONTROL, which also saves it).
 * - resize=remote: the desktop asked to match the window (VIEWER_CONTROL), and scaled to it until
 *   it does.
 * - path: where its websocket is; it would otherwise use the root, wherever the page itself is.
 * Addresses with settings in them (links from before) are tidied too.
 */
/**
 * The viewer's uncaught errors, before it sees them (this runs first; it's a deferred module). It
 * shows each in a full-page dialog, and one without a message (a promise rejected with nothing)
 * crashes that and replaces the page with a line of text on white. Most are harmless (its clipboard
 * sync fails when the clipboard changes while it's read), so they go to the console, and are kept
 * for the page to show if the viewer never connects (VIEWER_CONTROL). Losing the connection is
 * shown by the page either way.
 */
const VIEWER_ERRORS = `<script>window.ladduErrors = []
for (const type of ["error", "unhandledrejection"])
	addEventListener(type, event => {
		event.stopImmediatePropagation()
		event.preventDefault()
		const error = type === "error" ? event.error ?? event.message : event.reason
		const text = error instanceof Error ? error.name + ": " + error.message : String(error)
		if (ladduErrors.length < 5) ladduErrors.push(text)
		console.warn("[laddu] viewer error:", error)
	})</script>`

const VIEWER_SETTINGS = `<script>try { for (const [name, value] of Object.entries({ enable_threading: "false", view_only: "true", resize: "remote", path: "${SCREEN.slice(1)}/websockify" })) localStorage.setItem(name, value) } catch {}
if (location.search) history.replaceState(null, "", location.pathname)</script>`

/**
 * Taking control, on the same connection: the viewer starts view-only (its own setting, so nothing
 * it sends reaches the desktop), and the page around it (apps/api/web) turns that off and on with
 * its Take control and Give back buttons, by message. Clicks on the screen never do: people took
 * control by accident. Only the page that frames it, from this address, is listened to. Leaving
 * the tab for a minute gives control back, so laddu isn't kept waiting; a glance at another window
 * (a password manager) doesn't. While they have control the viewer tells the bot every 10 s
 * (/_laddu/control), and laddu's actions wait (runtime/desktop `control`).
 *
 * The viewer only asks the desktop to match its window when it isn't view-only, so while the
 * person watches, the page lifts view-only for a moment after connecting and after each resize of
 * the window, and drops their input meanwhile.
 */
const VIEWER_CONTROL = `<script>addEventListener("DOMContentLoaded", () => {
	const root = document.documentElement
	const box = document.getElementById("noVNC_container")
	const viewOnly = document.getElementById("noVNC_setting_view_only")
	const make = (id, html = "") => Object.assign(document.createElement("div"), { id, innerHTML: html })
	let mine = false
	let beat = 0
	const tell = on => fetch("/_laddu/control", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }), keepalive: true }).catch(() => {})
	const looking = on => {
		viewOnly.checked = on
		viewOnly.dispatchEvent(new Event("change"))
	}
	// \`connected\`: there's a picture to look at. \`stopped\`: something else to read instead (#laddu_lost).
	let drawn = false
	const stopped = () => root.classList.contains("noVNC_disconnected") || root.classList.contains("laddu_failed")
	const report = () => parent.postMessage({ laddu: "screen", connected: drawn && !stopped(), stopped: stopped(), control: mine }, location.origin)
	// The viewer says it's connected while its canvas is still black. Look for a pixel that isn't,
	// for up to 5 s: the desktop could really be black.
	const sample = Object.assign(document.createElement("canvas"), { width: 16, height: 16 }).getContext("2d", { willReadFrequently: true })
	const waitForPicture = (until = performance.now() + 5000) => {
		if (stopped()) return
		const canvas = screen()
		if (canvas) {
			sample.drawImage(canvas, 0, 0, 16, 16)
			drawn = sample.getImageData(0, 0, 16, 16).data.some((value, i) => i % 4 < 3 && value > 8)
		}
		drawn ||= performance.now() > until
		if (drawn) report()
		else setTimeout(waitForPicture, 50, until)
	}
	const set = on => {
		if (on === mine) return
		mine = on
		root.classList.toggle("laddu_in_control", on)
		looking(!on)
		clearInterval(beat)
		if (on) beat = setInterval(() => tell(true), 10000)
		tell(on)
		report()
	}
	addEventListener("message", event => {
		if (event.origin !== location.origin || event.source !== parent || event.data?.laddu !== "control") return
		set(event.data.on === true && root.classList.contains("noVNC_connected"))
		if (mine) screen()?.focus()
		report()
	})
	// Sizing the desktop to the window. The viewer asks 500 ms after a resize of the window (its own
	// or the one dispatched here), if it isn't view-only by then.
	let fitting = 0
	const fit = () => {
		if (mine || !root.classList.contains("noVNC_connected")) return
		looking(false)
		dispatchEvent(new Event("resize"))
		clearTimeout(fitting)
		fitting = setTimeout(() => {
			fitting = 0
			if (!mine) looking(true)
		}, 800)
	}
	addEventListener("resize", event => { if (event.isTrusted) fit() })
	// Meanwhile nothing the person does reaches the desktop.
	for (const type of ["pointerdown", "pointerup", "pointermove", "mousedown", "mouseup", "mousemove", "wheel", "contextmenu", "touchstart", "touchmove", "touchend", "keydown", "keyup", "keypress"])
		addEventListener(type, event => {
			if (fitting && !mine) {
				event.stopImmediatePropagation()
				if (event.cancelable && type !== "pointermove" && type !== "mousemove") event.preventDefault()
			}
		}, { capture: true, passive: false })
	addEventListener("pagehide", () => {
		set(false)
		// Starting over (Reconnect): the page around it shows it's loading.
		parent.postMessage({ laddu: "screen", connected: false, stopped: false, control: false }, location.origin)
	})
	document.addEventListener("visibilitychange", () => { if (document.hidden) set(false) })

	// Disconnected: what happened, and Reconnect (a fresh page: if the link has run out meanwhile,
	// that's the page saying so). The viewer's own error, if any, is its status banner's text.
	// Never connected, with errors (VIEWER_ERRORS): the viewer broke, and the same, to reload.
	const lost = make("laddu_lost", '<div class="laddu_note" role="alert"><img src="/_laddu/bot-mascot" alt=""><div><h1></h1><p></p><button class="laddu_button" type="button">Reconnect</button><details hidden><summary>Error details</summary><p></p></details></div></div>')
	lost.className = "laddu_screen"
	document.body.append(lost)
	lost.querySelector("button").addEventListener("click", () => location.reload())
	const tellLost = (title, text, error, action = "Reconnect") => {
		lost.querySelector("h1").textContent = title
		lost.querySelector("p").textContent = text
		lost.querySelector("button").textContent = action
		lost.querySelector("details p").textContent = error
		lost.querySelector("details").hidden = !error
	}
	let connected = false
	setTimeout(() => {
		if (connected || root.classList.contains("noVNC_disconnected") || !ladduErrors.length) return
		tellLost("Couldn’t open laddu’s computer", "Something went wrong while loading it. Reload to try again.", ladduErrors.join("\\n"), "Reload")
		root.classList.add("laddu_failed")
		report()
	}, 20000)
	new MutationObserver(() => {
		// Once connected, the desktop takes the window's size (once the viewer knows it can ask).
		if (root.classList.contains("noVNC_connected") && !connected) {
			setTimeout(fit, 1000)
			waitForPicture()
		}
		if (root.classList.contains("noVNC_connected")) connected = true
		report()
		if (!root.classList.contains("noVNC_disconnected")) return
		set(false)
		const status = document.getElementById("noVNC_status")
		const error = status.classList.contains("noVNC_status_error") ? status.textContent.trim() : ""
		const [title, text] = !error
			? ["Disconnected", "The connection to laddu’s computer closed. Reconnect to keep watching."]
			: connected
				? ["Connection lost", "laddu’s computer stopped responding. Reconnect to pick up where you left off."]
				: ["Couldn’t reach laddu’s computer", "It may still be starting up. Wait a few seconds, then reconnect."]
		tellLost(title, text, error)
	}).observe(root, { attributes: true, attributeFilter: ["class"] })

	// laddu's cursor, from the desktop's events (/_laddu/events): where its pointer is, and its clicks.
	// The arrow is Control My Mac's: black, in a thick white edge.
	// #laddu_cursor sits on the tip; .laddu_body turns and squashes about the tip; the svg presses and wiggles.
	const cursor = make("laddu_cursor", '<div class="laddu_body"><svg width="19.55" height="20.4" viewBox="0 0 23 24"><g stroke-linejoin="round"><path d="M5.9 5.7 18.4 10.1 13.7 11.5Q12.4 11.9 12 13.2L10.1 18.5Z" fill="none" stroke="#fff" stroke-width="4.6"/><path d="M5.9 5.7 18.4 10.1 13.7 11.5Q12.4 11.9 12 13.2L10.1 18.5Z" stroke="#000" stroke-width="1.7"/></g></svg></div>')
	box.append(cursor)
	const body = cursor.querySelector(".laddu_body")
	let at = null
	const screen = () => [...box.querySelectorAll("canvas")].find(canvas => canvas.width > 100)
	// Where the desktop's point is on the page, relative to the box.
	const onPage = point => {
		const canvas = screen()
		if (!canvas || !canvas.getBoundingClientRect().width) return null
		const r = canvas.getBoundingClientRect()
		const b = box.getBoundingClientRect()
		const scale = r.width / canvas.width
		return { x: r.left - b.left - box.clientLeft + point.x * scale, y: r.top - b.top - box.clientTop + point.y * scale }
	}
	const place = () => {
		if (!at) return
		const to = onPage(at)
		// The first position can come before the screen is drawn.
		if (!to) return void setTimeout(place, 200)
		if (!pos) {
			// Its first appearance: there already, growing in, then a wiggle so it's easy to find.
			pos = to
			render()
			cursor.classList.add("seen", "appear")
			setTimeout(wiggle, 350)
			return
		}
		go(to)
	}
	const wiggle = () => {
		cursor.classList.remove("wiggle")
		void cursor.offsetWidth // restarts the animation
		cursor.classList.add("wiggle")
	}
	cursor.addEventListener("animationend", event => {
		if (event.animationName === "laddu_wiggle") cursor.classList.remove("wiggle")
		if (event.animationName === "laddu_appear") cursor.classList.remove("appear")
	})

	// Moving, like Codex's cursor (its motion, rebuilt): no CSS transition, springs stepped each frame.
	// - Short hops: straight there, the arrow keeping its resting angle but leaning toward where it's
	//   going and narrowing a little across the way, most mid-way and none on arrival.
	// - Longer moves: along a curve that leaves and arrives heading the way the arrow points at rest
	//   (up-left), the smoothest of a few that stay on screen, the arrow following the curve. So all
	//   its turning happens on the way, and it lands at rest.
	// A new move mid-way starts from wherever it is, turned however it is.
	const still = matchMedia("(prefers-reduced-motion: reduce)")
	const REST = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 } // the tip's heading at rest
	const REST_ANGLE = -135
	const HOP = 180 // px: up to this, a hop
	const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
	const add = (a, b, k = 1) => ({ x: a.x + b.x * k, y: a.y + b.y * k })
	const length = v => Math.hypot(v.x, v.y)
	const unit = v => { const l = length(v); return l < 0.001 ? { x: 1, y: 0 } : { x: v.x / l, y: v.y / l } }
	const wrap = angle => ((angle % 360) + 540) % 360 - 180
	// A damped spring: response is roughly its period in seconds; damping 1 doesn't overshoot.
	const spring = (value, target, response, damping) => ({ value, target, velocity: 0, response, damping })
	const step = (s, dt) => {
		const k = (2 * Math.PI / s.response) ** 2
		const c = 2 * s.damping * Math.sqrt(k)
		for (let left = dt; left > 0; left -= 1 / 240) {
			const h = Math.min(1 / 240, left)
			s.velocity += (k * (s.target - s.value) - c * s.velocity) * h
			s.value += s.velocity * h
		}
	}
	const resting = s => Math.abs(s.target - s.value) < 0.002 && Math.abs(s.velocity) < 0.02
	const cubic = (a, b, c, d, t) => {
		const u = 1 - t
		return {
			point: { x: a.x * u * u * u + 3 * b.x * u * u * t + 3 * c.x * u * t * t + d.x * t * t * t, y: a.y * u * u * u + 3 * b.y * u * u * t + 3 * c.y * u * t * t + d.y * t * t * t },
			tangent: { x: 3 * u * u * (b.x - a.x) + 6 * u * t * (c.x - b.x) + 3 * t * t * (d.x - c.x), y: 3 * u * u * (b.y - a.y) + 6 * u * t * (c.y - b.y) + 3 * t * t * (d.y - c.y) },
		}
	}
	const along = (path, p) => {
		const i = Math.min(path.length - 1, Math.floor(p * path.length))
		const [a, b, c, d] = path[i]
		return cubic(a, b, c, d, p * path.length - i)
	}
	// Candidate curves from a to b: one plain, and some with a bend to either side; the one with the
	// least turning (and length) that stays on screen wins.
	const plan = (a, b) => {
		const w = box.clientWidth, h = box.clientHeight
		const inside = p => ({ x: clamp(p.x, 12, w - 12), y: clamp(p.y, 12, h - 12) })
		const d = length({ x: b.x - a.x, y: b.y - a.y })
		const dir = unit({ x: b.x - a.x, y: b.y - a.y })
		const out = inside(add(a, REST, clamp(d * 0.4, 40, 500)))
		const into = inside(add(b, REST, -clamp(d * 0.15, 40, 500)))
		const side = { x: -dir.y, y: dir.x }
		const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
		const bend = clamp(d * 0.28, 50, 520), handle = clamp(d * 0.4, 40, 440)
		const paths = [[[a, out, into, b]]]
		for (const sign of [1, -1])
			for (const scale of [0.55, 0.8, 1.05]) {
				const m = add(middle, side, sign * bend * scale)
				paths.push([[a, out, add(m, dir, -handle), m], [m, add(m, dir, handle), into, b]])
			}
		let best = null
		for (const path of paths) {
			let travelled = 0, energy = 0, worst = 0, total = 0, offscreen = false
			let last = a, heading = null
			for (let i = 1; i <= 48; i++) {
				const point = along(path, i / 48).point
				if (point.x < 0 || point.y < 0 || point.x > w || point.y > h) offscreen = true
				const move = { x: point.x - last.x, y: point.y - last.y }
				travelled += length(move)
				if (length(move) > 0.01) {
					const angle = Math.atan2(move.y, move.x)
					if (heading !== null) {
						const change = Math.abs(((angle - heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI)
						energy += change * change
						worst = Math.max(worst, change)
						total += change
					}
					heading = angle
				}
				last = point
			}
			const cost = travelled + Math.max(0, travelled / d - 1) * 320 + energy * 140 + worst * 180 + total * 18 + (path.length > 1 ? 45 : 0) + (offscreen ? 1e6 : 0)
			if (!best || cost < best.cost) best = { path, cost, travelled, total }
		}
		// Longer and twistier takes a little longer; heading back the other way, longer still.
		const backward = clamp((-(dir.x * REST.x + dir.y * REST.y) - 0.08) / 0.92, 0, 1)
		const response = clamp((0.42 + clamp((best.travelled - 180) / 760, 0, 1) * 0.22 + clamp(best.total / (Math.PI * 1.4), 0, 1) * 0.12 + backward * 0.28) * 0.7, 0.18, 0.9)
		return { path: best.path, progress: spring(0, 1, response, 0.9) }
	}
	let pos = null // where the tip is, on the page
	let motion = null
	let speed = 0
	const turn = spring(0, 0, 0.12, 0.9) // the arrow's angle from rest, degrees
	let lean = 0, squash = 1, axis = 0
	const go = to => {
		const d = length({ x: to.x - pos.x, y: to.y - pos.y })
		if (still.matches || d < 2) {
			motion = null
			pos = to
			render()
			return
		}
		if (d <= HOP) {
			const dir = unit({ x: to.x - pos.x, y: to.y - pos.y })
			// Toward the way it's going: sideways most, then up (the arrow already points up-left).
			motion = { hop: true, from: pos, to, axis: Math.atan2(dir.y, dir.x) * 180 / Math.PI, lean: clamp(dir.x * 0.75 - dir.y * 0.62, -1, 1) * 60, progress: spring(0, 1, 0.19, 0.94) }
		} else motion = { hop: false, to, ...plan(pos, to) }
		run()
	}
	const render = () => {
		cursor.style.transform = "translate(" + pos.x.toFixed(2) + "px," + pos.y.toFixed(2) + "px)"
		body.style.transform = "rotate(" + axis.toFixed(2) + "deg) scale(1," + squash.toFixed(3) + ") rotate(" + (-axis).toFixed(2) + "deg) rotate(" + (turn.value + lean).toFixed(2) + "deg)"
	}
	let frame = 0, then = 0
	const run = () => { if (!frame) { then = performance.now(); frame = requestAnimationFrame(tick) } }
	const tick = now => {
		frame = 0
		const dt = clamp((now - then) / 1000, 1 / 240, 1 / 20)
		then = now
		lean = 0
		squash = 1
		if (motion) {
			step(motion.progress, dt)
			const p = clamp(motion.progress.value, 0, 1)
			const before = pos
			if (motion.hop) {
				pos = { x: motion.from.x + (motion.to.x - motion.from.x) * p, y: motion.from.y + (motion.to.y - motion.from.y) * p }
				const swell = Math.sin(p * Math.PI)
				lean = motion.lean * swell
				squash = 1 - 0.15 * swell
				axis = motion.axis
				turn.target = turn.value + wrap(-turn.value)
			} else {
				const { point, tangent } = along(motion.path, p)
				pos = point
				const heading = length(tangent) < 0.001 ? REST_ANGLE : Math.atan2(tangent.y, tangent.x) * 180 / Math.PI
				turn.target = turn.value + wrap(heading - REST_ANGLE - turn.value)
				speed = length({ x: pos.x - before.x, y: pos.y - before.y }) / dt
				squash = clamp(1 - speed / 5500, 0.7, 1)
				axis = heading
			}
			if (p >= 0.999 && resting(motion.progress)) {
				pos = motion.to
				motion = null
				turn.target = turn.value + wrap(-turn.value)
			}
		}
		step(turn, dt)
		render()
		if (motion || !resting(turn)) frame = requestAnimationFrame(tick)
	}

	const events = new EventSource("/_laddu/events")
	events.onmessage = message => {
		const event = JSON.parse(message.data)
		if (event.x !== undefined) {
			at = { x: event.x, y: event.y }
			place()
		}
		if (event.t === "click") {
			cursor.classList.add("press")
			setTimeout(() => cursor.classList.remove("press"), 140)
			cursor.append(document.createElement("i"))
			setTimeout(() => cursor.querySelector("i")?.remove(), 650)
		}
	}
	// The page or the desktop changed size: straight to where the point now is.
	const refit = () => {
		if (!at || !pos) return
		const to = onPage(at)
		if (!to) return
		motion = null
		pos = to
		render()
	}
	addEventListener("resize", refit)
	new ResizeObserver(refit).observe(box)
})</script>`

/** Pages are written for "laddu"; people see the name their workspace gave it. */
const named = (html: string) =>
	html.replace(
		/laddu(?=[’']s (?:computer|Home tab))/g,
		Bun.escapeHTML(systemName()).replaceAll("$", "$$$$"),
	)

function viewerPage(html: string): string {
	return named(
		html
			.replace(/<title>[^<]*<\/title>/, "<title>laddu's computer</title>")
			.replace(/<link[^>]*kasm_logo[^>]*>/g, "")
			.replace(
				"</head>",
				`${faviconLinks}${VIEWER_FONT}<style>${VIEWER_STYLE}</style>${VIEWER_ERRORS}${VIEWER_SETTINGS}${VIEWER_TITLE}${VIEWER_CONTROL}</head>`,
			),
	)
}

/** runtime/desktop in the container; a function, as containers.ts imports this module indirectly. */
const desktop = () => `${CONTAINER_TOOLS_DIR}/desktop`

// ---- links ---------------------------------------------------------------------------------

/**
 * The Computer page's permanent address for this person, or null when their install can't sign them
 * in there (no Sign in with Slack, and they aren't on the tailnet). It holds no token, so it can
 * be bookmarked, and sits in a Slack button for as long as Slack keeps it.
 */
export function computerUrl(config: BotConfig, owner: Owner): string | null {
	const { tailnetUrl, tailnetUsers } = config.desktopViewer
	return (tailnetUrl && tailnetUsers.has(owner.userId)) || canSignIn(config)
		? `${viewerUrl(config, owner)}/computer`
		: null
}

/** Where this person opens the web app: their tailnet address if they're listed for it. */
function viewerUrl(config: BotConfig, owner: Owner): string {
	const { publicUrl, tailnetUrl, tailnetUsers } = config.desktopViewer
	return tailnetUrl && tailnetUsers.has(owner.userId) ? tailnetUrl : publicUrl
}

/**
 * Who's asking on the tailnet listener: `tailscale serve` sets the person's Tailscale login on
 * every request (replacing any the browser sent), and only it can reach that port.
 */
function tailnetOwner(
	config: BotConfig,
	teamId: string | undefined,
	request: Request,
): Owner | null {
	const login = request.headers.get("tailscale-user-login")
	if (!teamId || !login) return null
	for (const [userId, allowed] of config.desktopViewer.tailnetUsers)
		if (allowed === login) return { teamId, userId }
	return null
}

// ---- where people find their link ---------------------------------------------------------

/**
 * laddu's Home tab in Slack (private to each person, slack/home.ts) is where the link lives. Threads
 * only get a note the first time someone's laddu uses its computer, so links don't pile up.
 */

/** People who've had the note about their computer: `{ "team/user": ISO date }`. */
const introducedFile = `${paths.dataDir}/desktop-introduced.json`

/**
 * laddu started using its computer for someone: their Home tab shows it, and the very first time, they get a private note (in their DM with laddu) saying where to find it.
 */
export async function computerInUse(
	client: WebClient,
	config: BotConfig,
	target: Owner & { channel: string; threadTs?: string },
): Promise<void> {
	// An agent can still try `desktop exec` without one, from memory or an old conversation.
	if (!config.desktop) return
	await refreshHome(client, target).catch(error =>
		console.warn("[desktop] couldn't update the Home tab", error),
	)
	const key = `${target.teamId}/${target.userId}`
	const introduced =
		(await readJson<Record<string, string>>(introducedFile)) ?? {}
	if (introduced[key]) return
	await sendDesktopLink(
		client,
		config,
		target,
		`${systemName()} is using its computer for this.`,
	)
	await writeJsonPrivate(introducedFile, {
		...introduced,
		[key]: new Date().toISOString(),
	})
}

/**
 * Sends the person's link privately: durably in the current DM thread if they're already in a DM
 * with laddu, or by opening their DM with laddu when called from a channel or group DM (falling
 * back to an ephemeral message in `target.channel` only if opening the DM fails). Never posts
 * visibly in a shared channel or group thread: anyone there could open a one-time link.
 */
export async function sendDesktopLink(
	client: WebClient,
	config: BotConfig,
	target: Owner & { channel: string; threadTs?: string },
	lead?: string,
): Promise<"dm" | "thread" | "ephemeral"> {
	const url = computerUrl(config, target)
	const link =
		url ?? `${viewerUrl(config, target)}/open/${createLink(target)}`
	const message = noticeMessage({
		icon: ":desktop_computer:",
		title: `${systemName()}'s computer`,
		text: lead,
		link: { label: "Watch or take over", url: link },
		footer: url
			? "Only you can open it. The address stays the same, so you can bookmark it."
			: `Only for you. Signs you in once, within ${LINK_MINUTES} minutes.`,
	})
	if (target.channel.startsWith("D")) {
		await client.chat.postMessage({
			channel: target.channel,
			...(target.threadTs ? { thread_ts: target.threadTs } : {}),
			...message,
		})
		return "thread"
	}
	const dm = await client.conversations
		.open({ users: target.userId })
		.then(opened => opened.channel?.id)
		.catch(() => undefined)
	if (dm) {
		await client.chat.postMessage({
			channel: dm,
			...message,
		})
		return "dm"
	}
	await client.chat.postEphemeral({
		channel: target.channel,
		user: target.userId,
		...(target.threadTs ? { thread_ts: target.threadTs } : {}),
		...message,
	})
	return "ephemeral"
}

// ---- gateway -------------------------------------------------------------------------------

type Upstream = {
	container: string
	ip: string
	logins: Record<DesktopMode, string>
}
const PERSON_CACHE_MS = 5 * 60_000
const upstreams = new Map<string, { value: Upstream; at: number }>()
const UPSTREAM_CACHE_MS = 30_000

/** The person's container with its desktop running: its address and viewer logins. */
async function upstream(
	config: BotConfig,
	owner: Owner,
	fresh = false,
): Promise<Upstream> {
	const ownerKey = `${owner.teamId}/${owner.userId}`
	const cached = upstreams.get(ownerKey)
	if (!fresh && cached && Date.now() - cached.at < UPSTREAM_CACHE_MS)
		return cached.value
	const container = await ensureContainer(config, owner.teamId, owner.userId)
	await Bun.$`docker exec ${inConversation(container, null)} ${desktop()} start`.quiet()
	const ip = (
		await Bun.$`docker inspect --format ${"{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}"} ${container}`.text()
	).trim()
	const logins = JSON.parse(
		await Bun.$`docker exec ${container} cat ${`${CONTAINER_HOME}/.desktop/viewer.json`}`.text(),
	) as Record<DesktopMode, string>
	const value = { container, ip, logins }
	upstreams.set(ownerKey, { value, at: Date.now() })
	return value
}

/** Starts someone's desktop. Not from a turn: it serves every conversation, so it's in none of them. */
export async function startDesktop(
	config: BotConfig,
	owner: Owner,
): Promise<void> {
	const container = await ensureContainer(config, owner.teamId, owner.userId)
	await Bun.$`docker exec ${inConversation(container, null)} ${desktop()} start`.quiet()
}

/** Open viewer connections per container, and when the last one closed (for the idle check). */
const viewers = new Map<string, number>()
const lastViewed = new Map<string, number>()

/**
 * The page reports when the person takes or returns control, and every 10 s while they have it;
 * runtime/desktop treats 30 s without word as returned, so a closed tab or a bot restart can't
 * leave laddu waiting. laddu's actions wait meanwhile.
 */
const tellControl = (container: string, on: boolean) =>
	Bun.$`docker exec ${inConversation(container, null)} ${desktop()} control ${on ? "on" : "off"}`
		.quiet()
		.nothrow()

/**
 * laddu's pointer and actions for the page's laddu cursor (VIEWER_CONTROL), as server-sent events:
 * one `desktop events` process per container, shared by everyone watching it, and stopped when
 * the last page goes.
 */
type Feed = {
	process: ReturnType<typeof Bun.spawn>
	pages: Set<ReadableStreamDefaultController<Uint8Array>>
	/** The latest position, for pages that join later (it's only sent when it changes). */
	at?: Uint8Array
}
const feeds = new Map<string, Feed>()
const encoder = new TextEncoder()

function follow(
	container: string,
	page: ReadableStreamDefaultController<Uint8Array>,
): void {
	let feed = feeds.get(container)
	if (!feed) {
		const process = Bun.spawn(
			[
				"docker",
				"exec",
				...inConversation(container, null),
				desktop(),
				"events",
			],
			{ stdout: "pipe", stderr: "ignore" },
		)
		const started: Feed = { process, pages: new Set() }
		feeds.set(container, started)
		void (async () => {
			let rest = ""
			for await (const chunk of process.stdout as ReadableStream<Uint8Array>) {
				rest += new TextDecoder().decode(chunk)
				const lines = rest.split("\n")
				rest = lines.pop() ?? ""
				for (const line of lines)
					if (line.startsWith('{"t": "at"'))
						started.at = encoder.encode(`data: ${line}\n\n`)
				const message = encoder.encode(
					lines.map(line => `data: ${line}\n\n`).join(""),
				)
				for (const each of started.pages) each.enqueue(message)
			}
			if (feeds.get(container) === started) feeds.delete(container)
		})()
		feed = started
	}
	feed.pages.add(page)
	if (feed.at) page.enqueue(feed.at)
}

function unfollow(
	container: string,
	page: ReadableStreamDefaultController<Uint8Array>,
): void {
	const feed = feeds.get(container)
	if (!feed) return
	feed.pages.delete(page)
	if (feed.pages.size) return
	feeds.delete(container)
	feed.process.kill()
}

function eventStream(container: string): Response {
	let page: ReadableStreamDefaultController<Uint8Array>
	let ping: ReturnType<typeof setInterval>
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			page = controller
			follow(container, page)
			// Keeps proxies and tunnels from closing a quiet stream.
			ping = setInterval(
				() => controller.enqueue(encoder.encode(": ping\n\n")),
				15_000,
			)
		},
		cancel() {
			clearInterval(ping)
			unfollow(container, page)
		},
	})
	return new Response(stream, {
		headers: {
			"content-type": "text/event-stream",
			"cache-control": "no-store",
			"x-accel-buffering": "no",
		},
	})
}

type Socket = {
	url: string
	auth: string
	protocol?: string
	container: string
	owner: string
	backend?: WebSocket
	queue: (string | ArrayBuffer | Uint8Array)[]
}

/** Nobody else's page may frame laddu's: it could trick people into clicking on it. */
const HTML = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"content-security-policy": "frame-ancestors 'self'",
	"referrer-policy": "same-origin",
}

/**
 * A page instead of the app: laddu, what happened, and what to do (`action`: a link, or a button
 * that posts to `href`). It can show inside the Computer page's frame, so it opens in the whole tab.
 */
const page = (
	status: number,
	title: string,
	text: string,
	action?: { href: string; label: string; post?: boolean },
) =>
	new Response(
		named(
			`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${Bun.escapeHTML(systemName())}</title>${faviconLinks}${VIEWER_FONT}<style>body{margin:0}${NOTE_STYLE}</style><main class="laddu_screen"><div class="laddu_note"><img src="/_laddu/bot-mascot" alt=""><div><h1>${title}</h1><p>${text}</p>${!action ? "" : action.post ? `<form method="post" action="${action.href}" target="_top"><button class="laddu_button">${action.label}</button></form>` : `<a class="laddu_button" href="${action.href}" target="${action.href ? "_top" : "_self"}">${action.label}</a>`}</div></div></main></html>`,
		),
		{
			status,
			headers: HTML,
		},
	)

function cookie(request: Request, name: string): string | undefined {
	for (const part of request.headers.get("cookie")?.split(";") ?? []) {
		const [key, ...value] = part.trim().split("=")
		if (key === name) return value.join("=")
	}
}

/**
 * laddu's web address: signing in, the web app with the desktop viewer, and `slackOAuth` (Slack's
 * redirect back after someone connects their Slack account) at /slack/oauth. Started for either.
 * `slackHome` opens laddu's Home tab in Slack. `api` answers the app's /api requests
 * (src/web/skills.ts), from people already signed in and allowed. `about` says whether someone still belongs to the
 * workspace, and their name. `email` takes the inbound mail webhook (src/email/intake.ts).
 */
export function startDesktopGateway(
	config: BotConfig,
	slackOAuth?: (request: Request) => Promise<Response>,
	slackHome?: string,
	teamId?: string,
	about: (userId: string) => Promise<{
		active: boolean
		name: string
		picture?: string
	}> = async () => ({
		active: true,
		name: "",
	}),
	api: (
		request: Request,
		path: string,
		person: Owner,
	) => Promise<Response | null> = async () => null,
	email?: (request: Request) => Promise<Response>,
): { stop: () => void } | undefined {
	const { host, port, publicUrl, tailnetUrl, tailnetPort } =
		config.desktopViewer
	const origins = new Set(
		[publicUrl, tailnetUrl].flatMap(url =>
			url ? [new URL(url).origin] : [],
		),
	)
	const toSlack = slackHome
		? { href: slackHome, label: "Open laddu in Slack" }
		: undefined
	const again = { href: "/login", label: "Sign in with Slack" }

	const people = new Map<
		string,
		{ at: number; is: { active: boolean; name: string; picture?: string } }
	>()
	/** Checked on every request (Slack's part every few minutes): leaving the workspace ends access. */
	const mayOpen = async ({ userId }: Owner) => {
		if (config.allowedUsers !== "*" && !config.allowedUsers.has(userId))
			return null
		let known = people.get(userId)
		if (!known || Date.now() - known.at > PERSON_CACHE_MS) {
			known = { at: Date.now(), is: await about(userId) }
			people.set(userId, known)
		}
		return known.is.active ? known.is : null
	}
	const sockets = new Set<Bun.ServerWebSocket<Socket>>()

	/** `tailnet`: the listener behind `tailscale serve`, where Tailscale says who's asking. */
	const serve = (port: number, tailnet: boolean) => {
		const secure = ((tailnet && tailnetUrl) || publicUrl).startsWith(
			"https:",
		)
		const sessionCookie = (token: string, days = SESSION_DAYS) =>
			`${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86_400}${secure ? "; Secure" : ""}`
		const signedIn = async (person: Owner, next: string) =>
			new Response(null, {
				status: 303,
				headers: {
					location: next,
					"set-cookie": sessionCookie(await createSession(person)),
					"cache-control": "no-store",
				},
			})
		const notAllowed = () =>
			page(
				403,
				"You can’t use this laddu",
				"Ask whoever runs it to give you access.",
				toSlack,
			)
		return Bun.serve<Socket>({
			hostname: tailnet ? "127.0.0.1" : host,
			port,
			// The events stream stays open as long as the page does.
			idleTimeout: 0,
			async fetch(request, server) {
				const url = new URL(request.url)
				// First, so an address of their own has nothing of laddu's on it.
				const published = await artifactPage(
					config.artifacts,
					request,
					url,
				)
				if (published) return published
				if (
					url.pathname === "/slack/oauth" &&
					config.slackSignIn &&
					teamId &&
					isSignIn(request)
				) {
					const result = await finishSignIn(
						request,
						config.slackSignIn,
						teamId,
						name => cookie(request, name),
					)
					if (!("problem" in result))
						return (await mayOpen(result.person))
							? signedIn(result.person, result.next)
							: notAllowed()
					if (result.problem === "workspace")
						return page(
							403,
							"That’s a different workspace",
							"Sign in with the Slack workspace this laddu belongs to.",
							again,
						)
					return page(
						result.problem === "slack" ? 502 : 400,
						"You’re not signed in",
						result.problem === "cancelled"
							? "The sign-in was cancelled."
							: result.problem === "expired"
								? "That sign-in took too long, or started in another browser."
								: "Slack didn’t finish the sign-in.",
						again,
					)
				}
				if (url.pathname === "/slack/oauth" && slackOAuth)
					return slackOAuth(request)
				// Signed by the mail provider, not a browser: no session, and no Origin to check.
				if (url.pathname === EMAIL_PATH && email) return email(request)
				// The pictures people give laddu, for Slack to fetch (see appearance.ts).
				const picture = url.pathname.match(
					/^\/_laddu\/pictures\/([^/]+)$/,
				)?.[1]
				if (picture) {
					const path = pictureFile(decodeURIComponent(picture))
					return path && (await Bun.file(path).exists())
						? new Response(Bun.file(path), {
								headers: {
									"cache-control": "public, max-age=86400",
								},
							})
						: new Response("not found", { status: 404 })
				}
				const icon = favicon(url.pathname)
				if (icon) return icon
				const asset = url.pathname.match(/^\/_laddu\/([^/]+)$/)?.[1]
				if (asset && ASSET_NAMES.has(asset))
					return new Response(Bun.file(`${ASSETS}${asset}`), {
						headers: { "cache-control": "public, max-age=86400" },
					})
				if (asset === "bot-picture") return botPicture()
				if (asset === "bot-mascot") return botPicture("mascot")
				const file = asset && (await appFile(asset, request))
				if (file) return file

				// The cookie alone isn't enough to change anything or open a websocket: a page on another
				// site (or another localhost port) could send one with it. Only pages served here may.
				const websocket =
					request.headers.get("upgrade")?.toLowerCase() ===
					"websocket"
				if (
					(websocket ||
						(request.method !== "GET" &&
							request.method !== "HEAD")) &&
					!origins.has(request.headers.get("origin") ?? "")
				)
					return new Response("wrong origin", { status: 403 })

				const opened = url.pathname.match(/^\/open\/([^/]+)$/)?.[1]
				if (opened) {
					// Opening it only asks; the button uses it up. So a link preview can't.
					if (request.method === "POST") {
						const person = useLink(opened)
						if (person)
							return (await mayOpen(person))
								? signedIn(person, "/computer")
								: notAllowed()
					} else if (linkWorks(opened))
						return page(
							200,
							"Open laddu’s computer",
							"This signs you in on this browser.",
							{
								href: url.pathname,
								label: "Continue",
								post: true,
							},
						)
					// Links from before there was a sign-in still get people to the right place.
					if (canSignIn(config))
						return Response.redirect("/computer", 303)
					return page(
						403,
						"This link doesn’t work any more",
						"Links work once, for a few minutes. Get a new one from laddu’s Home tab in Slack.",
						toSlack,
					)
				}
				if (url.pathname === "/login" && canSignIn(config) && teamId)
					return startSignIn(
						config.slackSignIn!,
						teamId,
						safeNext(url.searchParams.get("next")),
					)
				if (url.pathname === "/signed-out")
					return page(
						200,
						"You’re signed out",
						"See you soon.",
						canSignIn(config) ? again : toSlack,
					)

				const token = cookie(request, COOKIE)
				const session = await readSession(token)
				const grant =
					session ??
					(tailnet ? tailnetOwner(config, teamId, request) : null)
				const profile = grant && (await mayOpen(grant))
				if (!grant || !profile) {
					// Opening a page goes straight to Slack's sign-in and back; anything else is refused.
					const navigating =
						request.headers.get("sec-fetch-dest") === "document"
					if (navigating && !grant && canSignIn(config))
						return Response.redirect(
							`/login?next=${encodeURIComponent(safeNext(url.pathname))}`,
							303,
						)
					if (url.pathname.startsWith("/api/") || websocket)
						return new Response("signed out", { status: 401 })
					if (grant) return notAllowed()
					return canSignIn(config)
						? page(
								401,
								"You’re signed out",
								"Sign in to open laddu’s computer.",
								again,
							)
						: page(
								401,
								"Open your computer from Slack",
								"Press Open computer on laddu’s Home tab in Slack to get a sign-in link.",
								toSlack,
							)
				}
				const owner = `${grant.teamId}/${grant.userId}`

				const first = config.desktop ? "/computer" : "/skills"
				if (
					url.pathname === "/" ||
					(url.pathname === "/computer" && !config.desktop)
				)
					return Response.redirect(first, 303)
				if (
					APP_PAGES.has(url.pathname) ||
					/^\/(skills|plugins)\/[a-z0-9-]+$/.test(url.pathname)
				)
					return new Response(await appPage(), {
						headers: {
							...HTML,
							...(session && token && (await renewSession(token))
								? { "set-cookie": sessionCookie(token) }
								: {}),
						},
					})
				if (url.pathname === "/api/me")
					return Response.json(
						{
							bot: systemName(),
							name: profile.name,
							picture: profile.picture ?? null,
							computer: config.desktop,
							artifacts: !!config.artifacts,
							// On the tailnet Tailscale says who they are: there's no session to end.
							canSignOut: !!session,
						},
						{ headers: { "cache-control": "no-store" } },
					)
				if (
					url.pathname === "/api/sign-out" &&
					request.method === "POST"
				) {
					const { everywhere } = (await request
						.json()
						.catch(() => ({}))) as { everywhere?: boolean }
					if (everywhere === true) {
						await endSessions(grant)
						for (const socket of sockets)
							if (socket.data.owner === owner) socket.close()
					} else if (token) await endSession(token)
					return new Response(null, {
						status: 204,
						headers: { "set-cookie": sessionCookie("", 0) },
					})
				}

				if (url.pathname.startsWith("/api/"))
					return (
						(await api(request, url.pathname, grant)) ??
						Response.json(
							{ error: "Nothing here." },
							{ status: 404 },
						)
					)
				const nothing = () =>
					page(404, "Nothing here", "This page doesn’t exist.", {
						href: first,
						label: "Go back",
					})
				if (!config.desktop) return nothing()

				if (
					url.pathname === "/_laddu/control" &&
					request.method === "POST"
				) {
					const { on } = (await request.json().catch(() => ({}))) as {
						on?: boolean
					}
					const target = await upstream(config, grant).catch(
						() => null,
					)
					if (!target) return new Response(null, { status: 502 })
					await tellControl(target.container, on === true)
					return new Response(null, { status: 204 })
				}

				if (url.pathname === "/_laddu/events") {
					const target = await upstream(config, grant).catch(
						() => null,
					)
					if (!target) return new Response(null, { status: 502 })
					return eventStream(target.container)
				}

				if (!url.pathname.startsWith(`${SCREEN}/`)) return nothing()
				// On its own the viewer has no controls: they're on the page that frames it.
				if (request.headers.get("sec-fetch-dest") === "document")
					return Response.redirect("/computer", 303)

				// KasmVNC navigates here after a graceful disconnect. Its static page has no
				// viewer to attach controls to. Only restart the desktop when asked.
				if (url.pathname === `${SCREEN}/disconnected.html`)
					return page(
						200,
						"Disconnected",
						"The connection to laddu’s computer closed. Reconnect to keep watching.",
						{ href: "/computer", label: "Reconnect" },
					)

				const forward = async (target: Upstream) => {
					// One login, which can use the mouse and keyboard: people only ever reach their own, and
					// the page keeps the viewer view-only until they take control.
					const auth = `Basic ${btoa(`drive:${target.logins.drive}`)}`
					const path = `${url.pathname.slice(SCREEN.length)}${url.search}`
					if (websocket) {
						const protocol = request.headers
							.get("sec-websocket-protocol")
							?.split(",")[0]
							?.trim()
						const upgraded = server.upgrade(request, {
							data: {
								url: `ws://${target.ip}:${DESKTOP_VIEWER_PORT}${path}`,
								auth,
								protocol,
								container: target.container,
								owner,
								queue: [],
							},
							headers: protocol
								? { "sec-websocket-protocol": protocol }
								: undefined,
						})
						return upgraded
							? undefined
							: new Response("upgrade failed", { status: 400 })
					}
					const headers = new Headers(request.headers)
					headers.set("authorization", auth)
					headers.set("accept-encoding", "identity")
					headers.delete("host")
					headers.delete("cookie")
					const response = await fetch(
						`http://${target.ip}:${DESKTOP_VIEWER_PORT}${path}`,
						{
							method: request.method,
							headers,
							body: request.body,
							redirect: "manual",
						},
					)
					if (
						!response.headers
							.get("content-type")
							?.startsWith("text/html")
					)
						return response
					const html = viewerPage(await response.text())
					const sent = new Headers(response.headers)
					sent.delete("content-length")
					sent.set(
						"content-security-policy",
						HTML["content-security-policy"],
					)
					return new Response(html, {
						status: response.status,
						headers: sent,
					})
				}

				try {
					return await forward(await upstream(config, grant))
				} catch {
					// Stopped since it was cached (idle), or the container was recreated: start it again.
					try {
						return await forward(
							await upstream(config, grant, true),
						)
					} catch (error) {
						console.warn("[desktop] viewer failed", error)
						return page(
							502,
							"Couldn’t start laddu’s computer",
							"It didn’t start in time. Wait a moment, then try again.",
							{ href: "", label: "Try again" },
						)
					}
				}
			},
			websocket: {
				open(socket) {
					const { data } = socket
					sockets.add(socket)
					viewers.set(
						data.container,
						(viewers.get(data.container) ?? 0) + 1,
					)
					// Bun's client takes headers, which the browser's can't: the login stays on this side.
					const backend = new WebSocket(data.url, {
						// KasmVNC refuses websockets without an Origin.
						headers: {
							authorization: data.auth,
							origin: new URL(data.url.replace(/^ws/, "http"))
								.origin,
						},
						protocols: data.protocol ? [data.protocol] : [],
					} as unknown as string[])
					backend.binaryType = "arraybuffer"
					backend.onopen = () => {
						for (const message of data.queue) backend.send(message)
						data.queue = []
					}
					backend.onmessage = event =>
						socket.send(event.data as string | ArrayBuffer)
					backend.onclose = () => socket.close()
					backend.onerror = () => socket.close()
					data.backend = backend
				},
				message(socket, message) {
					const { backend, queue } = socket.data
					if (backend?.readyState === WebSocket.OPEN)
						backend.send(message)
					else queue.push(message)
				},
				close(socket) {
					const { data } = socket
					sockets.delete(socket)
					data.backend?.close()
					viewers.set(
						data.container,
						Math.max(0, (viewers.get(data.container) ?? 1) - 1),
					)
					// Nobody watching any more: nobody can be in control either.
					if (!viewers.get(data.container))
						void tellControl(data.container, false)
					lastViewed.set(data.container, Date.now())
				},
			},
		})
	}
	const servers: ReturnType<typeof serve>[] = []
	try {
		servers.push(serve(port, false))
		if (tailnetUrl) servers.push(serve(tailnetPort, true))
	} catch (error) {
		// Most likely another bot process (another workspace) has the port: laddu still works, but
		// its links won't open. Each workspace needs its own DESKTOP_VIEWER_PORT.
		console.warn(
			`[desktop] couldn't start the viewer gateway on ${host}:${port}; links won't open (set DESKTOP_VIEWER_PORT):`,
			error instanceof Error ? error.message : error,
		)
		return
	}
	console.log(
		`[desktop] viewer gateway on ${host}:${port} (links: ${publicUrl})${tailnetUrl ? `; tailnet on 127.0.0.1:${tailnetPort} (${tailnetUrl})` : ""}`,
	)
	return { stop: () => servers.forEach(server => server.stop(true)) }
}

// ---- idle desktops -------------------------------------------------------------------------

/**
 * The earliest a desktop could have been idle for `idleMs`, from its `desktop status` now: one that
 * isn't running could start right away, one in use has the rest of its time left.
 */
export function nextIdleCheck(status: string, idleMs: number, now: number) {
	const idle = Number(status.match(/idle (\d+)s/)?.[1] ?? 0) * 1000
	return now + Math.max(0, idleMs - idle)
}

/** Stops desktops with no actions and no viewers for DESKTOP_IDLE_MINUTES. */
export function startDesktopReaper(config: BotConfig): void {
	const idleMs = config.desktopIdleMinutes * 60_000
	if (idleMs <= 0) return
	// Asking starts a process in the container, so each is asked again only once it could matter.
	const checkAt = new Map<string, number>()
	setInterval(async () => {
		const listing =
			await Bun.$`docker ps ${ownContainers} --format ${"{{.Names}}"}`
				.quiet()
				.nothrow()
				.text()
		const names = listing.split("\n").filter(Boolean)
		for (const name of checkAt.keys())
			if (!names.includes(name)) checkAt.delete(name)
		for (const name of names) {
			if (viewers.get(name)) continue
			if (Date.now() - (lastViewed.get(name) ?? 0) < idleMs) continue
			if (Date.now() < (checkAt.get(name) ?? 0)) continue
			const status =
				await Bun.$`docker exec ${inConversation(name, null)} ${desktop()} status`
					.quiet()
					.nothrow()
					.text()
			checkAt.set(name, nextIdleCheck(status, idleMs, Date.now()))
			const idle = Number(status.match(/idle (\d+)s/)?.[1] ?? -1)
			if (idle * 1000 < idleMs) continue
			await Bun.$`docker exec ${inConversation(name, null)} ${desktop()} stop`
				.quiet()
				.nothrow()
			console.log(
				`[desktop] stopped ${name}'s desktop (idle ${Math.round(idle / 60)} min)`,
			)
		}
	}, 60_000)
}
