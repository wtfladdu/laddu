import { ladduSvg, type Look } from "../lib/art"

/** Decorative: the word next to it says "laddu". */
export function Laddu({
	face = "plain",
	skin = "orange",
	extra,
	className = "",
	entrance,
}: Partial<Pick<Look, "face" | "skin" | "extra">> & {
	className?: string
	entrance?: string
}) {
	return (
		<span
			className={`laddu ${className}`}
			data-entrance={entrance}
			aria-hidden="true"
			dangerouslySetInnerHTML={{
				__html: ladduSvg({ face, skin, extra }),
			}}
		/>
	)
}
