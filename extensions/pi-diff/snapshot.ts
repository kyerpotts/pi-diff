import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildInlineDiff } from "./inline-diff.ts";
import type { FileChange, InlineDiffLine } from "./types.ts";
import { toDisplayPath } from "./utils.ts";

export interface SnapshotEntry {
	absolutePath: string;
	displayPath: string;
	content: string | null;
	isBinary: boolean;
}

export interface WorkspaceSnapshot {
	files: Map<string, SnapshotEntry>;
}

export async function snapshotWorkspace(cwd: string): Promise<WorkspaceSnapshot> {
	const files = new Map<string, SnapshotEntry>();
	await walkDirectory(cwd, cwd, files);
	return { files };
}

export async function snapshotFile(cwd: string, absolutePath: string): Promise<SnapshotEntry | null> {
	try {
		const buffer = await readFile(absolutePath);
		return buildSnapshotEntry(cwd, absolutePath, buffer);
	} catch {
		return null;
	}
}

export function diffSnapshots(before: WorkspaceSnapshot | null, after: WorkspaceSnapshot): FileChange[] {
	if (!before) return [];
	const changes: FileChange[] = [];

	for (const absolutePath of collectChangedPaths(before, after)) {
		const change = buildChange(before.files.get(absolutePath) ?? null, after.files.get(absolutePath) ?? null);
		if (change) changes.push(change);
	}

	changes.sort((a, b) => a.path.localeCompare(b.path));
	return changes;
}

export function collectChangedPaths(before: WorkspaceSnapshot, after: WorkspaceSnapshot): string[] {
	const paths = new Set<string>([...before.files.keys(), ...after.files.keys()]);
	const changedPaths: string[] = [];

	for (const absolutePath of paths) {
		const previous = before.files.get(absolutePath);
		const next = after.files.get(absolutePath);
		if (previous && next && previous.isBinary === next.isBinary && previous.content === next.content) continue;
		if (!previous && !next) continue;
		changedPaths.push(absolutePath);
	}

	return changedPaths;
}

export function buildChange(previous: SnapshotEntry | null, next: SnapshotEntry | null): FileChange | null {
	if (!previous && !next) return null;
	if (!previous && next) return buildCreatedChange(next);
	if (previous && !next) return buildDeletedChange(previous);
	if (!previous || !next) return null;
	return buildModifiedChange(previous, next);
}

export function setSnapshotEntry(files: Map<string, SnapshotEntry>, absolutePath: string, entry: SnapshotEntry | null) {
	if (entry) files.set(absolutePath, entry);
	else files.delete(absolutePath);
}

async function walkDirectory(root: string, directory: string, files: Map<string, SnapshotEntry>): Promise<void> {
	const entries = await readdir(directory, { withFileTypes: true });
	for (const entry of entries) {
		if (entry.name === ".git") continue;
		const absolutePath = join(directory, entry.name);
		if (entry.isDirectory()) {
			await walkDirectory(root, absolutePath, files);
			continue;
		}
		if (!entry.isFile()) continue;

		const buffer = await readFile(absolutePath);
		files.set(absolutePath, buildSnapshotEntry(root, absolutePath, buffer));
	}
}

function buildSnapshotEntry(root: string, absolutePath: string, buffer: Buffer): SnapshotEntry {
	const isBinary = buffer.includes(0);
	return {
		absolutePath,
		displayPath: toDisplayPath(root, absolutePath),
		content: isBinary ? null : buffer.toString("utf8"),
		isBinary,
	};
}

function buildCreatedChange(file: SnapshotEntry): FileChange {
	if (file.isBinary) {
		return buildBinaryChange(file.displayPath, "created", 1, 0, [{ kind: "add", newLine: 1, text: "[binary file created]" }]);
	}
	const diff = buildInlineDiff("", file.content ?? "");
	return {
		path: file.displayPath,
		kind: "created",
		additions: diff.additions,
		removals: diff.removals,
		approximate: diff.approximate,
		inlineLines: diff.inlineLines,
	};
}

function buildDeletedChange(file: SnapshotEntry): FileChange {
	if (file.isBinary) {
		return buildBinaryChange(file.displayPath, "deleted", 0, 1, [{ kind: "remove", oldLine: 1, text: "[binary file deleted]" }]);
	}
	const diff = buildInlineDiff(file.content ?? "", "");
	return {
		path: file.displayPath,
		kind: "deleted",
		additions: diff.additions,
		removals: diff.removals,
		approximate: diff.approximate,
		inlineLines: diff.inlineLines,
	};
}

function buildModifiedChange(previous: SnapshotEntry, next: SnapshotEntry): FileChange {
	if (previous.isBinary || next.isBinary) {
		return buildBinaryChange(next.displayPath, "modified", 1, 1, [
			{ kind: "remove", oldLine: 1, text: previous.isBinary ? "[binary file before change]" : "[text file before change]" },
			{ kind: "add", newLine: 1, text: next.isBinary ? "[binary file after change]" : "[text file after change]" },
		]);
	}
	const diff = buildInlineDiff(previous.content ?? "", next.content ?? "");
	return {
		path: next.displayPath,
		kind: "modified",
		additions: diff.additions,
		removals: diff.removals,
		approximate: diff.approximate,
		inlineLines: diff.inlineLines,
	};
}

function buildBinaryChange(
	path: string,
	kind: FileChange["kind"],
	additions: number,
	removals: number,
	inlineLines: InlineDiffLine[],
): FileChange {
	return {
		path,
		kind,
		additions,
		removals,
		approximate: false,
		inlineLines,
	};
}
