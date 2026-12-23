export const INCOMPLETE_REASONS = [
	"not_found",
	"source_blocked",
	"account_not_connected",
	"quota_exhausted",
	"not_attempted",
] as const

export type IncompleteReason = (typeof INCOMPLETE_REASONS)[number]
export type SourceOutcome = "found" | "not_found" | IncompleteReason
export type ResearchStatus = "found" | "not_found" | "incomplete"

export interface SourceAttempt {
	source: string
	outcome: SourceOutcome
	detail?: string
}

export interface SourceCoverage {
	configuredSources: string[]
	attempts: SourceAttempt[]
	attemptedSources: string[]
	missingSources: string[]
	status: ResearchStatus
	reason?: IncompleteReason
	sourcesExhausted: boolean
}

export type EvidenceLevel =
	"confirmed" | "probable" | "unknown" | "contradictory"

export type ContactFreshness = "current" | "stale" | "unknown"
export type OwnershipConfidence = "high" | "medium" | "low" | "unknown"
export type WhatsappStatus =
	"verified" | "not_verified" | "not_available" | "unknown"
export type OutreachReadiness = "ready" | "review" | "unavailable"

export interface ContactEvidence {
	value?: string
	freshness: ContactFreshness
	provider?: string
	ownershipConfidence: OwnershipConfidence
	whatsappStatus: WhatsappStatus
}

export interface LeadEvidence {
	identity: EvidenceLevel
	role: EvidenceLevel
	company: EvidenceLevel
	corroboratingSources: number
	contact?: ContactEvidence
	reasons?: string[]
}

export type LeadCategory = "Green" | "Gray" | "Red"

export interface LeadScore {
	score: number
	category: LeadCategory
	reasons: string[]
}

export interface ResearchRow {
	name: string
	sources: string[]
	attempts: SourceAttempt[]
	evidence: LeadEvidence
	score?: number
	category?: LeadCategory
	researchStatus?: ResearchStatus
	researchReason?: IncompleteReason
}

export interface ValidationResult {
	valid: boolean
	errors: string[]
	coverage: SourceCoverage
	lead: LeadScore
	outreachReadiness: OutreachReadiness
	slack: string
}

const nonEmpty = (value: string) => value.trim().length > 0

const unique = (values: string[]) => [
	...new Set(values.map(value => value.trim()).filter(nonEmpty)),
]

const reasonPriority: IncompleteReason[] = [
	"quota_exhausted",
	"source_blocked",
	"account_not_connected",
	"not_attempted",
	"not_found",
]

const failureReason = (
	attempts: SourceAttempt[],
): IncompleteReason | undefined =>
	reasonPriority.find(
		reason =>
			reason !== "not_found" &&
			attempts.some(attempt => attempt.outcome === reason),
	)

const contactReady = (contact?: ContactEvidence) =>
	Boolean(
		contact?.value?.trim() &&
		contact.freshness === "current" &&
		contact.provider?.trim() &&
		contact.ownershipConfidence === "high" &&
		contact.whatsappStatus === "verified",
	)

export const outreachReadiness = (
	contact?: ContactEvidence,
): OutreachReadiness => {
	if (!contact?.value?.trim()) return "unavailable"
	return contactReady(contact) ? "ready" : "review"
}

export const contactLabels = (contact?: ContactEvidence) => ({
	freshness: contact?.freshness ?? "unknown",
	provider: contact?.provider?.trim() || "unknown",
	ownershipConfidence: contact?.ownershipConfidence ?? "unknown",
	whatsappStatus: contact?.whatsappStatus ?? "unknown",
	readiness: outreachReadiness(contact),
})

/**
 * A no-match is complete only after every configured source has been attempted. A found result
 * may return as soon as it is found, while blocked, quota and missing attempts stay explicit.
 */
export const assessSourceCoverage = (
	configuredSources: string[],
	attempts: SourceAttempt[],
): SourceCoverage => {
	const configured = unique(configuredSources)
	const attempted = unique(
		attempts
			.map(attempt => attempt.source)
			.filter(source => configured.includes(source)),
	)
	const missingSources = configured.filter(
		source => !attempted.includes(source),
	)
	const found = attempts.some(
		attempt =>
			configured.includes(attempt.source) && attempt.outcome === "found",
	)
	const allAttempted = configured.length > 0 && missingSources.length === 0
	const failures = attempts.filter(
		attempt =>
			attempt.outcome !== "found" && attempt.outcome !== "not_found",
	)

	if (found)
		return {
			configuredSources: configured,
			attempts,
			attemptedSources: attempted,
			missingSources,
			status: "found",
			sourcesExhausted: allAttempted,
		}

	if (allAttempted && failures.length === 0)
		return {
			configuredSources: configured,
			attempts,
			attemptedSources: attempted,
			missingSources,
			status: "not_found",
			reason: "not_found",
			sourcesExhausted: true,
		}

	const reason =
		failureReason(attempts) ??
		(missingSources.length ? "not_attempted" : "not_found")
	return {
		configuredSources: configured,
		attempts,
		attemptedSources: attempted,
		missingSources,
		status: "incomplete",
		reason,
		sourcesExhausted: false,
	}
}

const levelPoints: Record<EvidenceLevel, number> = {
	confirmed: 3,
	probable: 2,
	unknown: 1,
	contradictory: 0,
}

const rolePoints: Record<EvidenceLevel, number> = {
	confirmed: 2,
	probable: 1,
	unknown: 0,
	contradictory: -1,
}

const contactPoints = (contact?: ContactEvidence) => {
	if (!contact?.value?.trim()) return 0
	if (contactReady(contact)) return 2
	if (contact.freshness === "current" && contact.provider?.trim()) return 1
	return 0
}

const label = (value: string) => value[0]!.toUpperCase() + value.slice(1)
const levels = ["confirmed", "probable", "unknown", "contradictory"] as const
const outcomes = ["found", "not_found", ...INCOMPLETE_REASONS.slice(1)] as const
const isEvidenceLevel = (value: unknown): value is EvidenceLevel =>
	levels.includes(value as EvidenceLevel)

/** Scores the evidence supplied by the research run. It has no category-specific default score. */
export const scoreLead = (evidence: LeadEvidence): LeadScore => {
	const identity = levelPoints[evidence.identity]
	const role = rolePoints[evidence.role]
	const company = rolePoints[evidence.company]
	const contact = contactPoints(evidence.contact)
	const corroboration = Math.min(
		1,
		Math.max(0, Math.floor(evidence.corroboratingSources)),
	)
	const score = Math.max(
		0,
		Math.min(10, identity + role + company + contact + corroboration),
	)
	const reasons = [
		`Identity ${label(evidence.identity)} (${identity >= 0 ? "+" : ""}${identity})`,
		`Role ${label(evidence.role)} (${role >= 0 ? "+" : ""}${role})`,
		`Company ${label(evidence.company)} (${company >= 0 ? "+" : ""}${company})`,
		`Contact reliability (${contact >= 0 ? "+" : ""}${contact})`,
		`Corroborating sources (${corroboration >= 0 ? "+" : ""}${corroboration})`,
		...(evidence.reasons ?? []).filter(nonEmpty),
	]
	const contradictory = [
		evidence.identity,
		evidence.role,
		evidence.company,
	].includes("contradictory")
	const category: LeadCategory =
		contradictory || score <= 3
			? "Red"
			: score >= 7 && contactReady(evidence.contact)
				? "Green"
				: "Gray"
	return { score, category, reasons }
}

const validEvidence = (evidence: LeadEvidence, errors: string[]) => {
	if (
		!Number.isInteger(evidence.corroboratingSources) ||
		evidence.corroboratingSources < 0
	)
		errors.push("corroboratingSources must be a non-negative integer")
	if (evidence.contact) {
		if (
			evidence.contact.value?.trim() &&
			!evidence.contact.provider?.trim()
		)
			errors.push("a contact value must name its provider")
		if (
			evidence.contact.whatsappStatus === "verified" &&
			!evidence.contact.value?.trim()
		)
			errors.push("WhatsApp cannot be verified without a contact value")
	}
}

export const validateRow = (row: ResearchRow): ValidationResult => {
	const errors: string[] = []
	const sources = Array.isArray(row.sources) ? row.sources : []
	const attempts = Array.isArray(row.attempts) ? row.attempts : []
	if (!Array.isArray(row.sources)) errors.push("sources must be an array")
	if (!Array.isArray(row.attempts)) errors.push("attempts must be an array")
	const evidence =
		row.evidence && typeof row.evidence === "object"
			? row.evidence
			: undefined
	if (!evidence) errors.push("evidence is required")
	const safeEvidence: LeadEvidence = {
		identity: isEvidenceLevel(evidence?.identity)
			? evidence.identity
			: "unknown",
		role: isEvidenceLevel(evidence?.role) ? evidence.role : "unknown",
		company: isEvidenceLevel(evidence?.company)
			? evidence.company
			: "unknown",
		corroboratingSources:
			typeof evidence?.corroboratingSources === "number"
				? evidence.corroboratingSources
				: 0,
		contact: evidence?.contact,
		reasons: evidence?.reasons,
	}
	for (const field of ["identity", "role", "company"] as const)
		if (!isEvidenceLevel(evidence?.[field]))
			errors.push(`evidence.${field} is invalid`)
	for (const [index, attempt] of attempts.entries()) {
		if (!attempt || typeof attempt !== "object") {
			errors.push(`attempts[${index}] must be an object`)
			continue
		}
		if (!nonEmpty(attempt.source))
			errors.push(`attempts[${index}].source is required`)
		if (nonEmpty(attempt.source) && !sources.includes(attempt.source))
			errors.push(`attempts[${index}].source is not configured`)
		if (!outcomes.includes(attempt.outcome))
			errors.push(`attempts[${index}].outcome is invalid`)
	}
	const coverage = assessSourceCoverage(sources, attempts)
	const lead = scoreLead(safeEvidence)
	validEvidence(safeEvidence, errors)
	if (!nonEmpty(row.name)) errors.push("name is required")
	if (sources.length === 0)
		errors.push("at least one configured source is required")
	if (row.score === undefined) errors.push("score is required")
	if (row.category === undefined) errors.push("category is required")
	if (row.researchStatus === undefined)
		errors.push("researchStatus is required")
	if (row.researchReason === undefined && coverage.status !== "found")
		errors.push(
			"researchReason is required when research is incomplete or not found",
		)
	if (row.score !== undefined && row.score !== lead.score)
		errors.push(
			`score ${row.score} does not match evidence score ${lead.score}`,
		)
	if (row.category !== undefined && row.category !== lead.category)
		errors.push(
			`category ${row.category} does not match evidence category ${lead.category}`,
		)
	if (
		row.researchStatus !== undefined &&
		row.researchStatus !== coverage.status
	)
		errors.push(
			`researchStatus ${row.researchStatus} does not match source coverage ${coverage.status}`,
		)
	if (
		row.researchReason !== undefined &&
		row.researchReason !== coverage.reason
	)
		errors.push(
			`researchReason ${row.researchReason} does not match source coverage ${coverage.reason}`,
		)
	if (coverage.status === "incomplete" && !coverage.reason)
		errors.push("incomplete research must carry a machine-readable reason")
	if (coverage.status === "not_found" && !coverage.sourcesExhausted)
		errors.push(
			"not_found requires every configured source to be exhausted",
		)
	if (lead.category === "Gray" && lead.reasons.length === 0)
		errors.push("Gray leads must include evidence reasons")

	const labels = contactLabels(row.evidence.contact)
	const sourceText = coverage.attemptedSources.length
		? coverage.attemptedSources.join(", ")
		: "none"
	const researchText =
		coverage.status === "incomplete"
			? `status=incomplete | reason=${coverage.reason} | missing=${coverage.missingSources.join(", ") || "none"}`
			: coverage.status === "not_found"
				? "status=not_found | reason=not_found | all configured sources exhausted"
				: "status=found"
	const slack = [
		`*${row.name}* — ${lead.category} ${lead.score}/10`,
		`Evidence: ${lead.reasons.join("; ")}`,
		`Contact: freshness=${labels.freshness} | provider=${labels.provider} | ownership=${labels.ownershipConfidence} | WhatsApp=${labels.whatsappStatus} | outreach=${labels.readiness}`,
		`Research: ${researchText} | sources=${sourceText}`,
	].join("\n")
	return {
		valid: errors.length === 0,
		errors,
		coverage,
		lead,
		outreachReadiness: labels.readiness,
		slack,
	}
}
