/**
 * laddu and the things it makes, as SVG strings so React, Astro and the pile can all draw them.
 * The body and the plain eyes are the paths of `brand-source/laddu.svg`, unchanged. Expressions
 * only swap the eyes and add small marks; a different body would stop being the logo.
 */
const BODY =
	"M351.949 326.635C333.168 297.238 335.617 267.024 353.582 246.609C372.364 226.195 397.678 224.561 416.459 231.094C432.791 236.81 445.857 251.509 451.573 271.923C444.223 245.793 447.49 219.662 462.188 200.064C479.337 176.383 503.834 168.217 525.065 172.3C547.93 175.566 565.078 193.531 572.427 215.579C578.96 235.994 574.061 260.491 567.528 281.723C580.593 258.041 596.925 242.526 617.34 239.26C637.754 235.177 658.169 244.16 671.234 261.308C687.566 282.539 681.85 312.753 663.885 335.617C747.994 387.879 801.072 471.171 810.871 556.096C824.753 672.051 767.592 761.059 652.453 802.705C663.885 837.002 657.353 861.499 631.222 872.931C613.257 881.097 589.576 877.014 574.877 866.399C561.812 856.6 556.912 841.085 556.096 824.753C513.633 828.836 476.887 826.386 436.874 821.486C434.424 848.434 422.175 866.399 402.577 873.748C383.796 880.281 360.115 877.014 346.233 866.399C329.085 853.333 328.268 828.019 338.067 798.622C243.343 764.325 192.715 695.732 188.632 605.091C182.099 489.952 247.426 386.246 351.949 326.635Z"
const LEFT =
	'<path d="M448.467 612.943C476.322 615.38 502.121 580.571 506.091 535.194C510.061 489.818 490.699 451.057 462.844 448.62C434.989 446.183 409.19 480.992 405.22 526.369C401.25 571.745 420.612 610.506 448.467 612.943Z"/>'
const RIGHT =
	'<path d="M580.593 615.707C608.555 615.707 631.222 577.684 631.222 530.782C631.222 483.879 608.555 445.856 580.593 445.856C552.632 445.856 529.965 483.879 529.965 530.782C529.965 577.684 552.632 615.707 580.593 615.707Z"/>'

const line = (d: string) =>
	`<path d="${d}" fill="none" stroke="currentColor" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>`
const look = (x: number, y: number) =>
	`<g transform="translate(${x} ${y})">${LEFT}${RIGHT}</g>`
const SMILE = line("M478 650Q518 690 558 650")
const ARCS = line("M404 556Q454 470 504 556") + line("M532 556Q582 470 632 556")

export const FACES = {
	plain: LEFT + RIGHT,
	left: look(-58, 6),
	right: look(58, 6),
	up: look(8, -48),
	wink: LEFT + line("M532 548Q582 500 632 548") + SMILE,
	happy: ARCS + SMILE,
	delighted: `${ARCS}<path d="M462 626H574Q570 704 518 704Q466 704 462 626Z"/>`,
	sleepy: line("M404 530Q454 584 504 530") + line("M532 530Q582 584 632 530"),
	surprised: `<g transform="translate(518 520) scale(1.1) translate(-518 -531)">${LEFT}${RIGHT}</g><ellipse cx="518" cy="680" rx="25" ry="31"/>`,
	focused: `<path d="M404 528H508Q504 613 450 613Q404 610 404 528Z"/><path d="M530 528H631Q629 615 580 615Q532 612 530 528Z"/>`,
} as const

export type Face = keyof typeof FACES
/** `tile` is the logo itself. The others stand alone, so they need a body that shows on a light page. */
export type Tone = "tile" | "orange" | "marigold" | "cream"

const TONES: Record<Exclude<Tone, "tile">, string> = {
	orange: 'fill="#ff5a1c"',
	marigold: 'fill="#ffab2e"',
	cream: 'fill="#fff1cf" stroke="#f0b561" stroke-width="12"',
}

const face = (name: Face) =>
	`<g class="face" fill="#2d1b12" color="#2d1b12">${FACES[name]}</g>`

export function ladduSvg(name: Face = "plain", tone: Tone = "orange") {
	if (tone === "tile")
		return `<svg viewBox="0 0 1024 1024" aria-hidden="true"><path d="M819.853 0H204.147C91.3996 0 0 91.3996 0 204.147V819.853C0 932.6 91.3996 1024 204.147 1024H819.853C932.6 1024 1024 932.6 1024 819.853V204.147C1024 91.3996 932.6 0 819.853 0Z" fill="#ff3f00"/><path d="${BODY}" fill="#fff7df"/>${face(name)}</svg>`
	return `<svg viewBox="180 164 640 720" aria-hidden="true"><path d="${BODY}" ${TONES[tone]}/>${face(name)}</svg>`
}

type Point = readonly [number, number]
export interface Shape {
	/** The drawing's box, in its own units. `hull` uses the same units. */
	w: number
	h: number
	hull: readonly Point[]
	/** Width next to a laddu's. */
	scale: number
}

const box = (
	x: number,
	y: number,
	w: number,
	h: number,
	r: number,
): Point[] => {
	const c = r * 0.3
	return [
		[x + r, y],
		[x + w - r, y],
		[x + w - c, y + c],
		[x + w, y + r],
		[x + w, y + h - r],
		[x + w - c, y + h - c],
		[x + w - r, y + h],
		[x + r, y + h],
		[x + c, y + h - c],
		[x, y + h - r],
		[x, y + r],
		[x + c, y + c],
	]
}

export const TILE: Shape = {
	w: 1024,
	h: 1024,
	hull: box(0, 0, 1024, 1024, 204),
	scale: 0.98,
}
export const FREE: Shape = {
	w: 640,
	h: 720,
	hull: [
		[285, 28],
		[345, 8],
		[395, 50],
		[495, 100],
		[575, 235],
		[630, 385],
		[620, 505],
		[550, 600],
		[470, 690],
		[430, 713],
		[190, 713],
		[150, 690],
		[60, 590],
		[10, 460],
		[25, 310],
		[90, 200],
		[155, 90],
	],
	scale: 1,
}

/** What laddu makes and uses. */
export const THINGS: Record<string, Shape & { svg: string }> = {
	spreadsheet: {
		w: 100,
		h: 100,
		scale: 0.86,
		hull: box(2, 2, 96, 96, 20),
		svg: '<rect x="2" y="2" width="96" height="96" rx="20" fill="#2f8f5b"/><rect x="18" y="20" width="64" height="60" rx="8" fill="#f2fbe9"/><path d="M18 36h64V28a8 8 0 0 0-8-8H26a8 8 0 0 0-8 8z" fill="#a9dca0"/><path d="M39 20v60M18 36h64M18 51h64M18 66h64" stroke="#2f8f5b" stroke-width="4"/>',
	},
	"pull request": {
		w: 100,
		h: 100,
		scale: 0.82,
		hull: box(2, 2, 96, 96, 24),
		svg: '<rect x="2" y="2" width="96" height="96" rx="24" fill="#6b4bc4"/><g fill="none" stroke="#fff7df" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"><circle cx="31" cy="29" r="8"/><circle cx="31" cy="71" r="8"/><circle cx="69" cy="71" r="8"/><path d="M31 37v26M69 63V43q0-13-13-13h-6M58 20 48 30l10 10"/></g>',
	},
	browser: {
		w: 130,
		h: 100,
		scale: 1.12,
		hull: box(2, 2, 126, 96, 15),
		svg: '<rect x="2" y="2" width="126" height="96" rx="15" fill="#3d2417"/><path d="M9 27h112v55a9 9 0 0 1-9 9H18a9 9 0 0 1-9-9z" fill="#fff7df"/><g fill="#ffab2e"><circle cx="17" cy="15" r="4"/><circle cx="29" cy="15" r="4"/></g><rect x="40" y="10" width="76" height="10" rx="5" fill="#76503b"/><rect x="19" y="37" width="40" height="44" rx="6" fill="#ffc98f"/><path d="M69 43h42M69 56h34" stroke="#3d2417" stroke-width="6" stroke-linecap="round"/><rect x="66" y="68" width="32" height="13" rx="6.5" fill="#ff5a1c"/>',
	},
	key: {
		w: 130,
		h: 64,
		scale: 1.1,
		hull: [
			[14, 8],
			[32, 2],
			[52, 8],
			[62, 20],
			[126, 24],
			[128, 42],
			[106, 60],
			[88, 60],
			[32, 62],
			[14, 56],
			[2, 42],
			[2, 22],
		],
		svg: '<path fill-rule="evenodd" d="M32 2a30 30 0 1 1 0 60 30 30 0 0 1 0-60m-6 21a9 9 0 1 0 0 18 9 9 0 0 0 0-18" fill="#f29a17"/><path d="M56 24h66q6 0 6 6v5q0 6-6 6h-15v13q0 5-5 5h-5q-5 0-5-5V41H56z" fill="#f29a17"/>',
	},
	reminder: {
		w: 100,
		h: 100,
		scale: 0.86,
		hull: [
			[42, 2],
			[58, 2],
			[76, 18],
			[84, 40],
			[96, 70],
			[92, 80],
			[62, 96],
			[38, 96],
			[8, 80],
			[4, 70],
			[16, 40],
			[24, 18],
		],
		svg: '<path d="M38 82h24q0 15-12 15T38 82" fill="#8c1f38"/><path d="M50 2q7 0 8 9 23 7 24 34 1 19 12 25 4 4 2 8t-7 4H11q-5 0-7-4t2-8q11-6 12-25 1-27 24-34 1-9 8-9" fill="#e4476a"/><path d="M34 32q-6 7-6 18" fill="none" stroke="#ffc3cf" stroke-width="6" stroke-linecap="round"/>',
	},
	chart: {
		w: 110,
		h: 96,
		scale: 0.98,
		hull: box(2, 2, 106, 92, 18),
		svg: '<rect x="2" y="2" width="106" height="92" rx="18" fill="#2b78c5"/><g stroke-width="15" stroke-linecap="round"><path d="M28 72V58" stroke="#bfe0ff"/><path d="M55 72V42" stroke="#fff7df"/><path d="M82 72V26" stroke="#ffc24d"/></g>',
	},
	document: {
		w: 84,
		h: 104,
		scale: 0.74,
		hull: [
			[14, 2],
			[54, 2],
			[82, 30],
			[82, 90],
			[70, 102],
			[14, 102],
			[2, 90],
			[2, 14],
		],
		svg: '<path d="M14 2h40l28 28v60q0 12-12 12H14Q2 102 2 90V14Q2 2 14 2" fill="#fffdf6" stroke="#e8c79b" stroke-width="3"/><path d="M54 2l28 28H62q-8 0-8-8z" fill="#ffc98f"/><path d="M19 47h46M19 62h46M19 77h28" stroke="#a9765a" stroke-width="6" stroke-linecap="round"/>',
	},
}

export const thingSvg = (name: string) => {
	const thing = THINGS[name]!
	return `<svg viewBox="0 0 ${thing.w} ${thing.h}" aria-hidden="true">${thing.svg}</svg>`
}
