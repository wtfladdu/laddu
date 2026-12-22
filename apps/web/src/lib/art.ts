/**
 * laddu, as SVG strings so React, Astro and the pile can all draw it. The body and the plain eyes
 * are the paths of `brand-source/laddu.svg`, unchanged: a different body would stop being the logo.
 * Skins only colour that body, faces only change what's on it, and extras leave the three bumps and
 * two feet showing.
 */
const BODY =
	"M351.949 326.635C333.168 297.238 335.617 267.024 353.582 246.609C372.364 226.195 397.678 224.561 416.459 231.094C432.791 236.81 445.857 251.509 451.573 271.923C444.223 245.793 447.49 219.662 462.188 200.064C479.337 176.383 503.834 168.217 525.065 172.3C547.93 175.566 565.078 193.531 572.427 215.579C578.96 235.994 574.061 260.491 567.528 281.723C580.593 258.041 596.925 242.526 617.34 239.26C637.754 235.177 658.169 244.16 671.234 261.308C687.566 282.539 681.85 312.753 663.885 335.617C747.994 387.879 801.072 471.171 810.871 556.096C824.753 672.051 767.592 761.059 652.453 802.705C663.885 837.002 657.353 861.499 631.222 872.931C613.257 881.097 589.576 877.014 574.877 866.399C561.812 856.6 556.912 841.085 556.096 824.753C513.633 828.836 476.887 826.386 436.874 821.486C434.424 848.434 422.175 866.399 402.577 873.748C383.796 880.281 360.115 877.014 346.233 866.399C329.085 853.333 328.268 828.019 338.067 798.622C243.343 764.325 192.715 695.732 188.632 605.091C182.099 489.952 247.426 386.246 351.949 326.635Z"
const LEFT =
	'<path d="M448.467 612.943C476.322 615.38 502.121 580.571 506.091 535.194C510.061 489.818 490.699 451.057 462.844 448.62C434.989 446.183 409.19 480.992 405.22 526.369C401.25 571.745 420.612 610.506 448.467 612.943Z"/>'
const RIGHT =
	'<path d="M580.593 615.707C608.555 615.707 631.222 577.684 631.222 530.782C631.222 483.879 608.555 445.856 580.593 445.856C552.632 445.856 529.965 483.879 529.965 530.782C529.965 577.684 552.632 615.707 580.593 615.707Z"/>'

const line = (d: string, width = 26) =>
	`<path d="${d}" fill="none" stroke="currentColor" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`
const look = (x: number, y: number) =>
	`<g transform="translate(${x} ${y})">${LEFT}${RIGHT}</g>`
const SMILE = line("M478 650Q518 690 558 650")
const FLAT = line("M484 668H552")
const FROWN = line("M480 684Q518 646 556 684")
const ARCS = line("M404 556Q454 470 504 556") + line("M532 556Q582 470 632 556")
const star = (x: number, y: number) =>
	`<path transform="translate(${x} ${y})" fill="#fff" stroke="currentColor" stroke-width="16" stroke-linejoin="round" d="M0-66 18-20 66-16 29 16 41 63 0 37-41 63-29 16-66-16-18-20Z"/>`
const heart = (x: number, y: number) =>
	`<path transform="translate(${x} ${y})" fill="#ff3d5e" d="M0 58C-78 6-62-52-28-52-12-52-4-42 0-32 4-42 12-52 28-52 62-52 78 6 0 58Z"/>`
const LIDS =
	'<path d="M404 528H508Q504 613 450 613Q404 610 404 528Z"/><path d="M530 528H631Q629 615 580 615Q532 612 530 528Z"/>'

export const FACES = {
	plain: LEFT + RIGHT,
	left: look(-58, 6),
	right: look(58, 6),
	up: look(8, -48),
	smiling: LEFT + RIGHT + line("M478 672Q518 708 558 672"),
	wink: LEFT + line("M532 548Q582 500 632 548") + SMILE,
	happy: ARCS + SMILE,
	delighted: `${ARCS}<path d="M462 626H574Q570 704 518 704Q466 704 462 626Z"/>`,
	cheeky: `${LEFT}${line("M634 500 546 536 634 572")}<path d="M466 640H570Q566 700 518 700Q470 700 466 640Z"/><path d="M500 676H552V716Q552 742 526 742T500 716Z" fill="#ff6f86"/>`,
	sleepy: line("M404 530Q454 584 504 530") + line("M532 530Q582 584 632 530"),
	surprised: `<g transform="translate(518 520) scale(1.1) translate(-518 -531)">${LEFT}${RIGHT}</g><ellipse cx="518" cy="680" rx="25" ry="31"/>`,
	focused: LIDS,
	sceptical: `${LEFT}<path d="M530 528H631Q629 615 580 615Q532 612 530 528Z"/>${line("M392 424Q446 380 506 412")}${line("M536 494 640 484")}${line("M488 676Q524 660 562 664")}`,
	unimpressed: LIDS + FLAT,
	cross: `${LIDS}${line("M392 470 502 512")}${line("M644 470 536 512")}${FROWN}`,
	worried: `${LEFT}${RIGHT}${line("M386 432 470 392")}${line("M650 432 566 392")}${line("M478 682Q498 660 518 678T558 674", 22)}`,
	starry: `${star(446, 530)}${star(592, 530)}<path d="M462 634H574Q570 706 518 706Q466 706 462 634Z"/>`,
	smitten: heart(446, 530) + heart(592, 530) + SMILE,
	dizzy:
		line("M414 492 494 572M494 492 414 572") +
		line("M542 492 622 572M622 492 542 572") +
		'<ellipse cx="518" cy="672" rx="24" ry="20"/>',
	giggling:
		line("M410 492 498 532 410 572") +
		line("M626 492 538 532 626 572") +
		'<path d="M466 632H570Q566 696 518 696Q470 696 466 632Z"/>',
	grinning: `${ARCS}<path d="M436 622H600Q592 706 518 706T436 622Z" fill="#fff" stroke="currentColor" stroke-width="16" stroke-linejoin="round"/><path d="M448 660H588M494 626V700M542 626V700" stroke="currentColor" stroke-width="10"/>`,
} as const

export type Face = keyof typeof FACES

/** A flat colour, or a drawing clipped to the body on top of one. */
const SKINS = {
	orange: ["#ff6a2b"],
	gold: ["#f4b35f"],
	coral: ["#f0774f"],
	red: ["#ff3b30"],
	pink: ["#ffa9b0"],
	rose: ["#ff6d9e"],
	lilac: ["#bda8ff"],
	violet: ["#9a6bff"],
	sky: ["#8fe9ff"],
	blue: ["#2f97ff"],
	mint: ["#8debb9"],
	green: ["#12d865"],
	lime: ["#d3f931"],
	yellow: ["#ffd23c"],
	cream: ["#ffe9c4"],
	teal: ["#26b8a8"],
	sunset: [
		"#ff8a5c",
		'<path fill="url(#ld-sunset)" d="M150 150H850V900H150Z"/>',
	],
	aurora: [
		"#9be8d8",
		'<path fill="url(#ld-aurora)" d="M150 150H850V900H150Z"/>',
	],
	spotted: [
		"#ffd9e4",
		'<g fill="#ff6d9e"><circle cx="270" cy="470" r="52"/><circle cx="720" cy="420" r="38"/><circle cx="330" cy="700" r="44"/><circle cx="740" cy="650" r="58"/><circle cx="520" cy="225" r="34"/><circle cx="540" cy="770" r="28"/><circle cx="405" cy="370" r="26"/></g>',
	],
	striped: [
		"#fff3d6",
		'<g stroke="#2f97ff" stroke-width="50"><path d="M150 400H850M150 510H340M690 510H850M150 620H340M690 620H850M150 730H850M150 840H850M300 230H760"/></g>',
	],
	painted: [
		"#c9f0ff",
		'<path fill="#4b6bff" d="M150 150H850V430Q800 500 752 432T660 420 560 408 470 398 380 430 300 420 230 470 150 440Z"/>',
	],
	zigzag: [
		"#ffe27a",
		'<path fill="none" stroke="#ff7a3d" stroke-width="44" d="m140 740 70-70 70 70 70-70 70 70 70-70 70 70 70-70 70 70 70-70 70 70M140 400l70-60 70 60 70-60 70 60 70-60 70 60 70-60 70 60 70-60 70 60"/>',
	],
	patched: [
		"#fff0da",
		'<path fill="#d99a63" d="M520 420C560 350 720 340 850 480V640C700 700 560 640 530 580ZM150 640C260 620 330 700 330 780L250 900H150ZM330 150H460V300L330 340Z"/>',
	],
} as const satisfies Record<string, readonly [string, string?]>

export type Skin = keyof typeof SKINS

const lens = (x: number) =>
	`<ellipse cx="${x}" cy="532" rx="66" ry="96" fill="#fff" fill-opacity=".28" stroke="#26232b" stroke-width="20"/>`

const EXTRAS = {
	headphones:
		'<path d="M196 540C150 60 850 60 806 540" fill="none" stroke="#2b2833" stroke-width="46"/><path d="M212 500C190 130 810 130 790 500" fill="none" stroke="#565064" stroke-width="12"/><rect x="142" y="452" width="96" height="212" rx="44" fill="#2b2833"/><rect x="764" y="452" width="96" height="212" rx="44" fill="#2b2833"/><rect x="164" y="486" width="26" height="144" rx="13" fill="#ff5f7e"/><rect x="812" y="486" width="26" height="144" rx="13" fill="#ff5f7e"/>',
	glasses: `${lens(448)}${lens(590)}<path d="M382 520 250 486M656 520 768 486" stroke="#26232b" stroke-width="18" stroke-linecap="round"/>`,
	sunglasses:
		'<path d="M350 462H512L526 478 540 462H702L692 560Q684 622 616 622 552 622 542 552L526 520 510 552Q500 622 436 622 368 622 360 560Z" fill="#1d1a22"/><path d="M352 474 236 452M700 474 782 452" stroke="#1d1a22" stroke-width="22" stroke-linecap="round"/><path d="m402 494-26 62M572 494l-26 62" stroke="#fff" stroke-opacity=".5" stroke-width="16" stroke-linecap="round"/>',
	monocle:
		'<circle cx="582" cy="532" r="100" fill="#fff" fill-opacity=".25" stroke="#c98a1b" stroke-width="20"/><path d="M660 596Q742 690 690 800" fill="none" stroke="#c98a1b" stroke-width="10"/>',
	headband:
		'<path d="M262 404Q500 292 742 404L770 446Q500 332 232 450Z" fill="#ff3b4e"/><path d="M752 412 850 372 838 438 868 500 764 444Z" fill="#d42038"/>',
	flower: '<g transform="translate(672 300)"><g fill="#fff" stroke="#e9d9e2" stroke-width="6"><circle cy="-52" r="38"/><circle cx="50" cy="-16" r="38"/><circle cx="31" cy="43" r="38"/><circle cx="-31" cy="43" r="38"/><circle cx="-50" cy="-16" r="38"/></g><circle r="30" fill="#ffc531"/></g>',
	sprout: '<path d="M512 184Q516 130 508 84" fill="none" stroke="#2c9a4b" stroke-width="20" stroke-linecap="round"/><path d="M508 92C440 96 400 50 398 4 462-2 508 34 508 92ZM510 104C526 44 576 20 634 30 630 84 578 118 510 104Z" fill="#43c767"/>',
	crown: '<path d="M412 196 392 62 460 118 512 34 566 118 634 62 614 196Q512 226 412 196Z" fill="#ffc531" stroke="#e59a12" stroke-width="12" stroke-linejoin="round"/><circle cx="512" cy="158" r="17" fill="#ff4a6b"/>',
	tophat: '<g transform="rotate(-10 512 180)"><rect x="432" y="26" width="160" height="150" rx="14" fill="#26232b"/><rect x="432" y="126" width="160" height="32" fill="#ff4a6b"/><rect x="372" y="164" width="280" height="34" rx="17" fill="#26232b"/></g>',
	partyhat:
		'<path d="M508 4 414 204Q512 238 606 204Z" fill="#8f5bff"/><path d="m482 62 62 22M454 122l120 40" stroke="#ffd23c" stroke-width="22"/><circle cx="508" cy="8" r="30" fill="#ffd23c"/>',
	moustache:
		'<path d="M518 652C486 616 430 626 418 676 392 690 372 676 368 654 356 726 470 746 518 690 566 746 680 726 668 654 664 676 644 690 618 676 606 626 550 616 518 652Z" fill="#3a2218"/>',
	bandage:
		'<g transform="translate(300 420) rotate(-32)"><rect x="-74" y="-29" width="148" height="58" rx="29" fill="#ffcfa3" stroke="#e5a874" stroke-width="7"/><rect x="-26" y="-29" width="52" height="58" fill="#f3b27e"/></g>',
	blush: '<g fill="#ff5f7e" fill-opacity=".55"><ellipse cx="356" cy="634" rx="48" ry="27"/><ellipse cx="684" cy="634" rx="48" ry="27"/></g>',
	scarf: '<path d="M228 716Q500 838 780 706L800 660Q828 700 786 754 500 884 220 762 178 718 204 664Z" fill="#ee394b"/><path d="M628 772 716 742 748 880 700 868 664 902Z" fill="#c9263d"/>',
} as const

export type Extra = keyof typeof EXTRAS

/** Extras that sit above the bumps, so the pile gives them room. */
const TALL: Partial<Record<Extra, number>> = {
	sprout: 0,
	crown: 34,
	tophat: 14,
	partyhat: 0,
	headphones: 150,
}

export interface Look {
	name: string
	face: Face
	skin: Skin
	extra?: Extra
	/** A little wider or taller than the logo, as people are. */
	build?: "wide" | "tall"
}

/** Shared by every drawing that uses them. Same id, same content, so repeats are harmless. */
const DEFS = `<defs><clipPath id="ld-body"><path d="${BODY}"/></clipPath><linearGradient id="ld-sunset" x1="0" y1="0" x2=".7" y2="1"><stop stop-color="#ffd86b"/><stop offset=".45" stop-color="#ff7a59"/><stop offset="1" stop-color="#c55bff"/></linearGradient><linearGradient id="ld-aurora" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#d6ff9a"/><stop offset=".5" stop-color="#6fe3dc"/><stop offset="1" stop-color="#a98bff"/></linearGradient></defs>`

export function ladduSvg({
	face,
	skin,
	extra,
}: Pick<Look, "face" | "skin" | "extra">) {
	const [fill, pattern]: readonly [string, string?] = SKINS[skin]
	return `<svg viewBox="180 164 640 720" preserveAspectRatio="none" aria-hidden="true">${pattern ? DEFS : ""}<path d="${BODY}" fill="${fill}"/>${pattern ? `<g clip-path="url(#ld-body)">${pattern}</g>` : ""}<g class="face" fill="#231f23" color="#231f23">${FACES[face]}</g>${extra ? EXTRAS[extra] : ""}</svg>`
}

type Point = readonly [number, number]
const HULL: readonly Point[] = [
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
]

/** The outline, in percent of the drawing's box. What sits on top counts too. */
export function ladduHull(extra?: Extra): Point[] {
	const top = extra && TALL[extra]
	const points =
		top === undefined
			? HULL
			: [...HULL, [250, top - 164] as const, [410, top - 164] as const]
	return points.map(([x, y]) => [x / 6.4, y / 7.2])
}

/** Their order is the order they fall in, so neighbours look different. */
export const LOOKS: readonly Look[] = [
	{ name: "Happy", face: "happy", skin: "orange" },
	{ name: "Sceptical", face: "sceptical", skin: "lilac" },
	{
		name: "On a call",
		face: "delighted",
		skin: "violet",
		extra: "headphones",
	},
	{ name: "Sleepy", face: "sleepy", skin: "gold" },
	{ name: "Starstruck", face: "starry", skin: "blue", build: "wide" },
	{ name: "Bookish", face: "smiling", skin: "mint", extra: "glasses" },
	{ name: "Cross", face: "cross", skin: "red" },
	{ name: "Painted", face: "smiling", skin: "painted" },
	{ name: "Off duty", face: "happy", skin: "yellow", extra: "sunglasses" },
	{ name: "Surprised", face: "surprised", skin: "sky", build: "tall" },
	{ name: "In bloom", face: "giggling", skin: "pink", extra: "flower" },
	{ name: "Unimpressed", face: "unimpressed", skin: "green" },
	{ name: "Royal", face: "wink", skin: "sunset", extra: "crown" },
	{ name: "Smitten", face: "smitten", skin: "cream" },
	{ name: "Warming up", face: "cheeky", skin: "teal", extra: "headband" },
	{ name: "Spotted", face: "plain", skin: "spotted" },
	{ name: "Growing", face: "up", skin: "lime", extra: "sprout" },
	{ name: "Distinguished", face: "plain", skin: "coral", extra: "moustache" },
	{ name: "Dreamy", face: "happy", skin: "aurora", build: "wide" },
	{ name: "Striped", face: "left", skin: "striped" },
	{ name: "Dapper", face: "smiling", skin: "rose", extra: "tophat" },
	{ name: "Dizzy", face: "dizzy", skin: "gold", extra: "bandage" },
	{ name: "Festive", face: "grinning", skin: "zigzag", extra: "partyhat" },
	{ name: "Wrapped up", face: "focused", skin: "sky", extra: "scarf" },
	{ name: "Worried", face: "worried", skin: "yellow", build: "tall" },
	{ name: "Inspecting", face: "sceptical", skin: "cream", extra: "monocle" },
	{ name: "Patched", face: "wink", skin: "patched" },
	{ name: "Bashful", face: "sleepy", skin: "pink", extra: "blush" },
	{ name: "Grinning", face: "grinning", skin: "orange", build: "wide" },
	{ name: "Shy", face: "left", skin: "violet", extra: "blush" },
]
