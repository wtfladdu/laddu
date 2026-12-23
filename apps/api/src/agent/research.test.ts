import { expect, test } from "bun:test"
import {
	assessSourceCoverage,
	contactLabels,
	scoreLead,
	validateRow,
} from "../../runtime/research-lib"

const researchCommand = Bun.fileURLToPath(
	new URL("../../runtime/research", import.meta.url),
)

const runResearch = async (row: object) => {
	const child = Bun.spawn([Bun.argv[0]!, researchCommand, "validate", "-"], {
		stdin: "pipe",
		stdout: "pipe",
		stderr: "pipe",
	})
	child.stdin.write(JSON.stringify(row))
	await child.stdin.flush()
	child.stdin.end()
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	])
	return { exitCode, output: JSON.parse(stdout), stderr }
}

const baseEvidence = {
	identity: "confirmed" as const,
	role: "confirmed" as const,
	company: "confirmed" as const,
	corroboratingSources: 2,
}

test("no-match requires every configured source and records the missing fallback", () => {
	const coverage = assessSourceCoverage(
		["client-history", "linkedin", "provider"],
		[
			{ source: "client-history", outcome: "not_found" },
			{ source: "linkedin", outcome: "not_found" },
		],
	)
	expect(coverage.status).toBe("incomplete")
	expect(coverage.reason).toBe("not_attempted")
	expect(coverage.sourcesExhausted).toBe(false)
	expect(coverage.missingSources).toEqual(["provider"])

	const exhausted = assessSourceCoverage(
		["client-history", "linkedin", "provider"],
		[
			{ source: "client-history", outcome: "not_found" },
			{ source: "linkedin", outcome: "not_found" },
			{ source: "provider", outcome: "not_found" },
		],
	)
	expect(exhausted.status).toBe("not_found")
	expect(exhausted.sourcesExhausted).toBe(true)
})

test("provider limits remain machine-readable instead of becoming a no-match", () => {
	const coverage = assessSourceCoverage(
		["linkedin", "provider"],
		[
			{ source: "linkedin", outcome: "not_found" },
			{
				source: "provider",
				outcome: "quota_exhausted",
				detail: "trial credits used",
			},
		],
	)
	expect(coverage.status).toBe("incomplete")
	expect(coverage.reason).toBe("quota_exhausted")
})

test("contact labels stay separate and unverified numbers are review-only", () => {
	const labels = contactLabels({
		value: "+919999999999",
		freshness: "stale",
		provider: "Lusha",
		ownershipConfidence: "medium",
		whatsappStatus: "not_verified",
	})
	expect(labels).toEqual({
		freshness: "stale",
		provider: "Lusha",
		ownershipConfidence: "medium",
		whatsappStatus: "not_verified",
		readiness: "review",
	})
})

test("lead scores vary with evidence and category follows the score criteria", () => {
	const strong = scoreLead({
		...baseEvidence,
		contact: {
			value: "+919999999999",
			freshness: "current",
			provider: "Lusha",
			ownershipConfidence: "high",
			whatsappStatus: "verified",
		},
	})
	const weak = scoreLead({
		identity: "probable",
		role: "unknown",
		company: "contradictory",
		corroboratingSources: 0,
	})
	expect(strong.score).toBeGreaterThan(weak.score)
	expect(strong.category).toBe("Green")
	expect(weak.category).toBe("Red")
	expect(new Set([strong.score, weak.score]).size).toBe(2)
})

test("validation rejects stale scores and incomplete research without a reason", () => {
	const result = validateRow({
		name: "Asha Rao",
		sources: ["linkedin", "provider"],
		attempts: [{ source: "linkedin", outcome: "not_found" }],
		evidence: baseEvidence,
		score: 4,
		category: "Gray",
	})
	expect(result.valid).toBe(false)
	expect(result.errors).toContain("score 4 does not match evidence score 8")
	expect(result.errors).toContain("researchStatus is required")
	expect(result.errors).toContain(
		"researchReason is required when research is incomplete or not found",
	)
	expect(result.coverage.reason).toBe("not_attempted")
	expect(result.slack).toContain("status=incomplete")
})

test("validation accepts a complete row only when exported fields match evidence", () => {
	const lead = scoreLead({
		...baseEvidence,
		contact: {
			value: "+919999999999",
			freshness: "current",
			provider: "Lusha",
			ownershipConfidence: "high",
			whatsappStatus: "verified",
		},
	})
	const result = validateRow({
		name: "Asha Rao",
		sources: ["linkedin"],
		attempts: [{ source: "linkedin", outcome: "found" }],
		evidence: {
			...baseEvidence,
			contact: {
				value: "+919999999999",
				freshness: "current",
				provider: "Lusha",
				ownershipConfidence: "high",
				whatsappStatus: "verified",
			},
		},
		score: lead.score,
		category: lead.category,
		researchStatus: "found",
	})
	expect(result.valid).toBe(true)
})

test("research CLI returns a non-zero result for rows missing machine-readable status", async () => {
	const result = await runResearch({
		name: "Asha Rao",
		sources: ["linkedin", "provider"],
		attempts: [{ source: "linkedin", outcome: "not_found" }],
		evidence: baseEvidence,
	})
	expect(result.exitCode).toBe(2)
	expect(result.stderr).toBe("")
	expect(result.output.valid).toBe(false)
	expect(result.output.results[0].coverage.reason).toBe("not_attempted")
})
