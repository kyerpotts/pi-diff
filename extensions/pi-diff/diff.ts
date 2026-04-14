import { renderDiff } from "@mariozechner/pi-coding-agent";
import {
	MAX_FALLBACK_DIFF_CELLS,
	MAX_PRECISE_DIFF_LINES,
	type DiffBuildResult,
	type DiffOp,
	type InlineDiffLine,
	type ReferencedOp,
} from "./types";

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

export function buildInlineDiff(oldText: string, newText: string): DiffBuildResult {
	const { ops, approximate } = buildDiffOps(oldText, newText);
	const referenced = addLineReferences(normalizeChangeOrder(ops));
	let additions = 0;
	let removals = 0;
	for (const op of referenced) {
		if (op.kind === "add") additions++;
		if (op.kind === "remove") removals++;
	}

	return {
		additions,
		removals,
		approximate,
		inlineLines: referenced.map((line) => ({
			kind: line.kind,
			oldLine: line.oldLine,
			newLine: line.newLine,
			text: line.text,
		})),
	};
}

function splitLines(text: string) {
	const normalized = text.replace(/\r\n/g, "\n");
	return normalized.length === 0 ? [] : normalized.split("\n");
}

function buildDiffOps(oldText: string, newText: string) {
	const oldLines = splitLines(oldText);
	const newLines = splitLines(newText);
	if (oldLines.length + newLines.length > MAX_PRECISE_DIFF_LINES) {
		return { ops: buildCoarseDiff(oldLines, newLines), approximate: true };
	}
	return { ops: buildPatienceDiff(oldLines, 0, oldLines.length, newLines, 0, newLines.length), approximate: false };
}

function buildCoarseDiff(oldLines: string[], newLines: string[]): DiffOp[] {
	let prefix = 0;
	while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;

	let suffix = 0;
	while (
		suffix < oldLines.length - prefix &&
		suffix < newLines.length - prefix &&
		oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
	) {
		suffix++;
	}

	const ops: DiffOp[] = [];
	for (let i = 0; i < prefix; i++) ops.push({ kind: "equal", text: oldLines[i]! });
	for (let i = prefix; i < oldLines.length - suffix; i++) ops.push({ kind: "remove", text: oldLines[i]! });
	for (let i = prefix; i < newLines.length - suffix; i++) ops.push({ kind: "add", text: newLines[i]! });
	for (let i = suffix; i > 0; i--) ops.push({ kind: "equal", text: oldLines[oldLines.length - i]! });
	return ops;
}

function buildPatienceDiff(
	oldLines: string[],
	oldStart: number,
	oldEnd: number,
	newLines: string[],
	newStart: number,
	newEnd: number,
): DiffOp[] {
	const prefix: DiffOp[] = [];
	while (oldStart < oldEnd && newStart < newEnd && oldLines[oldStart] === newLines[newStart]) {
		prefix.push({ kind: "equal", text: oldLines[oldStart]! });
		oldStart++;
		newStart++;
	}

	const suffix: DiffOp[] = [];
	while (oldStart < oldEnd && newStart < newEnd && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
		suffix.unshift({ kind: "equal", text: oldLines[oldEnd - 1]! });
		oldEnd--;
		newEnd--;
	}

	if (oldStart === oldEnd) {
		return prefix.concat(newLines.slice(newStart, newEnd).map((text) => ({ kind: "add" as const, text })), suffix);
	}
	if (newStart === newEnd) {
		return prefix.concat(oldLines.slice(oldStart, oldEnd).map((text) => ({ kind: "remove" as const, text })), suffix);
	}

	const anchors = findPatienceAnchors(oldLines, oldStart, oldEnd, newLines, newStart, newEnd);
	if (anchors.length === 0) {
		const fallback = buildFallbackDiff(oldLines.slice(oldStart, oldEnd), newLines.slice(newStart, newEnd));
		return prefix.concat(fallback, suffix);
	}

	const middle: DiffOp[] = [];
	let previousOld = oldStart;
	let previousNew = newStart;
	for (const anchor of anchors) {
		middle.push(...buildPatienceDiff(oldLines, previousOld, anchor.oldIndex, newLines, previousNew, anchor.newIndex));
		middle.push({ kind: "equal", text: oldLines[anchor.oldIndex]! });
		previousOld = anchor.oldIndex + 1;
		previousNew = anchor.newIndex + 1;
	}
	middle.push(...buildPatienceDiff(oldLines, previousOld, oldEnd, newLines, previousNew, newEnd));
	return prefix.concat(middle, suffix);
}

function findPatienceAnchors(
	oldLines: string[],
	oldStart: number,
	oldEnd: number,
	newLines: string[],
	newStart: number,
	newEnd: number,
) {
	const oldCounts = new Map<string, number>();
	const newCounts = new Map<string, number>();
	const oldUniqueIndex = new Map<string, number>();
	const newUniqueIndex = new Map<string, number>();

	for (let i = oldStart; i < oldEnd; i++) {
		const line = oldLines[i]!;
		const count = (oldCounts.get(line) ?? 0) + 1;
		oldCounts.set(line, count);
		if (count === 1) oldUniqueIndex.set(line, i);
		else oldUniqueIndex.delete(line);
	}
	for (let i = newStart; i < newEnd; i++) {
		const line = newLines[i]!;
		const count = (newCounts.get(line) ?? 0) + 1;
		newCounts.set(line, count);
		if (count === 1) newUniqueIndex.set(line, i);
		else newUniqueIndex.delete(line);
	}

	const candidates = Array.from(oldUniqueIndex.entries())
		.filter(([line]) => newUniqueIndex.has(line))
		.map(([line, oldIndex]) => ({ oldIndex, newIndex: newUniqueIndex.get(line)! }))
		.sort((a, b) => a.oldIndex - b.oldIndex);
	if (candidates.length === 0) return [];

	const piles: number[] = [];
	const predecessors = new Array<number>(candidates.length).fill(-1);
	for (let i = 0; i < candidates.length; i++) {
		const value = candidates[i]!.newIndex;
		let low = 0;
		let high = piles.length;
		while (low < high) {
			const mid = Math.floor((low + high) / 2);
			if (candidates[piles[mid]!]!.newIndex < value) low = mid + 1;
			else high = mid;
		}
		if (low > 0) predecessors[i] = piles[low - 1]!;
		piles[low] = i;
	}

	const anchors: Array<{ oldIndex: number; newIndex: number }> = [];
	let cursor = piles[piles.length - 1];
	while (cursor !== undefined && cursor >= 0) {
		anchors.push(candidates[cursor]!);
		cursor = predecessors[cursor]!;
	}
	anchors.reverse();
	return anchors;
}

function buildFallbackDiff(oldLines: string[], newLines: string[]): DiffOp[] {
	if (oldLines.length * newLines.length > MAX_FALLBACK_DIFF_CELLS) {
		return buildCoarseDiff(oldLines, newLines);
	}
	return buildLcsDiff(oldLines, newLines);
}

function buildLcsDiff(oldLines: string[], newLines: string[]): DiffOp[] {
	const rows = oldLines.length + 1;
	const cols = newLines.length + 1;
	const table = new Uint32Array(rows * cols);

	for (let oldIndex = 1; oldIndex < rows; oldIndex++) {
		for (let newIndex = 1; newIndex < cols; newIndex++) {
			const offset = oldIndex * cols + newIndex;
			if (oldLines[oldIndex - 1] === newLines[newIndex - 1]) {
				table[offset] = table[(oldIndex - 1) * cols + (newIndex - 1)]! + 1;
			} else {
				table[offset] = Math.max(table[(oldIndex - 1) * cols + newIndex]!, table[oldIndex * cols + (newIndex - 1)]!);
			}
		}
	}

	const reversed: DiffOp[] = [];
	let oldIndex = oldLines.length;
	let newIndex = newLines.length;
	while (oldIndex > 0 && newIndex > 0) {
		if (oldLines[oldIndex - 1] === newLines[newIndex - 1]) {
			reversed.push({ kind: "equal", text: oldLines[oldIndex - 1]! });
			oldIndex--;
			newIndex--;
			continue;
		}
		const up = table[(oldIndex - 1) * cols + newIndex]!;
		const left = table[oldIndex * cols + (newIndex - 1)]!;
		if (up >= left) {
			reversed.push({ kind: "remove", text: oldLines[oldIndex - 1]! });
			oldIndex--;
		} else {
			reversed.push({ kind: "add", text: newLines[newIndex - 1]! });
			newIndex--;
		}
	}
	while (oldIndex > 0) {
		reversed.push({ kind: "remove", text: oldLines[oldIndex - 1]! });
		oldIndex--;
	}
	while (newIndex > 0) {
		reversed.push({ kind: "add", text: newLines[newIndex - 1]! });
		newIndex--;
	}
	return reversed.reverse();
}

function normalizeChangeOrder(ops: DiffOp[]): DiffOp[] {
	const normalized: DiffOp[] = [];
	let index = 0;
	while (index < ops.length) {
		const current = ops[index]!;
		if (current.kind === "equal") {
			normalized.push(current);
			index++;
			continue;
		}

		const removed: DiffOp[] = [];
		const added: DiffOp[] = [];
		while (index < ops.length && ops[index]!.kind !== "equal") {
			const op = ops[index]!;
			if (op.kind === "remove") removed.push(op);
			if (op.kind === "add") added.push(op);
			index++;
		}
		normalized.push(...removed, ...added);
	}
	return normalized;
}

function addLineReferences(ops: DiffOp[]): ReferencedOp[] {
	const referenced: ReferencedOp[] = [];
	let oldLine = 1;
	let newLine = 1;
	for (const op of ops) {
		const ref: ReferencedOp = {
			...op,
			oldBefore: oldLine,
			newBefore: newLine,
		};
		if (op.kind !== "add") ref.oldLine = oldLine++;
		if (op.kind !== "remove") ref.newLine = newLine++;
		referenced.push(ref);
	}
	return referenced;
}
