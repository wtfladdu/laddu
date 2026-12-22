/** The live Markdown editor from the owner's hql dashboard: formatting shows as you type. */
import {
	defaultKeymap,
	history,
	historyKeymap,
	indentWithTab,
} from "@codemirror/commands"
import { markdown, markdownKeymap } from "@codemirror/lang-markdown"
import { Annotation, EditorState } from "@codemirror/state"
import {
	EditorView,
	highlightActiveLine,
	keymap,
	placeholder as cmPlaceholder,
} from "@codemirror/view"
import { GFM } from "@lezer/markdown"
import {
	Bold,
	Code,
	Code2,
	Eye,
	Heading1,
	Heading2,
	Heading3,
	Italic,
	Link2,
	List,
	ListChecks,
	ListOrdered,
	Minus,
	Quote,
	Strikethrough,
} from "lucide-react"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { Segmented } from "./segmented"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import {
	baseEditorTheme,
	type EditorMode,
	insertHorizontalRule,
	insertLink,
	modeCompartment,
	modeExtensions,
	setHeadingLevel,
	toggleLinePrefix,
	toggleWrap,
} from "./markdown-preview"
import { cn } from "cn"

const ExternalSync = Annotation.define<boolean>()

interface MarkdownEditorProps {
	value: string
	onChange: (value: string) => void
	onSave?: () => void
	ariaLabel?: string
	placeholder?: string
	className?: string
	readOnly?: boolean
}

function ToolbarButton({
	label,
	shortcut,
	onClick,
	children,
}: {
	label: string
	shortcut?: string
	onClick: () => void
	children: ReactNode
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				type="button"
				aria-label={label}
				onMouseDown={e => {
					// Keep focus inside the CodeMirror editor so selection isn't lost on click
					e.preventDefault()
					onClick()
				}}
				className="text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring/50 inline-flex size-7 items-center justify-center rounded-sm transition-colors duration-150 outline-none focus-visible:ring-2"
			>
				{children}
			</TooltipTrigger>
			<TooltipContent side="bottom" sideOffset={6}>
				<span>{label}</span>
				{shortcut ? (
					<kbd className="bg-background/15 ml-1 rounded px-1 py-0.5 font-mono text-[10px]">
						{shortcut}
					</kbd>
				) : null}
			</TooltipContent>
		</Tooltip>
	)
}

function ToolbarDivider() {
	return <span aria-hidden="true" className="bg-border mx-1 h-4 w-px" />
}

export function MarkdownEditor({
	value,
	onChange,
	onSave,
	ariaLabel = "Markdown editor",
	placeholder = "Start writing…",
	className,
	readOnly = false,
}: MarkdownEditorProps) {
	const hostRef = useRef<HTMLDivElement>(null)
	const viewRef = useRef<EditorView | null>(null)
	const onChangeRef = useRef(onChange)
	const onSaveRef = useRef(onSave)
	onChangeRef.current = onChange
	onSaveRef.current = onSave

	const [mode, setMode] = useState<EditorMode>("live")
	const isMac = useMemo(
		() =>
			typeof navigator !== "undefined"
				? /Mac|iPhone|iPad/.test(
						navigator.platform || navigator.userAgent,
					)
				: false,
		[],
	)
	const modKey = isMac ? "⌘" : "Ctrl+"

	// Mount CodeMirror once
	useEffect(() => {
		const parent = hostRef.current
		if (!parent) return

		const saveKeymap = keymap.of([
			{
				key: "Mod-s",
				run: () => {
					onSaveRef.current?.()
					return true
				},
			},
			{
				key: "Mod-b",
				run: view => toggleWrap(view, "**"),
			},
			{
				key: "Mod-i",
				run: view => toggleWrap(view, "*"),
			},
			{
				key: "Mod-e",
				run: view => toggleWrap(view, "`"),
			},
			{
				key: "Mod-Shift-x",
				run: view => toggleWrap(view, "~~"),
			},
			{
				key: "Mod-k",
				run: view => insertLink(view),
			},
		])

		const state = EditorState.create({
			doc: value,
			extensions: [
				history(),
				markdown({ extensions: [GFM] }),
				EditorView.lineWrapping,
				highlightActiveLine(),
				cmPlaceholder(placeholder),
				EditorView.contentAttributes.of({
					"aria-label": ariaLabel,
					spellcheck: "true",
				}),
				...(readOnly
					? [
							EditorState.readOnly.of(true),
							EditorView.editable.of(false),
						]
					: []),
				baseEditorTheme,
				modeCompartment.of(modeExtensions(mode)),
				saveKeymap,
				keymap.of([
					...markdownKeymap,
					indentWithTab,
					...defaultKeymap,
					...historyKeymap,
				]),
				EditorView.updateListener.of(update => {
					if (!update.docChanged) return
					if (
						update.transactions.some(tr =>
							tr.annotation(ExternalSync),
						)
					)
						return
					onChangeRef.current(update.state.doc.toString())
				}),
			],
		})

		const view = new EditorView({ state, parent })
		viewRef.current = view

		return () => {
			view.destroy()
			viewRef.current = null
		}
		// Mount once; external doc updates and mode switches sync via dedicated effects below
	}, [])

	// Sync external value changes (initial hydration / server refresh)
	useEffect(() => {
		const view = viewRef.current
		if (!view) return
		const current = view.state.doc.toString()
		if (value !== current) {
			view.dispatch({
				changes: { from: 0, to: current.length, insert: value },
				annotations: ExternalSync.of(true),
			})
		}
	}, [value])

	// Switch Live Preview <-> Source mode instantaneously without losing cursor or history
	useEffect(() => {
		const view = viewRef.current
		if (!view) return
		view.dispatch({
			effects: modeCompartment.reconfigure(modeExtensions(mode)),
		})
	}, [mode])

	const run = (fn: (view: EditorView) => void) => {
		const view = viewRef.current
		if (view) fn(view)
	}

	return (
		<div
			className={cn(
				"bg-card focus-within:border-ring/60 overflow-hidden rounded-xl border transition-colors",
				className,
			)}
		>
			{/* Formatting toolbar + Obsidian Live/Source toggle */}
			<div className="bg-background/40 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
				<div
					className={cn(
						"flex flex-wrap items-center gap-0.5",
						readOnly && "invisible",
					)}
					role="toolbar"
					aria-label="Formatting"
				>
					<ToolbarButton
						label="Heading 1"
						onClick={() => run(v => setHeadingLevel(v, 1))}
					>
						<Heading1 className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Heading 2"
						onClick={() => run(v => setHeadingLevel(v, 2))}
					>
						<Heading2 className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Heading 3"
						onClick={() => run(v => setHeadingLevel(v, 3))}
					>
						<Heading3 className="size-3.5" />
					</ToolbarButton>

					<ToolbarDivider />

					<ToolbarButton
						label="Bold"
						shortcut={`${modKey}B`}
						onClick={() => run(v => toggleWrap(v, "**"))}
					>
						<Bold className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Italic"
						shortcut={`${modKey}I`}
						onClick={() => run(v => toggleWrap(v, "*"))}
					>
						<Italic className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Strikethrough"
						shortcut={`${modKey}⇧X`}
						onClick={() => run(v => toggleWrap(v, "~~"))}
					>
						<Strikethrough className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Inline code"
						shortcut={`${modKey}E`}
						onClick={() => run(v => toggleWrap(v, "`"))}
					>
						<Code className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Link"
						shortcut={`${modKey}K`}
						onClick={() => run(v => insertLink(v))}
					>
						<Link2 className="size-3.5" />
					</ToolbarButton>

					<ToolbarDivider />

					<ToolbarButton
						label="Bullet list"
						onClick={() =>
							run(v =>
								toggleLinePrefix(v, "- ", /^(\s*)[-*+]\s+/),
							)
						}
					>
						<List className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Numbered list"
						onClick={() =>
							run(v =>
								toggleLinePrefix(v, "1. ", /^(\s*)\d+\.\s+/),
							)
						}
					>
						<ListOrdered className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Checklist"
						onClick={() =>
							run(v =>
								toggleLinePrefix(
									v,
									"- [ ] ",
									/^(\s*)[-*+]\s+\[[ xX]\]\s+/,
								),
							)
						}
					>
						<ListChecks className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Blockquote"
						onClick={() =>
							run(v => toggleLinePrefix(v, "> ", /^(\s*)>\s?/))
						}
					>
						<Quote className="size-3.5" />
					</ToolbarButton>
					<ToolbarButton
						label="Horizontal rule"
						onClick={() => run(v => insertHorizontalRule(v))}
					>
						<Minus className="size-3.5" />
					</ToolbarButton>
				</div>

				<Segmented<EditorMode>
					label="Editor mode"
					value={mode}
					onChange={setMode}
					small
					options={[
						{
							value: "live",
							label: "Live",
							icon: <Eye aria-hidden />,
						},
						{
							value: "source",
							label: "Source",
							icon: <Code2 aria-hidden />,
						},
					]}
				/>
			</div>

			{/* Editor surface */}
			<div ref={hostRef} className="bg-background/60" />
		</div>
	)
}
