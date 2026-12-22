import { type Face, ladduSvg, type Tone } from "../lib/art"

/** Decorative: the word next to it says "laddu". */
export function Laddu({
	face,
	tone,
	className = "",
}: {
	face?: Face
	tone?: Tone
	className?: string
}) {
	return (
		<span
			className={`laddu ${className}`}
			aria-hidden="true"
			dangerouslySetInnerHTML={{ __html: ladduSvg(face, tone) }}
		/>
	)
}
