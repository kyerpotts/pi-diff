import { renderDiff } from "@mariozechner/pi-coding-agent";
import type { InlineDiffLine } from "./types.ts";

export { buildInlineDiff } from "./inline-diff.ts";

export function renderViewerDiff(lines: InlineDiffLine[]) {
	if (lines.length === 0) return [];

	const rendered: string[] = [];
	let index = 0;
	while (index < lines.length) {
		const current = lines[index]!;
		if (current.kind === "equal") {
			rendered.push(...renderDiffLineGroup([current]));
			index++;
			continue;
		}

		const removed: InlineDiffLine[] = [];
		const added: InlineDiffLine[] = [];
		while (index < lines.length && lines[index]!.kind !== "equal") {
			const line = lines[index]!;
			if (line.kind === "remove") removed.push(line);
			if (line.kind === "add") added.push(line);
			index++;
		}

		if (removed.length === 1 && added.length === 1) {
			rendered.push(...renderDiffLineGroup([removed[0]!, added[0]!]));
			continue;
		}

		rendered.push(...renderDiffLineGroup([...removed, ...added]));
	}

	return rendered;
}

function renderDiffLineGroup(lines: InlineDiffLine[]) {
	return renderDiff(lines.map(formatDiffLine).join("\n")).split("\n");
}

function formatDiffLine(line: InlineDiffLine) {
	const prefix = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
	const lineNumber =
		line.kind === "add"
			? (line.newLine ?? "")
			: line.kind === "remove"
				? (line.oldLine ?? "")
				: (line.newLine ?? line.oldLine ?? "");
	return `${prefix}${lineNumber} ${line.text}`;
}
