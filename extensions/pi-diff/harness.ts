import { buildInlineDiff } from "./inline-diff.ts";
import type { FileChange, LastPromptCycle } from "./types.ts";

export function buildSelfTestCycle(): LastPromptCycle {
	const samples: Array<{ path: string; before: string; after: string }> = [
		{
			path: "docs/example.md",
			before: [
				"# Incident Sequence",
				"",
				"This file records one morning in strict chronological order.",
				"",
				"## 05:48",
				"Blank page placed before council begins.",
				"",
				"## 06:31",
				"Revision 7",
				"Three delayed repairs are approved in silence.",
			].join("\n"),
			after: [
				"# Incident Sequence",
				"",
				"This file records one morning in strict chronological order for archive review.",
				"",
				"## 05:48",
				"Blank page placed before council begins.",
				"",
				"## 06:31",
				"Revision 8",
				"Three delayed repairs are approved in guarded silence.",
			].join("\n"),
		},
		{
			path: "src/example.ts",
			before: [
				"export function formatLabel(name: string) {",
				"\treturn `Hello ${name}`;",
				"}",
			].join("\n"),
			after: [
				"export function formatLabel(name: string, prefix = \"Hello\") {",
				"\treturn `${prefix} ${name}`;",
				"}",
			].join("\n"),
		},
	];

	const files: FileChange[] = samples.map((sample) => {
		const diff = buildInlineDiff(sample.before, sample.after);
		return {
			path: sample.path,
			kind: "modified",
			additions: diff.additions,
			removals: diff.removals,
			approximate: diff.approximate,
			inlineLines: diff.inlineLines,
		};
	});

	return {
		timestamp: Date.now(),
		promptPreview: "pi-diff self test",
		files,
		totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
		totalRemovals: files.reduce((sum, file) => sum + file.removals, 0),
	};
}
