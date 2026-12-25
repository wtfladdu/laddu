/** The web app's Artifacts page: the pages someone's agent published for them, to copy or remove. */
import {
	ArtifactError,
	artifactUrl,
	listArtifacts,
	removeArtifact,
} from "../artifacts"
import { answering, type Deps, Problem } from "./api"

function settingsOf({ config }: Deps) {
	if (!config.artifacts)
		throw new Problem("Publishing pages is turned off here.", 404)
	return config.artifacts
}

/** Answers the app's /api/artifacts requests; null for anything else. */
export const artifactsApi = answering("artifacts", {
	get: {
		async ""(deps, person) {
			const settings = settingsOf(deps)
			return (await listArtifacts(person)).map(artifact => ({
				id: artifact.id,
				title: artifact.title,
				url: artifactUrl(settings, artifact),
				files: artifact.files.length,
				size: artifact.size,
				updatedAt: artifact.updatedAt,
				expiresAt: artifact.expiresAt,
			}))
		},
	},
	post: {
		async remove(deps, person, input) {
			try {
				await removeArtifact(
					settingsOf(deps),
					person,
					String(input.id ?? ""),
				)
			} catch (error) {
				if (!(error instanceof ArtifactError)) throw error
				// Already gone is what they wanted.
				if (error.status !== 404)
					throw new Problem(error.message, error.status)
			}
		},
	},
})
