import { INSTALL_COMMAND } from "../data/site"
import { CopyButton } from "./CopyButton"

export function InstallCommand({ onCopied }: { onCopied?: () => void }) {
	return (
		<div className="install">
			<code>
				<span className="install-prompt" aria-hidden="true">
					$
				</span>
				{INSTALL_COMMAND}
			</code>
			<CopyButton text={INSTALL_COMMAND} onCopied={onCopied} />
		</div>
	)
}
