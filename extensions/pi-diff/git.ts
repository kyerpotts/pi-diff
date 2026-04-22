import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildChange, type SnapshotEntry } from "./snapshot.ts";
import type { FileChange, GitDiffState } from "./types.ts";
import { toDisplayPath } from "./utils.ts";

const EMPTY_GIT_DIFF: Pick<GitDiffState, "files" | "totalAdditions" | "totalRemovals"> = {
	files: [],
	totalAdditions: 0,
	totalRemovals: 0,
};

export async function loadGitDiff(cwd: string): Promise<GitDiffState> {
	let repoRoot: string;
	try {
		repoRoot = (await runGitText(cwd, ["rev-parse", "--show-toplevel"])).trim();
	} catch {
		return {
			status: "not_repo",
			repoRoot: null,
			timestamp: Date.now(),
			message: "Current working directory is not inside a git repository.",
			...EMPTY_GIT_DIFF,
		};
	}

	const hasHead = await gitHasHead(repoRoot);
	const changedPaths = hasHead
		? await listHeadDiffPaths(repoRoot)
		: await listTrackedPaths(repoRoot);
	const files: FileChange[] = [];

	for (const relativePath of changedPaths) {
		const absolutePath = resolve(repoRoot, relativePath);
		const previous = hasHead ? await readGitBlob(cwd, repoRoot, relativePath, absolutePath) : null;
		const next = await readWorkspaceFile(cwd, absolutePath);
		const change = buildChange(previous, next);
		if (change) files.push(change);
	}

	files.sort((a, b) => a.path.localeCompare(b.path));
	return {
		status: "ready",
		repoRoot,
		timestamp: Date.now(),
		message: files.length === 0 ? "Working tree matches HEAD." : null,
		files,
		totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
		totalRemovals: files.reduce((sum, file) => sum + file.removals, 0),
	};
}

async function gitHasHead(cwd: string) {
	try {
		await runGitText(cwd, ["rev-parse", "--verify", "HEAD"]);
		return true;
	} catch {
		return false;
	}
}

async function listHeadDiffPaths(cwd: string) {
	const output = await runGitBuffer(cwd, ["diff", "--no-renames", "--name-only", "-z", "HEAD", "--"]);
	return splitNullDelimited(output);
}

async function listTrackedPaths(cwd: string) {
	const output = await runGitBuffer(cwd, ["ls-files", "-z"]);
	return splitNullDelimited(output);
}

async function readGitBlob(cwd: string, repoRoot: string, relativePath: string, absolutePath: string): Promise<SnapshotEntry | null> {
	try {
		const buffer = await runGitBuffer(repoRoot, ["show", `HEAD:${relativePath}`]);
		return buildSnapshotEntry(cwd, absolutePath, buffer);
	} catch {
		return null;
	}
}

async function readWorkspaceFile(cwd: string, absolutePath: string): Promise<SnapshotEntry | null> {
	try {
		const buffer = await readFile(absolutePath);
		return buildSnapshotEntry(cwd, absolutePath, buffer);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

function buildSnapshotEntry(cwd: string, absolutePath: string, buffer: Buffer): SnapshotEntry {
	const isBinary = buffer.includes(0);
	return {
		absolutePath,
		displayPath: toDisplayPath(cwd, absolutePath),
		content: isBinary ? null : buffer.toString("utf8"),
		isBinary,
	};
}

function splitNullDelimited(buffer: Buffer) {
	const text = buffer.toString("utf8");
	if (text.length === 0) return [];
	return text.split("\0").filter((entry) => entry.length > 0);
}

async function runGitText(cwd: string, args: string[]) {
	const stdout = await runGit(cwd, args, "utf8");
	return typeof stdout === "string" ? stdout : stdout.toString("utf8");
}

async function runGitBuffer(cwd: string, args: string[]) {
	const stdout = await runGit(cwd, args, "buffer");
	return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, "utf8");
}

function runGit(cwd: string, args: string[], encoding: "utf8" | "buffer") {
	return new Promise<string | Buffer>((resolvePromise, rejectPromise) => {
		execFile(
			"git",
			args,
			{
				cwd,
				encoding,
				maxBuffer: 16 * 1024 * 1024,
			},
			(error, stdout) => {
				if (error) {
					rejectPromise(error);
					return;
				}
				resolvePromise(stdout as string | Buffer);
			},
		);
	});
}
