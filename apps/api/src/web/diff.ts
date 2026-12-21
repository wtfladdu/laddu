/** A line of a file as the web app shows it: kept, added or removed. */
export type Line = { is: "same" | "added" | "removed"; text: string }

/** Past this many line pairs, a changed stretch is shown as all removed, then all added. */
const MAX_PAIRS = 4_000_000

/** What changed from one text to another, line by line (longest common subsequence). */
export function diffLines(before: string, after: string): Line[] {
	const a = before.split("\n")
	const b = after.split("\n")
	let start = 0
	while (start < a.length && start < b.length && a[start] === b[start])
		start++
	let end = 0
	while (
		end < a.length - start &&
		end < b.length - start &&
		a[a.length - 1 - end] === b[b.length - 1 - end]
	)
		end++
	const same = (text: string): Line => ({ is: "same", text })
	const removed = (text: string): Line => ({ is: "removed", text })
	const added = (text: string): Line => ({ is: "added", text })
	const from = a.slice(start, a.length - end)
	const to = b.slice(start, b.length - end)
	const middle: Line[] = []
	if (from.length * to.length > MAX_PAIRS)
		middle.push(...from.map(removed), ...to.map(added))
	else {
		const width = to.length + 1
		const common = new Uint32Array((from.length + 1) * width)
		for (let i = from.length - 1; i >= 0; i--)
			for (let j = to.length - 1; j >= 0; j--)
				common[i * width + j] =
					from[i] === to[j]
						? common[(i + 1) * width + j + 1]! + 1
						: Math.max(
								common[(i + 1) * width + j]!,
								common[i * width + j + 1]!,
							)
		let i = 0
		let j = 0
		while (i < from.length || j < to.length)
			if (i < from.length && j < to.length && from[i] === to[j]) {
				middle.push(same(from[i]!))
				i++
				j++
			} else if (
				i < from.length &&
				(j === to.length ||
					common[(i + 1) * width + j]! >= common[i * width + j + 1]!)
			)
				middle.push(removed(from[i++]!))
			else middle.push(added(to[j++]!))
	}
	return [
		...a.slice(0, start).map(same),
		...middle,
		...a.slice(a.length - end).map(same),
	]
}
