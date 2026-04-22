import { Worker } from "node:worker_threads";
import type { GitDiffPollingHandle, GitDiffState } from "./types.ts";

export function startGitDiffPollWorker(options: {
	cwd: string;
	intervalMs: number;
	pollingEnabled: boolean;
	onUpdate: (gitDiff: GitDiffState) => void;
	onError?: (error: Error) => void;
}): GitDiffPollingHandle {
	const worker = new Worker(buildWorkerSource(), {
		eval: true,
		workerData: {
			cwd: options.cwd,
			intervalMs: options.intervalMs,
			pollingEnabled: options.pollingEnabled,
		},
	});

	let stopping = false;
	let nextRequestId = 1;
	const pendingRequests = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();

	const rejectPendingRequests = (error: Error) => {
		for (const [requestId, handlers] of pendingRequests) {
			pendingRequests.delete(requestId);
			handlers.reject(error);
		}
	};

	const resolveRequests = (requestIds: unknown) => {
		if (!Array.isArray(requestIds)) return;
		for (const requestId of requestIds) {
			if (typeof requestId !== "number") continue;
			const handlers = pendingRequests.get(requestId);
			if (!handlers) continue;
			pendingRequests.delete(requestId);
			handlers.resolve();
		}
	};

	const rejectRequests = (requestIds: unknown, error: Error) => {
		if (!Array.isArray(requestIds)) return;
		for (const requestId of requestIds) {
			if (typeof requestId !== "number") continue;
			const handlers = pendingRequests.get(requestId);
			if (!handlers) continue;
			pendingRequests.delete(requestId);
			handlers.reject(error);
		}
	};

	const onMessage = (message: unknown) => {
		if (!message || typeof message !== "object") return;
		const payload = message as {
			type?: string;
			message?: string;
			requestIds?: unknown;
			gitDiff?: GitDiffState;
		};
		if (payload.type === "update" && payload.gitDiff) {
			options.onUpdate(payload.gitDiff);
			resolveRequests(payload.requestIds);
			return;
		}
		if (payload.type === "error") {
			const error = new Error(payload.message ?? "git diff worker failed");
			rejectRequests(payload.requestIds, error);
			if (options.onError) {
				options.onError(error);
			}
		}
	};
	const onError = (error: Error) => {
		if (stopping) return;
		rejectPendingRequests(error);
		if (!options.onError) return;
		options.onError(error);
	};
	const onExit = (code: number) => {
		if (stopping || code === 0) return;
		const error = new Error(`git diff worker exited with code ${code}`);
		rejectPendingRequests(error);
		if (!options.onError) return;
		options.onError(error);
	};

	worker.on("message", onMessage);
	worker.on("error", onError);
	worker.on("exit", onExit);

	return {
		cwd: options.cwd,
		pollingEnabled: options.pollingEnabled,
		requestRefresh() {
			if (stopping) {
				return Promise.reject(new Error("git diff worker is stopping"));
			}
			return new Promise<void>((resolve, reject) => {
				const requestId = nextRequestId++;
				pendingRequests.set(requestId, { resolve, reject });
				worker.postMessage({ type: "refresh", requestId });
			});
		},
		async stop() {
			if (stopping) return;
			stopping = true;
			const error = new Error("git diff worker stopped");
			rejectPendingRequests(error);
			worker.off("message", onMessage);
			worker.off("error", onError);
			worker.off("exit", onExit);
			worker.postMessage({ type: "stop" });
			await worker.terminate();
		},
	};
}

function buildWorkerSource() {
	return String.raw`
		import { parentPort, workerData } from "node:worker_threads";
		import { execFile } from "node:child_process";
		import { readFile, stat } from "node:fs/promises";
		import path from "node:path";

		const MAX_PRECISE_DIFF_LINES = 8000;
		const MAX_FALLBACK_DIFF_CELLS = 1000000;
		const EMPTY_GIT_DIFF = { files: [], totalAdditions: 0, totalRemovals: 0 };
		const cwd = String(workerData.cwd || "");
		const intervalMs = Math.max(250, Number(workerData.intervalMs) || 500);
		const pollingEnabled = Boolean(workerData.pollingEnabled);
		let busy = false;
		let stopped = false;
		let previousSignature = null;
		let previousError = null;
		let cachedRepoRoot = null;
		const pendingRequestIds = [];
		const cachedFiles = new Map();
		const cachedHeadBodies = new Map();
		const cachedWorkspaceSnapshots = new Map();

		parentPort.on("message", (message) => {
			if (!message || typeof message !== "object") return;
			if (message.type === "stop") {
				stopped = true;
				if (timer) clearInterval(timer);
				return;
			}
			if (message.type === "refresh") {
				enqueueRefresh(typeof message.requestId === "number" ? message.requestId : null);
			}
		});

		const timer = pollingEnabled ? setInterval(() => {
			void tick();
		}, intervalMs) : null;
		void enqueueRefresh(null);

		async function tick() {
			if (busy || stopped) return;
			try {
				const repoState = await collectRepoState(cwd);
				const signature = serializeRepoSignature(repoState);
				previousError = null;
				if (previousSignature === null) {
					previousSignature = signature;
					return;
				}
				if (signature !== previousSignature) {
					await runRefresh([], repoState, signature);
				}
			} catch (error) {
				postError(error, []);
			}
		}

		function enqueueRefresh(requestId) {
			if (typeof requestId === "number") {
				pendingRequestIds.push(requestId);
			}
			if (busy || stopped) return;
			const requestIds = pendingRequestIds.splice(0, pendingRequestIds.length);
			void runRefresh(requestIds);
		}

		async function runRefresh(requestIds, knownRepoState, knownSignature) {
			if (busy || stopped) {
				for (const requestId of requestIds) pendingRequestIds.push(requestId);
				return;
			}
			busy = true;
			try {
				const repoState = knownRepoState ?? await collectRepoState(cwd);
				const signature = knownSignature ?? serializeRepoSignature(repoState);
				const gitDiff = await buildGitDiffState(cwd, repoState);
				const shouldPost = previousSignature === null || signature !== previousSignature || requestIds.length > 0;
				previousSignature = signature;
				previousError = null;
				if (shouldPost) {
					parentPort.postMessage({ type: "update", gitDiff, requestIds });
				}
			} catch (error) {
				postError(error, requestIds);
			} finally {
				busy = false;
				if (!stopped && pendingRequestIds.length > 0) {
					const nextRequestIds = pendingRequestIds.splice(0, pendingRequestIds.length);
					void runRefresh(nextRequestIds);
				}
			}
		}

		function postError(error, requestIds) {
			const message = error instanceof Error ? error.message : String(error);
			if (message === previousError && requestIds.length === 0) return;
			previousError = message;
			parentPort.postMessage({ type: "error", message, requestIds });
		}

		async function buildGitDiffState(cwd, repoState) {
			if (repoState.status === "not_repo") {
				cachedRepoRoot = null;
				cachedFiles.clear();
				cachedHeadBodies.clear();
				cachedWorkspaceSnapshots.clear();
				return {
					status: "not_repo",
					repoRoot: null,
					timestamp: Date.now(),
					message: "Current working directory is not inside a git repository.",
					...EMPTY_GIT_DIFF,
				};
			}

			if (cachedRepoRoot !== repoState.repoRoot) {
				cachedRepoRoot = repoState.repoRoot;
				cachedFiles.clear();
				cachedHeadBodies.clear();
				cachedWorkspaceSnapshots.clear();
			}

			const activeBlobIds = new Set();
			const activeWorkspaceCacheKeys = new Set();
			for (const entry of repoState.entries) {
				if (entry.previousBlobId) activeBlobIds.add(entry.previousBlobId);
				if (entry.workspaceCacheKey) activeWorkspaceCacheKeys.add(entry.workspaceCacheKey);
			}
			pruneCache(cachedHeadBodies, activeBlobIds);
			pruneCache(cachedWorkspaceSnapshots, activeWorkspaceCacheKeys);

			const nextCache = new Map();
			const files = [];
			for (const entry of repoState.entries) {
				const cached = cachedFiles.get(entry.relativePath);
				if (cached && cached.cacheKey === entry.cacheKey) {
					files.push(cached.change);
					nextCache.set(entry.relativePath, cached);
					continue;
				}

				const previous = entry.previousBlobId
					? await readGitBlobCached(cwd, repoState.repoRoot, entry.relativePath, entry.absolutePath, entry.previousBlobId)
					: null;
				const next = await readWorkspaceFileCached(cwd, entry.absolutePath, entry.workspaceCacheKey);
				const change = buildChange(previous, next);
				if (!change) continue;
				const cacheEntry = { cacheKey: entry.cacheKey, change };
				nextCache.set(entry.relativePath, cacheEntry);
				files.push(change);
			}

			cachedFiles.clear();
			for (const [relativePath, cacheEntry] of nextCache) {
				cachedFiles.set(relativePath, cacheEntry);
			}

			files.sort((a, b) => a.path.localeCompare(b.path));
			return {
				status: "ready",
				repoRoot: repoState.repoRoot,
				timestamp: Date.now(),
				message: files.length === 0 ? "Working tree matches HEAD." : null,
				files,
				totalAdditions: files.reduce((sum, file) => sum + file.additions, 0),
				totalRemovals: files.reduce((sum, file) => sum + file.removals, 0),
			};
		}

		async function collectRepoState(cwd) {
			let repoRoot;
			try {
				repoRoot = (await runGitText(cwd, ["rev-parse", "--show-toplevel"])).trim();
			} catch {
				return { status: "not_repo", cwd };
			}

			const gitDirText = (await runGitText(repoRoot, ["rev-parse", "--git-dir"])).trim();
			const gitDir = path.isAbsolute(gitDirText) ? gitDirText : path.resolve(repoRoot, gitDirText);
			const hasHead = await gitHasHead(repoRoot);
			const entries = hasHead ? await listHeadDiffEntries(repoRoot) : await listTrackedEntries(repoRoot);
			const headContent = await readTextIfExists(path.join(gitDir, "HEAD"));
			const headRef = headContent && headContent.startsWith("ref:") ? headContent.slice(4).trim() : null;
			const headRefContent = headRef ? await readTextIfExists(path.join(gitDir, headRef)) : null;
			const mergeHead = await readTextIfExists(path.join(gitDir, "MERGE_HEAD"));
			const cherryPickHead = await readTextIfExists(path.join(gitDir, "CHERRY_PICK_HEAD"));
			const revertHead = await readTextIfExists(path.join(gitDir, "REVERT_HEAD"));
			const index = await statSignature(path.join(gitDir, "index"));
			const packedRefs = await statSignature(path.join(gitDir, "packed-refs"));

			return {
				status: "ready",
				repoRoot,
				gitDir,
				hasHead,
				headContent,
				headRef,
				headRefContent,
				mergeHead,
				cherryPickHead,
				revertHead,
				index,
				packedRefs,
				entries,
			};
		}

		function serializeRepoSignature(repoState) {
			if (repoState.status === "not_repo") {
				return JSON.stringify(repoState);
			}
			return JSON.stringify({
				status: repoState.status,
				repoRoot: repoState.repoRoot,
				gitDir: repoState.gitDir,
				hasHead: repoState.hasHead,
				headContent: repoState.headContent,
				headRef: repoState.headRef,
				headRefContent: repoState.headRefContent,
				mergeHead: repoState.mergeHead,
				cherryPickHead: repoState.cherryPickHead,
				revertHead: repoState.revertHead,
				index: repoState.index,
				packedRefs: repoState.packedRefs,
				entries: repoState.entries.map((entry) => ({
					path: entry.relativePath,
					cacheKey: entry.cacheKey,
				})),
			});
		}

		async function listHeadDiffEntries(repoRoot) {
			const output = await runGitBuffer(repoRoot, ["diff", "--raw", "--abbrev=40", "--no-renames", "-z", "HEAD", "--"]);
			const parts = output.toString("utf8").split("\0").filter((part) => part.length > 0);
			const entries = [];
			for (let index = 0; index + 1 < parts.length; index += 2) {
				const header = parts[index];
				const relativePath = parts[index + 1];
				const parsed = parseRawHeader(header);
				const absolutePath = path.resolve(repoRoot, relativePath);
				const workspaceStat = await statSignature(absolutePath);
				const workspaceCacheKey = JSON.stringify({ absolutePath, workspaceStat });
				entries.push({
					relativePath,
					absolutePath,
					previousBlobId: parsed.previousBlobId,
					workspaceCacheKey,
					cacheKey: JSON.stringify({
						previousBlobId: parsed.previousBlobId,
						previousMode: parsed.previousMode,
						status: parsed.status,
						workspaceStat,
					}),
				});
			}
			return entries;
		}

		async function listTrackedEntries(repoRoot) {
			const output = await runGitBuffer(repoRoot, ["ls-files", "-z"]);
			const paths = splitNullDelimited(output);
			const entries = [];
			for (const relativePath of paths) {
				const absolutePath = path.resolve(repoRoot, relativePath);
				const workspaceStat = await statSignature(absolutePath);
				const workspaceCacheKey = JSON.stringify({ absolutePath, workspaceStat });
				entries.push({
					relativePath,
					absolutePath,
					previousBlobId: null,
					workspaceCacheKey,
					cacheKey: JSON.stringify({ previousBlobId: null, workspaceStat }),
				});
			}
			return entries;
		}

		function parseRawHeader(header) {
			const trimmed = header.startsWith(":") ? header.slice(1) : header;
			const [previousMode = "", _nextMode = "", previousBlobId = "", _nextBlobId = "", status = ""] = trimmed.split(/\s+/);
			return {
				previousMode,
				previousBlobId: previousMode === "000000" || /^0+$/.test(previousBlobId) ? null : previousBlobId,
				status,
			};
		}

		async function gitHasHead(cwd) {
			try {
				await runGitText(cwd, ["rev-parse", "--verify", "HEAD"]);
				return true;
			} catch {
				return false;
			}
		}

		async function readGitBlobCached(cwd, repoRoot, relativePath, absolutePath, blobId) {
			try {
				let body = cachedHeadBodies.get(blobId);
				if (!body) {
					const buffer = await runGitBuffer(repoRoot, ["show", "HEAD:" + relativePath]);
					body = decodeBufferBody(buffer);
					cachedHeadBodies.set(blobId, body);
				}
				return buildSnapshotEntryFromBody(cwd, absolutePath, body);
			} catch {
				cachedHeadBodies.delete(blobId);
				return null;
			}
		}

		async function readWorkspaceFileCached(cwd, absolutePath, workspaceCacheKey) {
			const cached = cachedWorkspaceSnapshots.get(workspaceCacheKey);
			if (cached) return cached;
			try {
				const buffer = await readFile(absolutePath);
				const snapshot = buildSnapshotEntryFromBody(cwd, absolutePath, decodeBufferBody(buffer));
				cachedWorkspaceSnapshots.set(workspaceCacheKey, snapshot);
				return snapshot;
			} catch (error) {
				if (error && error.code === "ENOENT") return null;
				throw error;
			}
		}

		function decodeBufferBody(buffer) {
			const isBinary = buffer.includes(0);
			return {
				content: isBinary ? null : buffer.toString("utf8"),
				isBinary,
			};
		}

		function buildSnapshotEntryFromBody(cwd, absolutePath, body) {
			return {
				absolutePath,
				displayPath: toDisplayPath(cwd, absolutePath),
				content: body.content,
				isBinary: body.isBinary,
			};
		}

		function pruneCache(cache, activeKeys) {
			for (const key of cache.keys()) {
				if (activeKeys.has(key)) continue;
				cache.delete(key);
			}
		}

		function buildChange(previous, next) {
			if (!previous && !next) return null;
			if (!previous && next) return buildCreatedChange(next);
			if (previous && !next) return buildDeletedChange(previous);
			if (!previous || !next) return null;
			return buildModifiedChange(previous, next);
		}

		function buildCreatedChange(file) {
			if (file.isBinary) {
				return buildBinaryChange(file.displayPath, "created", 1, 0, [{ kind: "add", newLine: 1, text: "[binary file created]" }]);
			}
			const diff = buildInlineDiff("", file.content || "");
			return {
				path: file.displayPath,
				kind: "created",
				additions: diff.additions,
				removals: diff.removals,
				approximate: diff.approximate,
				inlineLines: diff.inlineLines,
			};
		}

		function buildDeletedChange(file) {
			if (file.isBinary) {
				return buildBinaryChange(file.displayPath, "deleted", 0, 1, [{ kind: "remove", oldLine: 1, text: "[binary file deleted]" }]);
			}
			const diff = buildInlineDiff(file.content || "", "");
			return {
				path: file.displayPath,
				kind: "deleted",
				additions: diff.additions,
				removals: diff.removals,
				approximate: diff.approximate,
				inlineLines: diff.inlineLines,
			};
		}

		function buildModifiedChange(previous, next) {
			if (previous.isBinary || next.isBinary) {
				return buildBinaryChange(next.displayPath, "modified", 1, 1, [
					{ kind: "remove", oldLine: 1, text: previous.isBinary ? "[binary file before change]" : "[text file before change]" },
					{ kind: "add", newLine: 1, text: next.isBinary ? "[binary file after change]" : "[text file after change]" },
				]);
			}
			const diff = buildInlineDiff(previous.content || "", next.content || "");
			return {
				path: next.displayPath,
				kind: "modified",
				additions: diff.additions,
				removals: diff.removals,
				approximate: diff.approximate,
				inlineLines: diff.inlineLines,
			};
		}

		function buildBinaryChange(pathname, kind, additions, removals, inlineLines) {
			return {
				path: pathname,
				kind,
				additions,
				removals,
				approximate: false,
				inlineLines,
			};
		}

		function buildInlineDiff(oldText, newText) {
			const result = buildDiffOps(oldText, newText);
			const referenced = addLineReferences(normalizeChangeOrder(result.ops));
			let additions = 0;
			let removals = 0;
			for (const op of referenced) {
				if (op.kind === "add") additions++;
				if (op.kind === "remove") removals++;
			}
			return {
				additions,
				removals,
				approximate: result.approximate,
				inlineLines: referenced.map((line) => ({
					kind: line.kind,
					oldLine: line.oldLine,
					newLine: line.newLine,
					text: line.text,
				})),
			};
		}

		function splitLines(text) {
			const normalized = text.replace(/\r\n/g, "\n");
			return normalized.length === 0 ? [] : normalized.split("\n");
		}

		function buildDiffOps(oldText, newText) {
			const oldLines = splitLines(oldText);
			const newLines = splitLines(newText);
			if (oldLines.length + newLines.length > MAX_PRECISE_DIFF_LINES) {
				return { ops: buildCoarseDiff(oldLines, newLines), approximate: true };
			}
			return { ops: buildPatienceDiff(oldLines, 0, oldLines.length, newLines, 0, newLines.length), approximate: false };
		}

		function buildCoarseDiff(oldLines, newLines) {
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

			const ops = [];
			for (let i = 0; i < prefix; i++) ops.push({ kind: "equal", text: oldLines[i] });
			for (let i = prefix; i < oldLines.length - suffix; i++) ops.push({ kind: "remove", text: oldLines[i] });
			for (let i = prefix; i < newLines.length - suffix; i++) ops.push({ kind: "add", text: newLines[i] });
			for (let i = suffix; i > 0; i--) ops.push({ kind: "equal", text: oldLines[oldLines.length - i] });
			return ops;
		}

		function buildPatienceDiff(oldLines, oldStart, oldEnd, newLines, newStart, newEnd) {
			const prefix = [];
			while (oldStart < oldEnd && newStart < newEnd && oldLines[oldStart] === newLines[newStart]) {
				prefix.push({ kind: "equal", text: oldLines[oldStart] });
				oldStart++;
				newStart++;
			}

			const suffix = [];
			while (oldStart < oldEnd && newStart < newEnd && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
				suffix.unshift({ kind: "equal", text: oldLines[oldEnd - 1] });
				oldEnd--;
				newEnd--;
			}

			if (oldStart === oldEnd) {
				return prefix.concat(newLines.slice(newStart, newEnd).map((text) => ({ kind: "add", text })), suffix);
			}
			if (newStart === newEnd) {
				return prefix.concat(oldLines.slice(oldStart, oldEnd).map((text) => ({ kind: "remove", text })), suffix);
			}

			const anchors = findPatienceAnchors(oldLines, oldStart, oldEnd, newLines, newStart, newEnd);
			if (anchors.length === 0) {
				const fallback = buildFallbackDiff(oldLines.slice(oldStart, oldEnd), newLines.slice(newStart, newEnd));
				return prefix.concat(fallback, suffix);
			}

			const middle = [];
			let previousOld = oldStart;
			let previousNew = newStart;
			for (const anchor of anchors) {
				middle.push(...buildPatienceDiff(oldLines, previousOld, anchor.oldIndex, newLines, previousNew, anchor.newIndex));
				middle.push({ kind: "equal", text: oldLines[anchor.oldIndex] });
				previousOld = anchor.oldIndex + 1;
				previousNew = anchor.newIndex + 1;
			}
			middle.push(...buildPatienceDiff(oldLines, previousOld, oldEnd, newLines, previousNew, newEnd));
			return prefix.concat(middle, suffix);
		}

		function findPatienceAnchors(oldLines, oldStart, oldEnd, newLines, newStart, newEnd) {
			const oldCounts = new Map();
			const newCounts = new Map();
			const oldUniqueIndex = new Map();
			const newUniqueIndex = new Map();

			for (let i = oldStart; i < oldEnd; i++) {
				const line = oldLines[i];
				const count = (oldCounts.get(line) || 0) + 1;
				oldCounts.set(line, count);
				if (count === 1) oldUniqueIndex.set(line, i);
				else oldUniqueIndex.delete(line);
			}
			for (let i = newStart; i < newEnd; i++) {
				const line = newLines[i];
				const count = (newCounts.get(line) || 0) + 1;
				newCounts.set(line, count);
				if (count === 1) newUniqueIndex.set(line, i);
				else newUniqueIndex.delete(line);
			}

			const candidates = Array.from(oldUniqueIndex.entries())
				.filter(([line]) => newUniqueIndex.has(line))
				.map(([line, oldIndex]) => ({ oldIndex, newIndex: newUniqueIndex.get(line) }))
				.sort((a, b) => a.oldIndex - b.oldIndex);
			if (candidates.length === 0) return [];

			const piles = [];
			const predecessors = new Array(candidates.length).fill(-1);
			for (let i = 0; i < candidates.length; i++) {
				const value = candidates[i].newIndex;
				let low = 0;
				let high = piles.length;
				while (low < high) {
					const mid = Math.floor((low + high) / 2);
					if (candidates[piles[mid]].newIndex < value) low = mid + 1;
					else high = mid;
				}
				if (low > 0) predecessors[i] = piles[low - 1];
				piles[low] = i;
			}

			const anchors = [];
			let cursor = piles[piles.length - 1];
			while (cursor !== undefined && cursor >= 0) {
				anchors.push(candidates[cursor]);
				cursor = predecessors[cursor];
			}
			anchors.reverse();
			return anchors;
		}

		function buildFallbackDiff(oldLines, newLines) {
			if (oldLines.length * newLines.length > MAX_FALLBACK_DIFF_CELLS) {
				return buildCoarseDiff(oldLines, newLines);
			}
			return buildLcsDiff(oldLines, newLines);
		}

		function buildLcsDiff(oldLines, newLines) {
			const rows = oldLines.length + 1;
			const cols = newLines.length + 1;
			const table = new Uint32Array(rows * cols);

			for (let oldIndex = 1; oldIndex < rows; oldIndex++) {
				for (let newIndex = 1; newIndex < cols; newIndex++) {
					const offset = oldIndex * cols + newIndex;
					if (oldLines[oldIndex - 1] === newLines[newIndex - 1]) {
						table[offset] = table[(oldIndex - 1) * cols + (newIndex - 1)] + 1;
					} else {
						table[offset] = Math.max(table[(oldIndex - 1) * cols + newIndex], table[oldIndex * cols + (newIndex - 1)]);
					}
				}
			}

			const reversed = [];
			let oldIndex = oldLines.length;
			let newIndex = newLines.length;
			while (oldIndex > 0 && newIndex > 0) {
				if (oldLines[oldIndex - 1] === newLines[newIndex - 1]) {
					reversed.push({ kind: "equal", text: oldLines[oldIndex - 1] });
					oldIndex--;
					newIndex--;
					continue;
				}
				const up = table[(oldIndex - 1) * cols + newIndex];
				const left = table[oldIndex * cols + (newIndex - 1)];
				if (up >= left) {
					reversed.push({ kind: "remove", text: oldLines[oldIndex - 1] });
					oldIndex--;
				} else {
					reversed.push({ kind: "add", text: newLines[newIndex - 1] });
					newIndex--;
				}
			}
			while (oldIndex > 0) {
				reversed.push({ kind: "remove", text: oldLines[oldIndex - 1] });
				oldIndex--;
			}
			while (newIndex > 0) {
				reversed.push({ kind: "add", text: newLines[newIndex - 1] });
				newIndex--;
			}
			return reversed.reverse();
		}

		function normalizeChangeOrder(ops) {
			const normalized = [];
			let index = 0;
			while (index < ops.length) {
				const current = ops[index];
				if (current.kind === "equal") {
					normalized.push(current);
					index++;
					continue;
				}

				const removed = [];
				const added = [];
				while (index < ops.length && ops[index].kind !== "equal") {
					const op = ops[index];
					if (op.kind === "remove") removed.push(op);
					if (op.kind === "add") added.push(op);
					index++;
				}
				normalized.push(...removed, ...added);
			}
			return normalized;
		}

		function addLineReferences(ops) {
			const referenced = [];
			let oldLine = 1;
			let newLine = 1;
			for (const op of ops) {
				const ref = {
					kind: op.kind,
					text: op.text,
					oldBefore: oldLine,
					newBefore: newLine,
				};
				if (op.kind !== "add") ref.oldLine = oldLine++;
				if (op.kind !== "remove") ref.newLine = newLine++;
				referenced.push(ref);
			}
			return referenced;
		}

		function toDisplayPath(cwd, absolutePath) {
			const rel = path.relative(cwd, absolutePath);
			if (rel === "") return ".";
			if (rel.startsWith("..")) return absolutePath;
			return rel;
		}

		async function readTextIfExists(pathname) {
			try {
				return await readFile(pathname, "utf8");
			} catch (error) {
				if (error && error.code === "ENOENT") return null;
				return null;
			}
		}

		async function statSignature(pathname) {
			try {
				const entry = await stat(pathname);
				return {
					mtimeMs: entry.mtimeMs,
					size: entry.size,
					mode: entry.mode,
				};
			} catch (error) {
				if (error && error.code === "ENOENT") return null;
				throw error;
			}
		}

		function splitNullDelimited(buffer) {
			const text = buffer.toString("utf8");
			if (text.length === 0) return [];
			return text.split("\0").filter((entry) => entry.length > 0);
		}

		async function runGitText(cwd, args) {
			const stdout = await runGit(cwd, args, "utf8");
			return typeof stdout === "string" ? stdout : stdout.toString("utf8");
		}

		async function runGitBuffer(cwd, args) {
			const stdout = await runGit(cwd, args, "buffer");
			return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout, "utf8");
		}

		function runGit(cwd, args, encoding) {
			return new Promise((resolve, reject) => {
				execFile(
					"git",
					args,
					{ cwd, encoding, maxBuffer: 16 * 1024 * 1024 },
					(error, stdout) => {
						if (error) {
							reject(error);
							return;
						}
						resolve(stdout);
					},
				);
			});
		}
	`;
}
