/** Build display-only blocks. Never pass through agent-supplied actions, destinations or markup. */
export const formats = [
	"bar",
	"line",
	"area",
	"pie",
	"table",
	"cards",
	"details",
] as const
type Block = { type: string; [key: string]: unknown }
export type Presentation = { blocks: Block[]; fallback: string }

function check(ok: unknown, message: string): asserts ok {
	if (!ok) throw new Error(message)
}
function label(value: unknown, max: number) {
	check(
		typeof value === "string" && value.trim() && value.length <= max,
		`Expected non-empty text up to ${max} characters.`,
	)
	return value.trim()
}
function list(input: unknown, max: number) {
	check(
		Array.isArray(input) && input.length && input.length <= max,
		`Expected 1–${max} entries.`,
	)
	return input as unknown[]
}
function record(input: unknown) {
	check(
		input && typeof input === "object" && !Array.isArray(input),
		"Expected a presentation object.",
	)
	return input as Record<string, unknown>
}
function number(value: unknown) {
	check(
		typeof value === "number" && Number.isFinite(value),
		"Use finite numeric values.",
	)
	return value
}
const plain = (text: string) => ({ type: "plain_text", text })
function build(input: unknown) {
	const { kind, title: heading, rows, columns } = record(input)
	const title = label(heading, 50)
	const lines = [title]
	let block: Block
	if (kind === "details") {
		const text = label(record(input).text, 3000)
		lines.push(text)
		block = {
			type: "container",
			title: plain(title),
			is_collapsible: true,
			default_collapsed: true,
			child_blocks: [{ type: "section", text: plain(text) }],
		}
	} else if (kind === "cards") {
		const elements = list(rows, 10).map(item => {
			const [name, description] = list(item, 2)
			const heading = label(name, 150),
				body = label(description, 200)
			lines.push(heading + " — " + body)
			return { type: "card", title: plain(heading), body: plain(body) }
		})
		block = { type: "carousel", elements }
	} else if (kind === "table") {
		const header = list(columns, 20).map(c => label(c, 150))
		const data = list(rows, 200).map(row => {
			const cells = list(row, header.length)
			check(
				cells.length === header.length,
				"Match every row to the column count.",
			)
			return cells.map(v =>
				typeof v === "number" ? number(v) : label(v, 1000),
			)
		})
		const matrix = [header, ...data]
		lines.push(...matrix.map(row => row.join(" | ")))
		block = {
			type: "data_table",
			caption: title,
			page_size: 5,
			rows: matrix.map(row =>
				row.map(v =>
					typeof v === "number"
						? { type: "raw_number", value: v, text: String(v) }
						: { type: "raw_text", text: v },
				),
			),
		}
	} else {
		check(
			kind === "bar" ||
				kind === "area" ||
				kind === "line" ||
				kind === "pie",
			"Use " + formats.join(", ") + ".",
		)
		const names =
			kind === "pie"
				? ["Value"]
				: list(columns, 12).map(c => label(c, 20))
		check(new Set(names).size === names.length, "Use unique series names.")
		const data = list(rows, kind === "pie" ? 12 : 20).map(row => {
			const [name, ...values] = list(row, names.length + 1)
			check(
				values.length === names.length,
				"Provide one number per series.",
			)
			return { label: label(name, 20), values: values.map(number) }
		})
		const categories = data.map(row => row.label)
		check(
			new Set(categories).size === data.length,
			"Use unique category labels.",
		)
		const series = names.map((name, i) => ({
			name,
			data: data.map(row => ({
				label: row.label,
				value: row.values[i]!,
			})),
		}))
		if (kind === "pie")
			check(
				data.every(row => row.values[0]! > 0),
				"Pie weights must be positive.",
			)
		lines.push(
			...data.map(
				row =>
					row.label +
					" — " +
					names
						.map((name, i) => name + " " + row.values[i])
						.join(", "),
			),
		)
		block = {
			type: "data_visualization",
			title,
			chart:
				kind === "pie"
					? { type: kind, segments: series[0]!.data }
					: { type: kind, axis_config: { categories }, series },
		}
	}
	return { block, lines }
}
export function presentation(input: unknown): Presentation {
	const parts = (Array.isArray(input) ? list(input, 2) : [input]).map(build)
	check(
		parts.length === 1 ||
			parts.every(p => p.block.type === "data_visualization"),
		"Only charts can be paired.",
	)
	const fallback = parts.map(p => p.lines.join("\n")).join("\n\n")
	check(
		fallback.length <= 8000,
		"Summarize the data or attach a file for the full results.",
	)
	return { blocks: parts.map(p => p.block), fallback }
}
