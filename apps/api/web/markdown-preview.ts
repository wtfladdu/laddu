import { insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown"
import {
	syntaxTree,
	HighlightStyle,
	syntaxHighlighting,
} from "@codemirror/language"
import {
	Compartment,
	EditorState,
	type Extension,
	Prec,
	type Range,
} from "@codemirror/state"
import {
	Decoration,
	type DecorationSet,
	EditorView,
	keymap,
	ViewPlugin,
	type ViewUpdate,
	WidgetType,
} from "@codemirror/view"
import { tags } from "@lezer/highlight"
import type { SyntaxNode } from "@lezer/common"

export type EditorMode = "live" | "source"

export const modeCompartment = new Compartment()

// ---------------------------------------------------------------------------
// Widgets for Obsidian-style Live Preview
// ---------------------------------------------------------------------------

class BulletWidget extends WidgetType {
	readonly depth: number
	constructor(depth: number) {
		super()
		this.depth = depth
	}
	eq(other: BulletWidget) {
		return this.depth === other.depth
	}
	toDOM() {
		const wrap = document.createElement("span")
		wrap.className = "cm-md-bullet-wrap"
		wrap.style.width = `${this.depth * 22 + 22}px`
		const dot = document.createElement("span")
		dot.className = `cm-md-bullet-dot cm-md-bullet-d${Math.min(this.depth, 2)}`
		dot.setAttribute("aria-hidden", "true")
		wrap.appendChild(dot)
		return wrap
	}
	ignoreEvent() {
		return false
	}
}

class OrderedMarkWidget extends WidgetType {
	readonly label: string
	readonly depth: number
	readonly widthPx: number
	constructor(label: string, depth: number, widthPx: number) {
		super()
		this.label = label
		this.depth = depth
		this.widthPx = widthPx
	}
	eq(other: OrderedMarkWidget) {
		return (
			this.label === other.label &&
			this.depth === other.depth &&
			this.widthPx === other.widthPx
		)
	}
	toDOM() {
		const wrap = document.createElement("span")
		wrap.className = "cm-md-ordered-wrap"
		wrap.style.width = `${this.widthPx}px`
		wrap.textContent = this.label
		return wrap
	}
	ignoreEvent() {
		return false
	}
}

class CheckboxWidget extends WidgetType {
	readonly checked: boolean
	readonly pos: number
	readonly depth: number
	constructor(checked: boolean, pos: number, depth: number) {
		super()
		this.checked = checked
		this.pos = pos
		this.depth = depth
	}
	eq(other: CheckboxWidget) {
		return (
			this.checked === other.checked &&
			this.pos === other.pos &&
			this.depth === other.depth
		)
	}
	toDOM(view: EditorView) {
		const wrap = document.createElement("span")
		wrap.className = "cm-md-checkbox-wrap"
		wrap.style.width = `${this.depth * 22 + 26}px`

		const input = document.createElement("input")
		input.type = "checkbox"
		input.checked = this.checked
		input.className = "cm-md-checkbox"
		input.setAttribute(
			"aria-label",
			this.checked ? "Mark task incomplete" : "Mark task complete",
		)
		input.addEventListener("mousedown", e => {
			e.preventDefault()
			const next = this.checked ? "[ ]" : "[x]"
			view.dispatch({
				changes: { from: this.pos, to: this.pos + 3, insert: next },
			})
		})

		wrap.appendChild(input)
		return wrap
	}
	ignoreEvent(e: Event) {
		return e.type === "mousedown" || e.type === "click"
	}
}

class HrWidget extends WidgetType {
	eq() {
		return true
	}
	toDOM() {
		const el = document.createElement("span")
		el.className = "cm-md-hr"
		el.setAttribute("aria-hidden", "true")
		return el
	}
	ignoreEvent() {
		return false
	}
}

// ---------------------------------------------------------------------------
// Selection helpers
// ---------------------------------------------------------------------------

function selectionTouches(
	state: EditorState,
	from: number,
	to: number,
	focused: boolean,
): boolean {
	if (!focused) return false
	for (const r of state.selection.ranges) {
		if (r.from <= to && r.to >= from) return true
	}
	return false
}

function selectionOnLine(
	state: EditorState,
	lineFrom: number,
	lineTo: number,
	focused: boolean,
): boolean {
	if (!focused) return false
	for (const r of state.selection.ranges) {
		if (r.from <= lineTo && r.to >= lineFrom) return true
	}
	return false
}

function listDepthOf(node: SyntaxNode): number {
	let depth = -1
	let cur: SyntaxNode | null = node.parent
	while (cur) {
		if (cur.name === "BulletList" || cur.name === "OrderedList") depth++
		cur = cur.parent
	}
	return Math.max(0, depth)
}

function findDirectChild(node: SyntaxNode, name: string): SyntaxNode | null {
	let child = node.firstChild
	while (child) {
		if (child.name === name) return child
		child = child.nextSibling
	}
	return null
}

function findDirectChildren(node: SyntaxNode, name: string): SyntaxNode[] {
	const out: SyntaxNode[] = []
	let child = node.firstChild
	while (child) {
		if (child.name === name) out.push(child)
		child = child.nextSibling
	}
	return out
}

/**
 * Where a list line's own text starts, after its marker ("  2. ", "- [ ] "), or null when it has no
 * finished marker yet ("-" and "1." may still turn into something else).
 */
function listTextStart(state: EditorState, item: SyntaxNode): number | null {
	const mark = findDirectChild(item, "ListMark")
	const task = findDirectChild(item, "Task")
	const last = (task && findDirectChild(task, "TaskMarker")) ?? mark
	if (!last || state.doc.sliceString(last.to, last.to + 1) !== " ")
		return null
	return last.to + 1
}

/** The marker the cursor is in or before, on a list line: it's drawn as one piece, so no typing in it. */
function markerAt(
	state: EditorState,
	pos: number,
): { from: number; to: number } | null {
	const line = state.doc.lineAt(pos)
	const at = /^[\s>]*(?=(?:[-*+]|\d{1,9}[.)]) )/.exec(line.text)
	if (!at) return null
	const mark = syntaxTree(state).resolveInner(line.from + at[0].length, 1)
	if (mark.name !== "ListMark" || !mark.parent) return null
	const to = listTextStart(state, mark.parent)
	return to === null || pos > to ? null : { from: line.from, to }
}

/**
 * A list line looks the same with the cursor on it, so nothing jumps: its marker stays drawn, the
 * cursor steps over it, and Backspace right after it makes the line plain text.
 */
const listMarkers: Extension = [
	EditorState.transactionFilter.of(tr => {
		const next = tr.newSelection.main
		if (tr.docChanged || !tr.selection || !next.empty) return tr
		const marker = markerAt(tr.startState, next.head)
		if (!marker || next.head === marker.to) return tr
		const leaving =
			tr.startState.selection.main.head === marker.to &&
			!tr.isUserEvent("select.pointer") &&
			marker.from > 0
		return [
			tr,
			{
				selection: { anchor: leaving ? marker.from - 1 : marker.to },
				sequential: true,
			},
		]
	}),
	// A marker just added in front of the cursor (the list buttons, undo).
	EditorView.updateListener.of(({ docChanged, state, view }) => {
		const { head, empty } = state.selection.main
		const marker = docChanged && empty && markerAt(state, head)
		if (marker && head < marker.to)
			view.dispatch({ selection: { anchor: marker.to } })
	}),
	Prec.highest(
		keymap.of([
			{
				// Enter on an empty item ends the list.
				key: "Enter",
				run: insertNewlineContinueMarkupCommand({
					nonTightLists: false,
				}),
			},
			{
				key: "Backspace",
				run(view) {
					const { head, empty } = view.state.selection.main
					const marker = empty && markerAt(view.state, head)
					if (!marker || head !== marker.to) return false
					view.dispatch({
						changes: marker,
						userEvent: "delete.backward",
					})
					return true
				},
			},
		]),
	),
]

function safeUrl(raw: string): string | null {
	const trimmed = raw.trim()
	if (/^https?:\/\//i.test(trimmed)) return trimmed
	return null
}

// ---------------------------------------------------------------------------
// Live Preview ViewPlugin
// ---------------------------------------------------------------------------

function buildLiveDecorations(view: EditorView): DecorationSet {
	const { state } = view
	const doc = state.doc
	const focused = view.hasFocus
	const decos: Range<Decoration>[] = []
	const replacedRanges: Array<[number, number]> = []
	const styledLines = new Set<number>()

	const addReplace = (from: number, to: number, deco: Decoration) => {
		if (from >= to) return
		if (doc.lineAt(from).number !== doc.lineAt(to).number) return
		for (const [rf, rt] of replacedRanges) {
			if (from < rt && to > rf) return
		}
		replacedRanges.push([from, to])
		decos.push(deco.range(from, to))
	}

	const addMark = (
		from: number,
		to: number,
		className: string,
		attributes?: Record<string, string>,
	) => {
		if (from >= to) return
		decos.push(
			Decoration.mark({ class: className, attributes }).range(from, to),
		)
	}

	const hideDeco = Decoration.replace({})

	for (const { from: vFrom, to: vTo } of view.visibleRanges) {
		syntaxTree(state).iterate({
			from: vFrom,
			to: vTo,
			enter(ref) {
				const node = ref.node
				const name = node.name

				// 1. ATX Headings (# through ######)
				if (name.startsWith("ATXHeading")) {
					const level = Number(name.slice("ATXHeading".length)) || 1
					const line = doc.lineAt(node.from)
					const active = selectionOnLine(
						state,
						line.from,
						line.to,
						focused,
					)
					decos.push(
						Decoration.line({
							class: `cm-md-h cm-md-h${level}`,
						}).range(line.from),
					)

					const mark = findDirectChild(node, "HeaderMark")
					if (mark && mark.from === line.from) {
						const afterMark =
							mark.to < line.to &&
							doc.sliceString(mark.to, mark.to + 1) === " "
								? mark.to + 1
								: mark.to
						if (active) {
							addMark(
								mark.from,
								afterMark,
								"cm-md-syntax cm-md-header-mark",
							)
						} else {
							addReplace(mark.from, afterMark, hideDeco)
						}
					}
					return
				}

				// 2. Blockquotes
				if (name === "Blockquote") {
					const firstLine = doc.lineAt(node.from).number
					const lastLine = doc.lineAt(node.to).number
					for (let ln = firstLine; ln <= lastLine; ln++) {
						const line = doc.line(ln)
						const classes = ["cm-md-blockquote"]
						if (ln === firstLine)
							classes.push("cm-md-blockquote-first")
						if (ln === lastLine)
							classes.push("cm-md-blockquote-last")
						decos.push(
							Decoration.line({ class: classes.join(" ") }).range(
								line.from,
							),
						)
					}
					return
				}

				if (name === "QuoteMark") {
					const line = doc.lineAt(node.from)
					const active = selectionOnLine(
						state,
						line.from,
						line.to,
						focused,
					)
					const afterMark =
						node.to < line.to &&
						doc.sliceString(node.to, node.to + 1) === " "
							? node.to + 1
							: node.to
					if (active) {
						addMark(
							node.from,
							afterMark,
							"cm-md-syntax cm-md-quote-mark",
						)
					} else {
						addReplace(node.from, afterMark, hideDeco)
					}
					return
				}

				// 3. List items (bullet, task, ordered)
				if (name === "ListItem") {
					const line = doc.lineAt(node.from)
					if (styledLines.has(line.number)) return
					styledLines.add(line.number)

					const depth = listDepthOf(node)
					const mark = findDirectChild(node, "ListMark")
					const task = findDirectChild(node, "Task")
					const taskMarker = task
						? findDirectChild(task, "TaskMarker")
						: null
					const active =
						listTextStart(state, node) === null &&
						selectionOnLine(state, line.from, line.to, focused)

					if (mark && taskMarker) {
						const isChecked = /\[[xX]\]/.test(
							doc.sliceString(taskMarker.from, taskMarker.to),
						)
						const indentPx = depth * 22 + 26
						decos.push(
							Decoration.line({
								class: isChecked
									? "cm-md-list-line cm-md-task-done"
									: "cm-md-list-line",
								attributes: active
									? undefined
									: { style: `--md-hang: ${indentPx}px` },
							}).range(line.from),
						)
						const afterTask =
							taskMarker.to < line.to &&
							doc.sliceString(
								taskMarker.to,
								taskMarker.to + 1,
							) === " "
								? taskMarker.to + 1
								: taskMarker.to
						if (!active) {
							addReplace(
								line.from,
								afterTask,
								Decoration.replace({
									widget: new CheckboxWidget(
										isChecked,
										taskMarker.from,
										depth,
									),
								}),
							)
						} else {
							addMark(mark.from, taskMarker.to, "cm-md-syntax")
						}
						return
					}

					if (mark) {
						const markText = doc.sliceString(mark.from, mark.to)
						const isBullet =
							markText === "-" ||
							markText === "*" ||
							markText === "+"
						const afterMark =
							mark.to < line.to &&
							doc.sliceString(mark.to, mark.to + 1) === " "
								? mark.to + 1
								: mark.to

						if (isBullet) {
							const indentPx = depth * 22 + 22
							if (!active) {
								decos.push(
									Decoration.line({
										class: "cm-md-list-line cm-md-bullet-line",
										attributes: {
											style: `--md-hang: ${indentPx}px`,
										},
									}).range(line.from),
								)
								addReplace(
									line.from,
									afterMark,
									Decoration.replace({
										widget: new BulletWidget(depth),
									}),
								)
							} else {
								decos.push(
									Decoration.line({
										class: "cm-md-list-line-raw",
										attributes:
											depth > 0
												? {
														style: `padding-left: ${depth * 14}px`,
													}
												: undefined,
									}).range(line.from),
								)
								if (line.from < mark.from)
									addMark(
										line.from,
										mark.from,
										"cm-md-syntax",
									)
								addMark(
									mark.from,
									mark.to,
									"cm-md-syntax cm-md-list-mark",
								)
							}
						} else {
							// Ordered list item (1., 2., ...)
							const widthPx =
								depth * 22 +
								Math.max(26, markText.length * 9 + 10)
							if (!active) {
								decos.push(
									Decoration.line({
										class: "cm-md-list-line cm-md-ordered-line",
										attributes: {
											style: `--md-hang: ${widthPx}px`,
										},
									}).range(line.from),
								)
								addReplace(
									line.from,
									afterMark,
									Decoration.replace({
										widget: new OrderedMarkWidget(
											markText,
											depth,
											widthPx,
										),
									}),
								)
							} else {
								decos.push(
									Decoration.line({
										class: "cm-md-list-line-raw",
										attributes:
											depth > 0
												? {
														style: `padding-left: ${depth * 14}px`,
													}
												: undefined,
									}).range(line.from),
								)
								if (line.from < mark.from)
									addMark(
										line.from,
										mark.from,
										"cm-md-syntax",
									)
								addMark(
									mark.from,
									mark.to,
									"cm-md-ordered-mark",
								)
							}
						}
					}
					return
				}

				// 4. Strong Emphasis (**bold**)
				if (name === "StrongEmphasis") {
					const marks = findDirectChildren(node, "EmphasisMark")
					const open = marks[0]
					const close = marks[marks.length - 1]
					const active = selectionTouches(
						state,
						node.from,
						node.to,
						focused,
					)
					if (open && close && open !== close) {
						addMark(open.to, close.from, "cm-md-strong")
						if (active) {
							addMark(open.from, open.to, "cm-md-syntax")
							addMark(close.from, close.to, "cm-md-syntax")
						} else {
							addReplace(open.from, open.to, hideDeco)
							addReplace(close.from, close.to, hideDeco)
						}
					} else {
						addMark(node.from, node.to, "cm-md-strong")
					}
					return
				}

				// 5. Emphasis (*italic*)
				if (name === "Emphasis") {
					const marks = findDirectChildren(node, "EmphasisMark")
					const open = marks[0]
					const close = marks[marks.length - 1]
					const active = selectionTouches(
						state,
						node.from,
						node.to,
						focused,
					)
					if (open && close && open !== close) {
						addMark(open.to, close.from, "cm-md-em")
						if (active) {
							addMark(open.from, open.to, "cm-md-syntax")
							addMark(close.from, close.to, "cm-md-syntax")
						} else {
							addReplace(open.from, open.to, hideDeco)
							addReplace(close.from, close.to, hideDeco)
						}
					} else {
						addMark(node.from, node.to, "cm-md-em")
					}
					return
				}

				// 6. Strikethrough (~~strike~~)
				if (name === "Strikethrough") {
					const marks = findDirectChildren(node, "StrikethroughMark")
					const open = marks[0]
					const close = marks[marks.length - 1]
					const active = selectionTouches(
						state,
						node.from,
						node.to,
						focused,
					)
					if (open && close && open !== close) {
						addMark(open.to, close.from, "cm-md-strike")
						if (active) {
							addMark(open.from, open.to, "cm-md-syntax")
							addMark(close.from, close.to, "cm-md-syntax")
						} else {
							addReplace(open.from, open.to, hideDeco)
							addReplace(close.from, close.to, hideDeco)
						}
					}
					return
				}

				// 7. Inline Code (`code`)
				if (name === "InlineCode") {
					const marks = findDirectChildren(node, "CodeMark")
					const open = marks[0]
					const close = marks[marks.length - 1]
					const active = selectionTouches(
						state,
						node.from,
						node.to,
						focused,
					)
					if (open && close && open !== close) {
						addMark(open.to, close.from, "cm-md-inline-code")
						if (active) {
							addMark(open.from, open.to, "cm-md-syntax")
							addMark(close.from, close.to, "cm-md-syntax")
						} else {
							addReplace(open.from, open.to, hideDeco)
							addReplace(close.from, close.to, hideDeco)
						}
					}
					return
				}

				// 8. Links ([text](url))
				if (name === "Link") {
					const marks = findDirectChildren(node, "LinkMark")
					const urlNode = findDirectChild(node, "URL")
					if (marks.length >= 4 && urlNode) {
						const openBracket = marks[0]!
						const closeBracket = marks[1]!
						const closeParen = marks[marks.length - 1]!
						const url = safeUrl(
							doc.sliceString(urlNode.from, urlNode.to),
						)
						const active = selectionTouches(
							state,
							node.from,
							node.to,
							focused,
						)

						addMark(
							openBracket.to,
							closeBracket.from,
							"cm-md-link",
							url
								? {
										"data-href": url,
										title: `${url} (⌘/Ctrl+click to open)`,
									}
								: undefined,
						)
						if (active) {
							addMark(
								openBracket.from,
								openBracket.to,
								"cm-md-syntax",
							)
							addMark(
								closeBracket.from,
								closeParen.to,
								"cm-md-syntax",
							)
						} else {
							addReplace(
								openBracket.from,
								openBracket.to,
								hideDeco,
							)
							addReplace(
								closeBracket.from,
								closeParen.to,
								hideDeco,
							)
						}
					}
					return
				}

				// 9. Horizontal Rule (---)
				if (name === "HorizontalRule") {
					const line = doc.lineAt(node.from)
					const active = selectionOnLine(
						state,
						line.from,
						line.to,
						focused,
					)
					if (active) {
						addMark(node.from, node.to, "cm-md-syntax")
					} else {
						addReplace(
							node.from,
							node.to,
							Decoration.replace({ widget: new HrWidget() }),
						)
					}
					return
				}

				// 10. Fenced Code Blocks (```lang ... ```)
				if (name === "FencedCode") {
					const firstLine = doc.lineAt(node.from).number
					const lastLine = doc.lineAt(node.to).number
					for (let ln = firstLine; ln <= lastLine; ln++) {
						const line = doc.line(ln)
						const classes = ["cm-md-codeblock"]
						if (ln === firstLine)
							classes.push("cm-md-codeblock-first")
						if (ln === lastLine)
							classes.push("cm-md-codeblock-last")
						decos.push(
							Decoration.line({ class: classes.join(" ") }).range(
								line.from,
							),
						)
					}
					const marks = findDirectChildren(node, "CodeMark")
					for (const m of marks) addMark(m.from, m.to, "cm-md-syntax")
					const info = findDirectChild(node, "CodeInfo")
					if (info) addMark(info.from, info.to, "cm-md-code-info")
					return
				}
			},
		})
	}

	return Decoration.set(decos, true)
}

const livePreviewPlugin = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet
		constructor(view: EditorView) {
			this.decorations = buildLiveDecorations(view)
		}
		update(update: ViewUpdate) {
			if (
				update.docChanged ||
				update.selectionSet ||
				update.viewportChanged ||
				update.focusChanged
			) {
				this.decorations = buildLiveDecorations(update.view)
			}
		}
	},
	{
		decorations: v => v.decorations,
		// The cursor passes a drawn marker or hidden syntax in one step.
		provide: plugin =>
			EditorView.atomicRanges.of(view => {
				const drawn: Range<Decoration>[] = []
				view.plugin(plugin)?.decorations.between(
					0,
					view.state.doc.length,
					(from, to, deco) => {
						if (deco.spec.widget) drawn.push(deco.range(from, to))
					},
				)
				return Decoration.set(drawn)
			}),
		eventHandlers: {
			mousedown(event) {
				if (!(event.metaKey || event.ctrlKey)) return false
				const target = event.target as HTMLElement | null
				const linkEl = target?.closest<HTMLElement>("[data-href]")
				const href = linkEl?.getAttribute("data-href")
				if (href && safeUrl(href)) {
					event.preventDefault()
					window.open(href, "_blank", "noopener,noreferrer")
					return true
				}
				return false
			},
		},
	},
)

// ---------------------------------------------------------------------------
// Source mode syntax highlighting (subtle dark neutral monochrome + accents)
// ---------------------------------------------------------------------------

const sourceHighlight = HighlightStyle.define([
	{ tag: tags.heading, color: "#fafafa", fontWeight: "600" },
	{ tag: tags.strong, color: "#fafafa", fontWeight: "600" },
	{ tag: tags.emphasis, color: "#e5e5e5", fontStyle: "italic" },
	{
		tag: tags.strikethrough,
		color: "#a1a1a1",
		textDecoration: "line-through",
	},
	{ tag: tags.monospace, color: "#e5e5e5" },
	{ tag: tags.link, color: "#d4d4d4", textDecoration: "underline" },
	{ tag: tags.url, color: "#737373" },
	{ tag: tags.quote, color: "#d4d4d4" },
	{ tag: tags.processingInstruction, color: "#737373" },
	{ tag: tags.punctuation, color: "#737373" },
	{ tag: tags.meta, color: "#737373" },
])

// ---------------------------------------------------------------------------
// Mode extensions & themes
// ---------------------------------------------------------------------------

const liveTheme = EditorView.theme(
	{
		"&": {
			backgroundColor: "transparent",
			color: "#e5e5e5",
			fontFamily: "var(--font-sans)",
			fontSize: "14.5px",
			lineHeight: "1.7",
		},
		".cm-scroller": {
			fontFamily: "var(--font-sans)",
			lineHeight: "1.7",
			overflowX: "hidden",
		},
		".cm-content": {
			padding: "28px 32px 48px",
			caretColor: "#fafafa",
			minHeight: "540px",
		},
		"@media (max-width: 640px)": {
			".cm-content": {
				padding: "20px 16px 36px",
			},
		},
		".cm-line": {
			position: "relative",
			padding: "1px 0",
		},
		".cm-line.cm-md-h": {
			color: "#fafafa",
			fontWeight: "600",
			letterSpacing: "-0.02em",
		},
		".cm-line.cm-md-h1": {
			fontSize: "1.55em",
			lineHeight: "1.3",
			paddingTop: "4px",
			paddingBottom: "10px",
			marginBottom: "6px",
			borderBottom: "1px solid rgb(255 255 255 / 10%)",
		},
		".cm-line.cm-md-h2": {
			fontSize: "1.22em",
			lineHeight: "1.35",
			paddingTop: "18px",
			paddingBottom: "4px",
		},
		".cm-line.cm-md-h3": {
			fontSize: "1.06em",
			lineHeight: "1.4",
			paddingTop: "12px",
			paddingBottom: "2px",
		},
		".cm-line.cm-md-h4, .cm-line.cm-md-h5, .cm-line.cm-md-h6": {
			fontSize: "0.96em",
			lineHeight: "1.45",
			paddingTop: "8px",
			color: "#d4d4d4",
		},
		".cm-line.cm-md-blockquote": {
			borderLeft: "2px solid rgb(255 255 255 / 26%)",
			backgroundColor: "rgb(255 255 255 / 2.5%)",
			paddingLeft: "16px",
			paddingRight: "14px",
			color: "#c8c8c8",
			minHeight: "1.2em",
		},
		".cm-line.cm-md-blockquote-first": {
			paddingTop: "8px",
			borderTopRightRadius: "6px",
		},
		".cm-line.cm-md-blockquote-last": {
			paddingBottom: "8px",
			borderBottomRightRadius: "6px",
		},
		".cm-line.cm-md-list-line": {
			paddingLeft: "var(--md-hang, 22px)",
			textIndent: "calc(var(--md-hang, 22px) * -1)",
			paddingTop: "2px",
			paddingBottom: "2px",
		},
		".cm-line.cm-md-list-line-raw": {
			paddingTop: "2px",
			paddingBottom: "2px",
		},
		".cm-md-bullet-wrap": {
			// Not the line's own hanging indent, which would push it out of the box.
			textIndent: "0",
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "flex-end",
			paddingRight: "8px",
			verticalAlign: "baseline",
			userSelect: "none",
		},
		".cm-md-bullet-dot": {
			display: "inline-block",
			width: "5px",
			height: "5px",
			borderRadius: "9999px",
			backgroundColor: "#737373",
			transform: "translateY(-1.5px)",
		},
		".cm-md-bullet-d1": {
			backgroundColor: "transparent",
			border: "1.25px solid #737373",
			width: "5px",
			height: "5px",
		},
		".cm-md-bullet-d2": {
			borderRadius: "1px",
			backgroundColor: "#525252",
			width: "4px",
			height: "4px",
		},
		".cm-md-ordered-wrap": {
			// Not the line's own hanging indent, which would push it out of the box.
			textIndent: "0",
			display: "inline-flex",
			alignItems: "baseline",
			justifyContent: "flex-end",
			paddingRight: "8px",
			color: "#8a8a8a",
			fontVariantNumeric: "tabular-nums",
			fontWeight: "500",
			fontSize: "0.92em",
			userSelect: "none",
		},
		".cm-md-ordered-mark": {
			color: "#8a8a8a",
			fontVariantNumeric: "tabular-nums",
			fontWeight: "500",
		},
		".cm-md-checkbox-wrap": {
			// Not the line's own hanging indent, which would push it out of the box.
			textIndent: "0",
			display: "inline-flex",
			alignItems: "center",
			justifyContent: "flex-end",
			paddingRight: "8px",
			verticalAlign: "middle",
		},
		".cm-md-checkbox": {
			appearance: "none",
			width: "14px",
			height: "14px",
			borderRadius: "4px",
			border: "1.5px solid rgb(255 255 255 / 30%)",
			backgroundColor: "transparent",
			cursor: "pointer",
			position: "relative",
			top: "-1px",
			transition: "background-color 120ms ease, border-color 120ms ease",
		},
		".cm-md-checkbox:hover": {
			borderColor: "rgb(255 255 255 / 55%)",
		},
		".cm-md-checkbox:checked": {
			backgroundColor: "#e5e5e5",
			borderColor: "#e5e5e5",
		},
		".cm-md-checkbox:checked::after": {
			content: '""',
			position: "absolute",
			left: "3.5px",
			top: "1px",
			width: "4px",
			height: "7.5px",
			border: "solid #0a0a0a",
			borderWidth: "0 1.75px 1.75px 0",
			transform: "rotate(45deg)",
		},
		".cm-md-task-done": {
			color: "#737373",
			textDecoration: "line-through",
		},
		".cm-md-strong": {
			fontWeight: "600",
			color: "#fafafa",
		},
		".cm-md-em": {
			fontStyle: "italic",
			color: "#f0f0f0",
		},
		".cm-md-strike": {
			textDecoration: "line-through",
			color: "#8a8a8a",
		},
		".cm-md-inline-code": {
			fontFamily: "var(--font-mono)",
			fontSize: "0.85em",
			backgroundColor: "rgb(255 255 255 / 7%)",
			border: "1px solid rgb(255 255 255 / 9%)",
			borderRadius: "4px",
			padding: "1px 5px",
			color: "#f0f0f0",
		},
		".cm-md-link": {
			color: "#fafafa",
			textDecoration: "underline",
			textDecorationColor: "rgb(255 255 255 / 35%)",
			textUnderlineOffset: "3px",
			cursor: "pointer",
		},
		".cm-md-link:hover": {
			textDecorationColor: "#fafafa",
		},
		".cm-md-hr": {
			display: "inline-block",
			width: "100%",
			height: "1px",
			backgroundColor: "rgb(255 255 255 / 12%)",
			verticalAlign: "middle",
			margin: "10px 0",
		},
		".cm-line.cm-md-codeblock": {
			fontFamily: "var(--font-mono)",
			fontSize: "13px",
			lineHeight: "1.6",
			backgroundColor: "rgb(255 255 255 / 3.5%)",
			paddingLeft: "14px",
			paddingRight: "14px",
			color: "#e5e5e5",
		},
		".cm-line.cm-md-codeblock-first": {
			borderTopLeftRadius: "6px",
			borderTopRightRadius: "6px",
			paddingTop: "8px",
		},
		".cm-line.cm-md-codeblock-last": {
			borderBottomLeftRadius: "6px",
			borderBottomRightRadius: "6px",
			paddingBottom: "8px",
		},
		".cm-md-code-info": {
			fontFamily: "var(--font-mono)",
			fontSize: "11px",
			color: "#737373",
			textTransform: "lowercase",
		},
		".cm-md-syntax": {
			fontFamily: "var(--font-mono)",
			fontSize: "0.88em",
			color: "#666666",
			fontWeight: "400",
		},
		".cm-md-header-mark": {
			letterSpacing: "0",
		},
		// Beside the text, not in front of it, so the text stays where it was.
		"@media (min-width: 641px)": {
			".cm-md-header-mark": {
				position: "absolute",
				right: "100%",
				width: "max-content",
				whiteSpace: "pre",
				fontSize: "11px",
				lineHeight: "inherit",
			},
		},
		".cm-md-quote-mark": {
			position: "absolute",
			left: "4px",
		},
		".cm-md-list-mark": {
			color: "#8a8a8a",
		},
	},
	{ dark: true },
)

const sourceTheme = EditorView.theme(
	{
		"&": {
			backgroundColor: "transparent",
			color: "#e5e5e5",
			fontFamily: "var(--font-mono)",
			fontSize: "12.5px",
			lineHeight: "1.65",
		},
		".cm-scroller": {
			fontFamily: "var(--font-mono)",
			lineHeight: "1.65",
		},
		".cm-content": {
			padding: "20px 24px 40px",
			caretColor: "#fafafa",
			minHeight: "540px",
		},
	},
	{ dark: true },
)

export const baseEditorTheme = EditorView.theme(
	{
		"&.cm-focused": {
			outline: "none",
		},
		".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection":
			{
				backgroundColor: "rgb(255 255 255 / 15%) !important",
			},
		".cm-cursor, .cm-dropCursor": {
			borderLeftColor: "#fafafa",
			borderLeftWidth: "1.5px",
		},
		".cm-activeLine": {
			backgroundColor: "rgb(255 255 255 / 2%)",
		},
		"&:not(.cm-focused) .cm-activeLine": {
			backgroundColor: "transparent",
		},
		".cm-placeholder": {
			color: "#666666",
		},
	},
	{ dark: true },
)

export function modeExtensions(mode: EditorMode): Extension {
	if (mode === "source") {
		return [sourceTheme, syntaxHighlighting(sourceHighlight)]
	}
	return [liveTheme, livePreviewPlugin, listMarkers]
}

// ---------------------------------------------------------------------------
// Formatting commands (toolbar + keyboard shortcuts)
// ---------------------------------------------------------------------------

export function toggleWrap(view: EditorView, marker: string): boolean {
	const { state } = view
	const sel = state.selection.main
	const doc = state.doc
	const len = marker.length

	const selected = doc.sliceString(sel.from, sel.to)
	// Already wrapped inside selection?
	if (
		selected.length >= len * 2 &&
		selected.startsWith(marker) &&
		selected.endsWith(marker)
	) {
		const inner = selected.slice(len, -len)
		view.dispatch({
			changes: { from: sel.from, to: sel.to, insert: inner },
			selection: { anchor: sel.from, head: sel.from + inner.length },
		})
		view.focus()
		return true
	}

	// Wrapped immediately outside selection?
	if (sel.from >= len && sel.to + len <= doc.length) {
		const before = doc.sliceString(sel.from - len, sel.from)
		const after = doc.sliceString(sel.to, sel.to + len)
		if (before === marker && after === marker) {
			view.dispatch({
				changes: [
					{ from: sel.from - len, to: sel.from, insert: "" },
					{ from: sel.to, to: sel.to + len, insert: "" },
				],
				selection: { anchor: sel.from - len, head: sel.to - len },
			})
			view.focus()
			return true
		}
	}

	// Wrap selection (or insert empty pair and put cursor in middle)
	view.dispatch({
		changes: {
			from: sel.from,
			to: sel.to,
			insert: `${marker}${selected}${marker}`,
		},
		selection: { anchor: sel.from + len, head: sel.to + len },
	})
	view.focus()
	return true
}

export function setHeadingLevel(view: EditorView, level: 1 | 2 | 3): boolean {
	const { state } = view
	const line = state.doc.lineAt(state.selection.main.head)
	const match = line.text.match(/^(#{1,6})\s+/)
	const targetPrefix = `${"#".repeat(level)} `

	if (match) {
		const existing = match[0]
		const replacement = existing === targetPrefix ? "" : targetPrefix
		view.dispatch({
			changes: {
				from: line.from,
				to: line.from + existing.length,
				insert: replacement,
			},
		})
	} else {
		view.dispatch({
			changes: { from: line.from, to: line.from, insert: targetPrefix },
		})
	}
	view.focus()
	return true
}

export function toggleLinePrefix(
	view: EditorView,
	prefix: string,
	stripPattern: RegExp,
): boolean {
	const { state } = view
	const sel = state.selection.main
	const firstLine = state.doc.lineAt(sel.from).number
	const lastLine = state.doc.lineAt(sel.to).number

	const lines = []
	for (let n = firstLine; n <= lastLine; n++) lines.push(state.doc.line(n))
	const allMatch = lines.every(l => stripPattern.test(l.text))

	const changes = lines.map((line, i) => {
		if (allMatch) {
			const m = line.text.match(stripPattern)
			if (m)
				return {
					from: line.from + (m[1]?.length ?? 0),
					to: line.from + m[0].length,
					insert: "",
				}
			return { from: line.from, to: line.from, insert: "" }
		}
		const existing = line.text.match(
			/^(\s*)(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+|>\s+|#{1,6}\s+)/,
		)
		const actualPrefix = prefix === "1. " ? `${i + 1}. ` : prefix
		if (existing) {
			const indent = existing[1] ?? ""
			return {
				from: line.from + indent.length,
				to: line.from + existing[0].length,
				insert: actualPrefix,
			}
		}
		const indent = line.text.match(/^(\s*)/)?.[1] ?? ""
		return {
			from: line.from + indent.length,
			to: line.from + indent.length,
			insert: actualPrefix,
		}
	})

	view.dispatch({ changes })
	view.focus()
	return true
}

export function insertLink(view: EditorView): boolean {
	const { state } = view
	const sel = state.selection.main
	const selected = state.doc.sliceString(sel.from, sel.to)
	const label = selected || "link text"
	const inserted = `[${label}](https://)`
	const urlStart = sel.from + label.length + 3
	const urlEnd = urlStart + "https://".length
	view.dispatch({
		changes: { from: sel.from, to: sel.to, insert: inserted },
		selection: { anchor: urlStart, head: urlEnd },
	})
	view.focus()
	return true
}

export function insertHorizontalRule(view: EditorView): boolean {
	const { state } = view
	const line = state.doc.lineAt(state.selection.main.head)
	const insert = line.text.trim().length === 0 ? "---\n" : "\n\n---\n\n"
	const pos = line.text.trim().length === 0 ? line.from : line.to
	view.dispatch({
		changes: { from: pos, to: pos, insert },
		selection: { anchor: pos + insert.length },
	})
	view.focus()
	return true
}
